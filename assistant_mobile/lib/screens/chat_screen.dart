import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../voice.dart';
import '../widgets.dart';

/// The conversation with Claude for one task, laid out like a messaging app: your messages on the right, Claude's on the left
/// (rendered from Markdown), a line for what it is doing, and a box at the bottom that you can talk into instead of typing.
class ChatScreen extends StatefulWidget {
  const ChatScreen({super.key, required this.store, required this.projectId, required this.taskId, required this.title});
  final AppStore store;
  final String projectId;
  final String taskId;
  final String title;

  @override
  State<ChatScreen> createState() => _ChatScreenState();
}

class _ChatScreenState extends State<ChatScreen> {
  List<ChatMessage> _messages = const [];
  PrInfo? _pr;
  Set<String> _pending = {}; // your messages Claude has not read yet
  String? _error;
  Timer? _timer;
  bool _first = true;
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final _voice = VoiceInput();
  final _speaker = Speaker.instance;
  StreamSubscription<void>? _speakerSub;
  bool _listening = false;
  bool _stick = true;
  String _beforeVoice = '';

  @override
  void initState() {
    super.initState();
    _speaker.load().then((_) => mounted ? setState(() {}) : null);
    _speakerSub = _speaker.changes.listen((_) => mounted ? setState(() {}) : null);
    _load();
    _timer = Timer.periodic(const Duration(seconds: 2), (_) {
      if (widget.store.foreground) _load();
    });
    _scroll.addListener(() => _stick = !_scroll.hasClients || _scroll.position.pixels >= _scroll.position.maxScrollExtent - 100);
    _input.addListener(() => setState(() {}));
  }

  @override
  void dispose() {
    _timer?.cancel();
    _speakerSub?.cancel();
    _speaker.stop();
    _voice.stop();
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final got = await widget.store.api.chat(widget.projectId, widget.taskId, afterId: _messages.isEmpty ? null : _messages.last.id);
      final detail = await widget.store.api.task(widget.projectId, widget.taskId).then<PrInfo?>((t) => t.pr, onError: (_) => _pr);
      if (!mounted) return;
      final fresh = got.reset ? got.messages : got.messages;
      final changed = got.reset || fresh.isNotEmpty;
      setState(() {
        _messages = got.reset ? got.messages : [..._messages, ...got.messages];
        _pr = detail;
        _pending = got.pending;
        _error = null;
      });
      if (changed && _stick) WidgetsBinding.instance.addPostFrameCallback((_) => _scroll.hasClients ? _scroll.jumpTo(_scroll.position.maxScrollExtent) : null);
      // New replies are read out loud when "Read aloud" is on (never the history that was already there when this opened).
      if (!_first && _speaker.autoRead && !got.reset) {
        final spoken = got.messages.where((m) => m.role == 'assistant' && (m.kind == 'text' || m.kind == 'tests')).toList();
        if (spoken.isNotEmpty) _speaker.speak(spoken.last.id, spoken.last.text);
      }
      _first = false;
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty) return;
    if (_listening) await _voice.stop();
    _input.clear();
    _stick = true;
    try {
      await widget.store.api.sendMessage(widget.projectId, widget.taskId, text);
      widget.store.changed.value++;
      await _load();
    } on ApiError catch (e) {
      if (mounted) {
        _input.text = text;
        toast(context, e.message);
      }
    }
  }

  /// As in a messaging app: the dots show while Claude works, and from the moment you send until something answers.
  /// Not while it waits for you, and not while the Assistant waits for the Claude limit to reset.
  bool _isTyping(PrInfo? pr) {
    if (pr == null || pr.needsYou || pr.status == 'failed') return false;
    if ((pr.message ?? '').startsWith('Waiting for Claude')) return false;
    if (pr.active) return true;
    final talk = _messages.where((m) => m.kind != 'tool');
    if (talk.isEmpty || talk.last.role != 'user') return false;
    return DateTime.now().difference(talk.last.at) < const Duration(minutes: 15) && pr.prUrl != null && !pr.merged;
  }

  Future<void> _dictate() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    _beforeVoice = _input.text.isEmpty ? '' : '${_input.text.trimRight()} ';
    setState(() => _listening = true);
    final ok = await _voice.start(
      onText: (text, _) => _input.value = TextEditingValue(text: '$_beforeVoice$text', selection: TextSelection.collapsed(offset: '$_beforeVoice$text'.length)),
      onDone: () => mounted ? setState(() => _listening = false) : null,
    );
    if (!ok && mounted) {
      setState(() => _listening = false);
      toast(context, 'Voice needs the microphone and speech recognition allowed for this app.');
    }
  }

  Future<void> _action(String name) async {
    try {
      await widget.store.api.chatAction(widget.projectId, widget.taskId, name);
      widget.store.changed.value++;
      await _load();
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final pr = _pr;
    final running = pr?.active == true;
    final typing = _isTyping(pr);
    final lastAssistant = _messages.lastWhere((m) => m.role == 'assistant', orElse: () => ChatMessage(id: '', role: 'assistant', kind: 'text', text: '', at: DateTime.now()));
    final hasText = _input.text.trim().isNotEmpty;
    final items = _withDays(_messages);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(widget.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 15, fontWeight: FontWeight.w600)),
          Text(typing ? (lastAssistant.kind == 'tool' ? 'working…' : 'typing…') : (pr?.label ?? ''), style: GoogleFonts.poppins(fontSize: 11, fontStyle: typing ? FontStyle.italic : FontStyle.normal, color: pr?.needsYou == true ? t.errorText : (typing ? brandViolet : t.text4))),
        ]),
        bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border)),
        actions: [
          IconButton(
            tooltip: _speaker.autoRead ? 'Read aloud is on' : 'Read aloud is off',
            icon: Icon(_speaker.autoRead ? Icons.volume_up : Icons.volume_off_outlined),
            onPressed: () => _speaker.setAutoRead(!_speaker.autoRead),
          ),
          if (running) TextButton(onPressed: () => _action('stop'), child: const Text('Stop')),
        ],
      ),
      body: Column(children: [
        if (_error != null) Padding(padding: const EdgeInsets.all(12), child: Text(_error!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
        Expanded(
          child: _messages.isEmpty
              ? Center(child: Text('No messages yet.', style: GoogleFonts.poppins(color: t.text4)))
              : ListView.builder(
                  controller: _scroll,
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                  itemCount: items.length + (typing ? 1 : 0),
                  itemBuilder: (context, i) {
                    if (i == items.length) return const _Typing();
                    final item = items[i];
                    if (item is DateTime) return _DayChip(item);
                    final m = item as ChatMessage;
                    if (m.kind == 'tool' || m.kind == 'status') return _SystemLine(m.text);
                    return _Bubble(m, read: !_pending.contains(m.id), speaking: _speaker.speakingId == m.id, onSpeak: () => _speaker.speakingId == m.id ? _speaker.stop() : _speaker.speak(m.id, m.text));
                  },
                ),
        ),
        if (pr?.waitingFor == 'tests' && pr?.gate != 'block')
          Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 6), child: Align(alignment: Alignment.centerLeft, child: OutlinedButton(onPressed: () => _action('open_anyway'), child: const Text('Open the PR anyway')))),
        SafeArea(
          top: false,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(8, 4, 8, 8),
            child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
              Expanded(
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 14),
                  decoration: BoxDecoration(color: t.bgTertiary, borderRadius: BorderRadius.circular(24)),
                  child: TextField(
                    controller: _input,
                    minLines: 1,
                    maxLines: 5,
                    textCapitalization: TextCapitalization.sentences,
                    style: GoogleFonts.poppins(fontSize: 14),
                    decoration: InputDecoration(border: InputBorder.none, hintText: _listening ? 'Listening…' : (pr?.needsYou == true ? 'Answer Claude…' : 'Message Claude'), hintStyle: GoogleFonts.poppins(fontSize: 14, color: t.text4)),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              Container(
                width: 46,
                height: 46,
                decoration: BoxDecoration(color: _listening ? brandOrange : t.text, shape: BoxShape.circle),
                child: IconButton(
                  tooltip: hasText ? 'Send' : (_listening ? 'Stop listening' : 'Talk'),
                  icon: Icon(hasText ? Icons.send : (_listening ? Icons.stop : Icons.mic), color: _listening ? Colors.black : t.bg, size: 22),
                  onPressed: hasText ? _send : _dictate,
                ),
              ),
            ]),
          ),
        ),
      ]),
    );
  }

  /// Messages with a day marker (a DateTime) before the first one of each day.
  List<Object> _withDays(List<ChatMessage> messages) {
    final out = <Object>[];
    String? last;
    for (final m in messages) {
      final day = localDay(m.at);
      if (day != last) {
        out.add(DateTime(m.at.year, m.at.month, m.at.day));
        last = day;
      }
      out.add(m);
    }
    return out;
  }
}

class _DayChip extends StatelessWidget {
  const _DayChip(this.day);
  final DateTime day;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final today = DateTime.now();
    final diff = DateTime(today.year, today.month, today.day).difference(day).inDays;
    final text = diff == 0 ? 'Today' : diff == 1 ? 'Yesterday' : localDay(day);
    return Center(
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 10),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
        decoration: BoxDecoration(color: t.bgTertiary, borderRadius: BorderRadius.circular(8)),
        child: Text(text, style: GoogleFonts.poppins(fontSize: 11, color: t.text3)),
      ),
    );
  }
}

/// What Claude is doing at the moment (editing a file, running tests): a quiet line, not a bubble.
class _SystemLine extends StatelessWidget {
  const _SystemLine(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 3, horizontal: 8),
        child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center, style: GoogleFonts.poppins(fontSize: 11, color: Tok.of(context).text4)),
      );
}

/// The three bouncing dots of a messaging app: Claude is typing, working or waiting its turn.
class _Typing extends StatefulWidget {
  const _Typing();

  @override
  State<_Typing> createState() => _TypingState();
}

class _TypingState extends State<_Typing> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1200))..repeat();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Align(
      alignment: Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 4),
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 14),
        decoration: BoxDecoration(color: t.bgTertiary, borderRadius: const BorderRadius.only(topLeft: Radius.circular(4), topRight: Radius.circular(16), bottomLeft: Radius.circular(16), bottomRight: Radius.circular(16))),
        child: AnimatedBuilder(
          animation: _c,
          builder: (context, _) => Row(mainAxisSize: MainAxisSize.min, children: [
            for (var i = 0; i < 3; i++)
              Builder(builder: (context) {
                // Each dot rises and falls a little after the one before it.
                final phase = ((_c.value - i * 0.15) % 1.0 + 1.0) % 1.0;
                final lift = phase < 0.5 ? (phase < 0.25 ? phase / 0.25 : (0.5 - phase) / 0.25) : 0.0;
                return Container(margin: const EdgeInsets.symmetric(horizontal: 2), transform: Matrix4.translationValues(0, -5 * lift, 0), width: 7, height: 7, decoration: BoxDecoration(color: t.text4.withValues(alpha: 0.5 + 0.5 * lift), shape: BoxShape.circle));
              }),
          ]),
        ),
      ),
    );
  }
}

class _Bubble extends StatelessWidget {
  const _Bubble(this.m, {required this.read, required this.speaking, required this.onSpeak});
  final ChatMessage m;
  final bool read; // your message: Claude has read it (two ticks) or not yet (one tick)
  final bool speaking;
  final VoidCallback onSpeak;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final mine = m.role == 'user';
    final time = '${m.at.hour.toString().padLeft(2, '0')}:${m.at.minute.toString().padLeft(2, '0')}';
    final radius = BorderRadius.only(topLeft: Radius.circular(mine ? 16 : 4), topRight: Radius.circular(mine ? 4 : 16), bottomLeft: const Radius.circular(16), bottomRight: const Radius.circular(16));
    return Align(
      alignment: mine ? Alignment.centerRight : Alignment.centerLeft,
      child: Container(
        margin: const EdgeInsets.symmetric(vertical: 3),
        padding: const EdgeInsets.fromLTRB(12, 8, 12, 6),
        constraints: BoxConstraints(maxWidth: MediaQuery.of(context).size.width * 0.86),
        decoration: BoxDecoration(color: mine ? t.text : (m.kind == 'tests' ? t.bgSecondary : t.bgTertiary), borderRadius: radius, border: m.kind == 'tests' ? Border.all(color: t.border) : null),
        child: Column(crossAxisAlignment: CrossAxisAlignment.end, mainAxisSize: MainAxisSize.min, children: [
          Align(alignment: Alignment.centerLeft, child: mine ? SelectableText(m.text, style: GoogleFonts.poppins(fontSize: 14, height: 1.4, color: t.bg)) : MarkdownText(m.text)),
          const SizedBox(height: 2),
          Row(mainAxisSize: MainAxisSize.min, children: [
            if (!mine) InkWell(onTap: onSpeak, child: Padding(padding: const EdgeInsets.only(right: 8), child: Icon(speaking ? Icons.stop_circle_outlined : Icons.volume_up_outlined, size: 16, color: t.text4))),
            Text(time, style: GoogleFonts.poppins(fontSize: 10, color: mine ? t.bg.withValues(alpha: 0.6) : t.text4)),
            if (mine) Padding(padding: const EdgeInsets.only(left: 4), child: Icon(read ? Icons.done_all : Icons.done, size: 14, color: read ? brandSky : t.bg.withValues(alpha: 0.6))),
          ]),
        ]),
      ),
    );
  }
}
