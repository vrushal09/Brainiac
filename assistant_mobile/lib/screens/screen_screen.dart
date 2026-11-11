import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../menu.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../voice.dart';
import '../widgets.dart';

/// Your computer's screen on the phone. It is off until you start it here, starts view only, and ends by itself after
/// 15 minutes. Tap = click, long press = right click, double tap = double click, drag = scroll (control mode).
class ScreenScreen extends StatefulWidget {
  const ScreenScreen({super.key, required this.store, this.startWithControl = false});
  final AppStore store;
  final bool startWithControl; // See build: start at once, with control, so the build can be tapped through

  @override
  State<ScreenScreen> createState() => _ScreenScreenState();
}

class _ScreenScreenState extends State<ScreenScreen> {
  ScreenState? _state;
  String? _error;
  ScreenFrame? _frame;
  StreamSubscription<ScreenFrame>? _sub;
  Timer? _poll;
  bool _starting = false;
  bool _keyboard = false;
  final _text = TextEditingController();
  final _voice = VoiceInput();
  bool _listening = false;
  Offset? _doubleAt;
  double _scrollCarry = 0;
  DateTime _lastScroll = DateTime.fromMillisecondsSinceEpoch(0);
  Api get _api => widget.store.api;

  @override
  void initState() {
    super.initState();
    if (widget.startWithControl) {
      _start(true);
    } else {
      _refresh();
    }
    _poll = Timer.periodic(const Duration(seconds: 3), (_) => _refresh());
  }

  @override
  void dispose() {
    _poll?.cancel();
    _sub?.cancel();
    _voice.stop();
    _text.dispose();
    super.dispose();
  }

  Future<void> _refresh() async {
    try {
      final s = await _api.screenStatus();
      if (!mounted) return;
      setState(() {
        _state = s;
        _error = null;
      });
      if (s.on) {
        _watch();
      } else {
        _sub?.cancel();
        _sub = null;
        setState(() => _frame = null);
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  // Keeps the pictures coming; if the connection drops while the session is on, it opens again.
  void _watch() {
    if (_sub != null) return;
    _sub = _api.screenStream().listen(
      (f) {
        if (mounted) setState(() => _frame = f);
      },
      onError: (_) {
        _sub = null;
        Future<void>.delayed(const Duration(seconds: 2), () => mounted && (_state?.on ?? false) ? _watch() : null);
      },
      onDone: () {
        _sub = null;
        Future<void>.delayed(const Duration(seconds: 2), () => mounted && (_state?.on ?? false) ? _watch() : null);
      },
    );
  }

  Future<void> _start(bool control) async {
    setState(() => _starting = true);
    try {
      final s = await _api.screenStart(control: control);
      if (!mounted) return;
      _sub?.cancel();
      _sub = null;
      setState(() => _state = s);
      _watch();
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
    if (mounted) setState(() => _starting = false);
  }

  Future<void> _stop() async {
    try {
      final s = await _api.screenStop();
      _sub?.cancel();
      _sub = null;
      if (mounted) {
        setState(() {
          _state = s;
          _frame = null;
          _keyboard = false;
        });
      }
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
  }

  Future<void> _send(Map<String, dynamic> input) async {
    try {
      await _api.screenInput(input);
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
  }

  Map<String, dynamic> _at(String type, Offset p, Size box, {String? button}) => {'type': type, 'x': (p.dx / box.width).clamp(0.0, 1.0), 'y': (p.dy / box.height).clamp(0.0, 1.0), if (button != null) 'button': button};

  void _scrolled(double dy) {
    _scrollCarry += dy;
    if (DateTime.now().difference(_lastScroll) < const Duration(milliseconds: 120)) return;
    final steps = (_scrollCarry / 30).truncate();
    if (steps == 0) return;
    _scrollCarry -= steps * 30;
    _lastScroll = DateTime.now();
    _send({'type': 'scroll', 'steps': steps.clamp(-20, 20)});
  }

  Future<void> _dictate() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    setState(() => _listening = true);
    final ok = await _voice.start(
      onText: (text, _) => _text.text = text,
      onDone: () => mounted ? setState(() => _listening = false) : null,
    );
    if (!ok && mounted) {
      setState(() => _listening = false);
      toast(context, 'Voice needs the microphone and speech recognition allowed for this app.');
    }
  }

  void _typeText() {
    final text = _text.text.replaceAll(RegExp(r'[\r\n]+'), ' ').trim();
    if (text.isEmpty) return;
    _send({'type': 'text', 'text': text.length > 200 ? text.substring(0, 200) : text});
    _text.clear();
  }

  String _left(Duration d) {
    if (d.isNegative) return '0:00';
    return '${d.inMinutes}:${(d.inSeconds % 60).toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final s = _state;
    final on = s?.on ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text('PC screen', style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600)),
        bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border)),
        actions: [
          if (on) ...[
            Center(child: Text(_left(s!.left), style: GoogleFonts.poppins(fontSize: 12, color: t.text4))),
            AppMenu(tooltip: 'Screen options', items: [
              MenuAction('Add 15 minutes', Icons.timer_outlined, () => _start(s.control), subtitle: 'Keeps the same mode'),
              MenuAction('Sharp picture', Icons.high_quality_outlined, () => _send({'type': 'quality', 'width': 1400, 'quality': 70, 'fps': 5})),
              MenuAction('Balanced picture', Icons.tune, () => _send({'type': 'quality', 'width': 1000, 'quality': 55, 'fps': 6})),
              MenuAction('Fast picture', Icons.speed, () => _send({'type': 'quality', 'width': 640, 'quality': 40, 'fps': 8}), subtitle: 'Smaller, for a slow connection'),
              const MenuAction.divider(),
              MenuAction('Stop', Icons.stop_circle_outlined, _stop, destructive: true),
            ]),
          ],
        ],
      ),
      body: s == null ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)) : const CircularProgressIndicator()) : (on ? _viewer(context, s) : _startCard(context)),
    );
  }

  Widget _startCard(BuildContext context) {
    final t = Tok.of(context);
    return ListView(padding: const EdgeInsets.all(24), children: [
      Icon(Icons.desktop_windows_outlined, size: 48, color: t.text4),
      const SizedBox(height: 16),
      Text('See your computer', style: GoogleFonts.poppins(fontSize: 20, fontWeight: FontWeight.w600)),
      const SizedBox(height: 8),
      Text('Shows your computer\'s main screen here, so you can check a build or anything else. It is off until you start it, and it ends by itself after 15 minutes. A message also appears on the computer when it starts.', style: GoogleFonts.poppins(fontSize: 14, color: t.text3, height: 1.5)),
      const SizedBox(height: 24),
      SizedBox(width: double.infinity, child: FilledButton.icon(icon: const Icon(Icons.visibility_outlined, size: 18), label: Text(_starting ? 'Starting' : 'View only'), onPressed: _starting ? null : () => _start(false))),
      const SizedBox(height: 8),
      SizedBox(width: double.infinity, child: OutlinedButton.icon(icon: const Icon(Icons.touch_app_outlined, size: 18), label: const Text('View and control'), onPressed: _starting ? null : () => _start(true))),
      const SizedBox(height: 8),
      Text('Control lets this phone click and type on the computer.', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
    ]);
  }

  Widget _viewer(BuildContext context, ScreenState s) {
    final t = Tok.of(context);
    final f = _frame;
    return Column(children: [
      Expanded(
        child: Container(
          color: Colors.black,
          alignment: Alignment.center,
          child: f == null
              ? Column(mainAxisSize: MainAxisSize.min, children: [const CircularProgressIndicator(), const SizedBox(height: 12), Text('Waiting for the first picture…', style: GoogleFonts.poppins(fontSize: 13, color: Colors.white70))])
              : LayoutBuilder(builder: (context, c) {
                  return InteractiveScreen(
                    frame: f,
                    maxSize: Size(c.maxWidth, c.maxHeight),
                    control: s.control,
                    onTap: (p, box) => _send(_at('click', p, box, button: 'l')),
                    onRight: (p, box) => _send(_at('click', p, box, button: 'r')),
                    onDouble: (p, box) => _send(_at('dblclick', p, box)),
                    onScroll: _scrolled,
                  );
                }),
        ),
      ),
      Container(
        color: t.bg,
        padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
        child: SafeArea(
          top: false,
          child: !s.control
              ? Padding(padding: const EdgeInsets.all(8), child: Row(children: [const Icon(Icons.visibility_outlined, size: 16), const SizedBox(width: 8), Expanded(child: Text('View only. Stop and start again with control to click and type.', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)))]))
              : Column(mainAxisSize: MainAxisSize.min, children: [
                  SingleChildScrollView(
                    scrollDirection: Axis.horizontal,
                    child: Row(children: [
                      IconButton(tooltip: 'Keyboard', icon: Icon(_keyboard ? Icons.keyboard_hide_outlined : Icons.keyboard_outlined), onPressed: () => setState(() => _keyboard = !_keyboard)),
                      for (final k in const [('Enter', 'enter'), ('Esc', 'esc'), ('Tab', 'tab'), ('Back', 'backspace'), ('Del', 'delete'), ('←', 'left'), ('↑', 'up'), ('↓', 'down'), ('→', 'right'), ('Home', 'home'), ('End', 'end'), ('PgUp', 'pageup'), ('PgDn', 'pagedown')])
                        Padding(padding: const EdgeInsets.only(right: 4), child: OutlinedButton(style: OutlinedButton.styleFrom(minimumSize: const Size(44, 36), padding: const EdgeInsets.symmetric(horizontal: 10)), onPressed: () => _send({'type': 'key', 'key': k.$2}), child: Text(k.$1, style: GoogleFonts.poppins(fontSize: 12)))),
                    ]),
                  ),
                  if (_keyboard)
                    Row(children: [
                      Expanded(
                        child: TextField(
                          controller: _text,
                          textInputAction: TextInputAction.send,
                          onSubmitted: (_) => _typeText(),
                          decoration: InputDecoration(hintText: _listening ? 'Listening…' : 'Type or speak, then send', border: const OutlineInputBorder(), isDense: true, suffixIcon: IconButton(icon: Icon(_listening ? Icons.mic : Icons.mic_none, color: _listening ? brandOrange : null), onPressed: _dictate)),
                        ),
                      ),
                      IconButton(icon: const Icon(Icons.send), tooltip: 'Type on the computer', onPressed: _typeText),
                    ]),
                ]),
        ),
      ),
    ]);
  }
}

/// The picture, fitted to the space, with the gestures turned into positions on the screen (0 to 1).
class InteractiveScreen extends StatelessWidget {
  const InteractiveScreen({super.key, required this.frame, required this.maxSize, required this.control, required this.onTap, required this.onRight, required this.onDouble, required this.onScroll});
  final ScreenFrame frame;
  final Size maxSize;
  final bool control;
  final void Function(Offset, Size) onTap;
  final void Function(Offset, Size) onRight;
  final void Function(Offset, Size) onDouble;
  final void Function(double) onScroll;

  @override
  Widget build(BuildContext context) {
    {
      {
        final natural = _jpegSize(frame.jpeg) ?? const Size(16, 9);
        final scale = (maxSize.width / natural.width) < (maxSize.height / natural.height) ? maxSize.width / natural.width : maxSize.height / natural.height;
        final box = Size(natural.width * scale, natural.height * scale);
        Offset? doubleAt;
        return SizedBox(
          width: box.width,
          height: box.height,
          child: GestureDetector(
            behavior: HitTestBehavior.opaque,
            onTapUp: control ? (d) => onTap(d.localPosition, box) : null,
            onDoubleTapDown: control ? (d) => doubleAt = d.localPosition : null,
            onDoubleTap: control ? () => doubleAt == null ? null : onDouble(doubleAt!, box) : null,
            onLongPressStart: control ? (d) => onRight(d.localPosition, box) : null,
            onVerticalDragUpdate: control ? (d) => onScroll(d.delta.dy) : null,
            child: Stack(children: [
              Positioned.fill(child: Image.memory(frame.jpeg, gaplessPlayback: true, fit: BoxFit.fill)),
              Positioned(left: frame.cx * box.width - 6, top: frame.cy * box.height - 6, child: IgnorePointer(child: Container(width: 12, height: 12, decoration: BoxDecoration(color: brandOrange.withValues(alpha: 0.85), shape: BoxShape.circle, border: Border.all(color: Colors.white, width: 1.5))))),
            ]),
          ),
        );
      }
    }
  }

  // The picture's own size, read from the JPEG's header (the first start-of-frame marker): cheap, and no decoding.
  static Size? _jpegSize(Uint8List b) {
    var i = 2;
    while (i + 9 < b.length) {
      if (b[i] != 0xFF) {
        i++;
        continue;
      }
      final marker = b[i + 1];
      if (marker >= 0xC0 && marker <= 0xCF && marker != 0xC4 && marker != 0xC8 && marker != 0xCC) {
        return Size(((b[i + 7] << 8) | b[i + 8]).toDouble(), ((b[i + 5] << 8) | b[i + 6]).toDouble());
      }
      i += 2 + ((b[i + 2] << 8) | b[i + 3]);
    }
    return null;
  }
}
