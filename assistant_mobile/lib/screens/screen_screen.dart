import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../voice.dart';
import '../widgets.dart';

/// Your computer's screen on the phone. It is off until you start it here, starts view only, and ends by itself after
/// 15 minutes. Tap = click, long press = right click, double tap = double click, drag = scroll (control mode).
class ScreenScreen extends StatefulWidget {
  const ScreenScreen({super.key, required this.store, this.startWithControl = false, this.embedded = false});
  final bool embedded; // true: it is the Computer tab, with the big title instead of a back button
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
  Timer? _clock;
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
    _clock = Timer.periodic(const Duration(seconds: 1), (_) {
      if (mounted && (_state?.on ?? false)) setState(() {});
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _clock?.cancel();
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
    final header = widget.embedded ? const AppHeader(title: 'My', titleGrey: 'computer') : const AppHeader(back: true, pill: 'My computer');
    Widget body;
    if (s == null) {
      body = Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: ts(15, c: t.text4))) : const CircularProgressIndicator());
    } else if (on) {
      body = _viewer(context, s);
    } else {
      body = _startCard(context);
    }
    Widget? dock;
    if (s != null) {
      dock = Dock(
        safe: !widget.embedded,
        child: on ? BigButton(label: 'Stop looking', icon: Icons.stop, color: brandOrange, onTap: _stop) : BigButton(label: 'Look at my computer', icon: Icons.visibility_outlined, busy: _starting, onTap: () => _start(false)),
      );
    }
    return PageFrame(header: header, body: body, dock: dock);
  }

  Widget _startCard(BuildContext context) {
    final t = Tok.of(context);
    return ListView(padding: const EdgeInsets.fromLTRB(18, 4, 18, 24), children: [
      Container(
        height: 190,
        decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(26)),
        child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
          Icon(Icons.desktop_windows_outlined, size: 44, color: t.text),
          const SizedBox(height: 10),
          Text('Your computer', style: ts(20, w: FontWeight.w600, c: t.text)),
          const SizedBox(height: 6),
          const StateLine(TaskState.ready, label: 'On and ready'),
        ]),
      ),
      const SizedBox(height: 26),
      Text('See what your computer is doing', style: ts(32, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
      const SizedBox(height: 12),
      Text("Look at your computer's screen from here, any time. It closes by itself after 15 minutes, and your computer shows a message when it starts.", style: ts(17, c: t.text4, ls: -0.01, h: 1.4)),
    ]);
  }

  Widget _viewer(BuildContext context, ScreenState s) {
    final t = Tok.of(context);
    final f = _frame;
    return Column(children: [
      Expanded(
        child: Container(
          margin: const EdgeInsets.fromLTRB(18, 4, 18, 8),
          decoration: BoxDecoration(color: Colors.black, borderRadius: BorderRadius.circular(24)),
          clipBehavior: Clip.antiAlias,
          alignment: Alignment.center,
          child: f == null
              ? Column(mainAxisSize: MainAxisSize.min, children: [const CircularProgressIndicator(), const SizedBox(height: 12), Text('Getting the first picture…', style: ts(14, c: Colors.white70, ls: 0))])
              : Stack(children: [
                  Positioned.fill(
                    child: LayoutBuilder(builder: (context, c) {
                      return Center(
                        child: InteractiveScreen(
                          frame: f,
                          maxSize: Size(c.maxWidth, c.maxHeight),
                          control: s.control,
                          onTap: (p, box) => _send(_at('click', p, box, button: 'l')),
                          onRight: (p, box) => _send(_at('click', p, box, button: 'r')),
                          onDouble: (p, box) => _send(_at('dblclick', p, box)),
                          onScroll: _scrolled,
                        ),
                      );
                    }),
                  ),
                  Positioned(left: 12, top: 12, child: Container(padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4), decoration: BoxDecoration(color: brandOrange, borderRadius: BorderRadius.circular(10)), child: Text('LIVE', style: ts(11, w: FontWeight.w700, c: Colors.white, ls: 0.04)))),
                ]),
        ),
      ),
      Padding(
        padding: const EdgeInsets.symmetric(horizontal: 18),
        child: Column(children: [
          PlainRow(top: false, icon: Icons.touch_app_outlined, title: 'Let me click and type', subtitle: s.control ? 'Tap the screen to click' : 'You can only look right now', switchValue: s.control, onSwitch: _starting ? null : (v) => _start(v)),
          if (s.control) ...[
            Row(children: [
              RowButton(_keyboard ? 'Hide keyboard' : 'Keyboard', icon: Icons.keyboard_outlined, color: t.bgTertiary, onTap: () => setState(() => _keyboard = !_keyboard)),
              const SizedBox(width: 8),
              Expanded(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(children: [
                    for (final k in const [('Enter', 'enter'), ('Esc', 'esc'), ('Tab', 'tab'), ('Back', 'backspace'), ('←', 'left'), ('↑', 'up'), ('↓', 'down'), ('→', 'right')])
                      Padding(padding: const EdgeInsets.only(right: 6), child: RowButton(k.$1, color: t.bgSecondary, onTap: () => _send({'type': 'key', 'key': k.$2}))),
                  ]),
                ),
              ),
            ]),
            if (_keyboard)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Row(children: [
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
              ),
          ],
          Padding(padding: const EdgeInsets.only(top: 6, bottom: 4), child: Align(alignment: Alignment.centerLeft, child: Text('Closes by itself in ${_left(s.left)}', style: ts(14, c: t.text4, ls: 0)))),
        ]),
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
