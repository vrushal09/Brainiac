import 'package:flutter/material.dart';

import '../api.dart';
import '../assistant_view.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../voice.dart';
import '../widgets.dart';
import 'task_screen.dart';

/// The ask bar: one place to type or speak a question about your work. Tap it to type, tap the mic to speak. It replaces
/// searching and filtering: ask for what you want to see and the Assistant builds the screen for it.
class AskBar extends StatelessWidget {
  const AskBar({super.key, required this.store, this.projectId, this.projectName, this.hint = 'Ask anything'});
  final AppStore store;
  final String? projectId;
  final String? projectName;
  final String hint;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return GestureDetector(
      onTap: () => showAssistant(context, store, projectId: projectId, projectName: projectName),
      behavior: HitTestBehavior.opaque,
      child: Container(
        height: 56,
        padding: const EdgeInsets.only(left: 18, right: 6),
        decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(20)),
        child: Row(children: [
          Icon(Icons.auto_awesome, size: 20, color: t.text),
          const SizedBox(width: 12),
          Expanded(child: Text(hint, style: ts(16, c: t.text4, ls: 0))),
          GestureDetector(
            onTap: () => showAssistant(context, store, projectId: projectId, projectName: projectName, listen: true),
            child: Container(width: 44, height: 44, decoration: BoxDecoration(color: t.text, borderRadius: BorderRadius.circular(15)), child: Icon(Icons.mic, size: 22, color: t.bg)),
          ),
        ]),
      ),
    );
  }
}

/// Opens the ask window: a tall sheet that rises over the page you are on. What you ask comes back as a custom screen inside it.
Future<void> showAssistant(BuildContext context, AppStore store, {String? projectId, String? projectName, bool listen = false}) {
  return showModalBottomSheet<void>(
    context: context,
    useRootNavigator: true,
    isScrollControlled: true,
    backgroundColor: Colors.transparent,
    barrierColor: Colors.black54,
    builder: (_) => _AssistantSheet(parent: context, store: store, projectId: projectId, projectName: projectName, listen: listen),
  );
}

class _AssistantSheet extends StatefulWidget {
  const _AssistantSheet({required this.parent, required this.store, this.projectId, this.projectName, this.listen = false});
  final BuildContext parent; // the page that opened this: tasks open on top of it
  final AppStore store;
  final String? projectId;
  final String? projectName;
  final bool listen;

  @override
  State<_AssistantSheet> createState() => _AssistantSheetState();
}

class _AssistantSheetState extends State<_AssistantSheet> {
  final _text = TextEditingController();
  final _voice = VoiceInput();
  bool _listening = false;
  bool _loading = false;
  String? _asked;
  AssistantView? _view;
  String? _error;

  @override
  void initState() {
    super.initState();
    _text.addListener(() => setState(() {}));
    if (widget.listen) WidgetsBinding.instance.addPostFrameCallback((_) => _toggleMic());
  }

  @override
  void dispose() {
    _voice.stop();
    _text.dispose();
    super.dispose();
  }

  List<String> get _suggestions => widget.projectId == null
      ? const ['Show today\'s tasks', 'What needs me now?', 'Progress of everything running', 'Show my computer screen']
      : const ['What is left in this project?', 'Progress report', 'What is overdue?', 'Show my computer screen'];

  Future<void> _toggleMic() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    setState(() => _listening = true);
    final ok = await _voice.start(
      onText: (text, _) => _text.value = TextEditingValue(text: text, selection: TextSelection.collapsed(offset: text.length)),
      onDone: () {
        if (!mounted) return;
        setState(() => _listening = false);
        if (_text.text.trim().isNotEmpty) _send(); // spoken: it goes as soon as you stop talking
      },
    );
    if (!ok && mounted) {
      setState(() => _listening = false);
      toast(context, 'Voice needs the microphone and speech recognition allowed for this app.');
    }
  }

  Future<void> _send([String? override]) async {
    final question = (override ?? _text.text).trim();
    if (question.isEmpty || _loading) return;
    await _voice.stop();
    final previous = _view == null || _asked == null ? null : (ask: _asked!, title: _view!.title);
    setState(() {
      _loading = true;
      _error = null;
      _asked = question;
      _text.clear();
    });
    try {
      final view = await widget.store.api.ask(question, projectId: widget.projectId, previous: previous);
      if (mounted) {
        setState(() {
          _view = view;
          _loading = false;
        });
      }
    } on ApiError catch (e) {
      if (mounted) {
        setState(() {
          _error = e.message;
          _loading = false;
        });
      }
    }
  }

  // Tasks open on the page behind this window, so closing the window is the way back.
  void _openTask(ViewTask task) {
    Navigator.of(context).pop();
    if (widget.parent.mounted) openTask(widget.parent, widget.store, task.projectId, task.id, task.title);
  }

  Future<void> _action(({String label, String action, String taskId}) a, ViewTask? task) async {
    if (task == null) return;
    if (a.action == 'open_task') return _openTask(task);
    final parent = widget.parent;
    if (a.action == 'open_chat') {
      Navigator.of(context).pop();
      if (parent.mounted) openChat(parent, widget.store, task.projectId, task.id, task.title);
    } else if (a.action == 'approve') {
      Navigator.of(context).pop();
      if (parent.mounted) await approveWork(parent, widget.store, task.projectId, task.id, task.title);
    } else if (a.action == 'start') {
      final failure = await widget.store.startPr(task.projectId, task.id);
      if (mounted) toast(context, failure ?? 'The Assistant is on it');
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final keyboard = MediaQuery.viewInsetsOf(context).bottom;
    final hasText = _text.text.trim().isNotEmpty;
    return Padding(
      padding: EdgeInsets.only(bottom: keyboard),
      child: FractionallySizedBox(
        heightFactor: keyboard > 0 ? 0.96 : 0.93,
        child: Container(
          decoration: BoxDecoration(color: t.bg, borderRadius: const BorderRadius.vertical(top: Radius.circular(30))),
          clipBehavior: Clip.antiAlias,
          child: Column(children: [
            const SizedBox(height: 10),
            Container(width: 40, height: 5, decoration: BoxDecoration(color: t.borderStrong, borderRadius: BorderRadius.circular(3))),
            Padding(
              padding: const EdgeInsets.fromLTRB(18, 12, 12, 4),
              child: Row(children: [
                Icon(Icons.auto_awesome, size: 20, color: t.text),
                const SizedBox(width: 10),
                Expanded(child: Text(widget.projectName == null ? 'Ask' : 'Ask · ${widget.projectName}', maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(20, w: FontWeight.w600, c: t.text, ls: -0.03))),
                SqButton(icon: Icons.close, size: 40, tooltip: 'Close', onTap: () => Navigator.of(context).pop()),
              ]),
            ),
            Expanded(
              child: AnimatedSwitcher(
                duration: const Duration(milliseconds: 300),
                switchInCurve: Curves.easeOutCubic,
                switchOutCurve: Curves.easeIn,
                transitionBuilder: (child, animation) => FadeTransition(opacity: animation, child: SlideTransition(position: Tween(begin: const Offset(0, 0.03), end: Offset.zero).animate(animation), child: child)),
                child: _loading ? _Thinking(key: const ValueKey('loading'), question: _asked ?? '') : _error != null ? _problem(t) : _view != null ? _result(t, _view!) : _empty(t),
              ),
            ),
            _composer(t, hasText),
          ]),
        ),
      ),
    );
  }

  Widget _empty(Tok t) => ListView(
        key: const ValueKey('empty'),
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
        children: [
          Text(_listening ? 'Listening…' : 'What do you want to see?', style: ts(34, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
          const SizedBox(height: 10),
          Text(widget.projectId == null ? 'Ask about any task, project or what the Assistant is doing. You get a screen made for your question.' : 'Ask about this project. You get a screen made for your question.', style: ts(16, c: t.text4, ls: -0.01, h: 1.4)),
          const SizedBox(height: 22),
          for (final s in _suggestions)
            Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: GestureDetector(
                onTap: () => _send(s),
                child: Container(height: 54, padding: const EdgeInsets.symmetric(horizontal: 16), decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(16)), child: Row(children: [Expanded(child: Text(s, style: ts(16, w: FontWeight.w500, c: t.text))), Icon(Icons.north_west, size: 16, color: t.text4)])),
              ),
            ),
        ],
      );

  Widget _problem(Tok t) => ListView(
        key: const ValueKey('error'),
        padding: const EdgeInsets.fromLTRB(18, 16, 18, 16),
        children: [
          if (_asked != null) Text(_asked!, style: ts(15, c: t.text4, ls: 0)),
          const SizedBox(height: 10),
          Text('That did not work', style: ts(30, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
          const SizedBox(height: 10),
          Text(_error ?? '', style: ts(16, c: t.errorText, ls: 0, h: 1.4)),
          const SizedBox(height: 18),
          if (_asked != null) Align(alignment: Alignment.centerLeft, child: RowButton('Try again', icon: Icons.refresh, onTap: () => _send(_asked))),
        ],
      );

  Widget _result(Tok t, AssistantView view) => ListView(
        key: ValueKey(view.hashCode),
        padding: const EdgeInsets.fromLTRB(18, 8, 18, 20),
        children: [
          if (_asked != null) Text(_asked!, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(15, c: t.text4, ls: 0)),
          const SizedBox(height: 6),
          _Reveal(0, Text(view.title, style: ts(34, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1))),
          const SizedBox(height: 16),
          for (var i = 0; i < view.blocks.length; i++)
            _Reveal(i + 1, Padding(padding: const EdgeInsets.only(bottom: 18), child: _block(t, view, view.blocks[i]))),
        ],
      );

  Widget _block(Tok t, AssistantView view, ViewBlock b) {
    Color toneBg(Tone tone) => switch (tone) {
          Tone.good => brandMint.withValues(alpha: 0.16),
          Tone.warn => brandYellow.withValues(alpha: 0.3),
          Tone.bad => brandOrange.withValues(alpha: 0.12),
          Tone.neutral => t.bgSecondary,
        };
    Color toneFg(Tone tone) => switch (tone) {
          Tone.good => brandMint,
          Tone.bad => brandOrange,
          _ => t.text,
        };
    switch (b) {
      case TextBlock():
        return MarkdownText(b.text, fontSize: 17);
      case CalloutBlock():
        return Container(width: double.infinity, padding: const EdgeInsets.all(16), decoration: BoxDecoration(color: toneBg(b.tone), borderRadius: BorderRadius.circular(20)), child: Text(b.text, style: ts(17, w: FontWeight.w500, c: t.text, ls: -0.015, h: 1.3)));
      case StatsBlock():
        return Row(children: [
          for (var i = 0; i < b.items.length; i++) ...[
            if (i > 0) const SizedBox(width: 8),
            Expanded(
              child: Container(
                padding: const EdgeInsets.all(14),
                decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(20)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  FittedBox(fit: BoxFit.scaleDown, alignment: Alignment.centerLeft, child: Text(b.items[i].value, style: ts(38, w: FontWeight.w400, c: toneFg(b.items[i].tone), ls: -0.06, h: 1))),
                  const SizedBox(height: 6),
                  Text(b.items[i].label, maxLines: 2, style: ts(13, c: t.text4, ls: 0)),
                ]),
              ),
            ),
          ],
        ]);
      case ProgressBlock():
        return Column(children: [
          for (final p in b.items)
            Padding(
              padding: const EdgeInsets.only(bottom: 14),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Row(children: [Expanded(child: Text(p.label, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(16, w: FontWeight.w500, c: t.text))), Text('${(p.value * 100).round()}%', style: ts(16, w: FontWeight.w600, c: t.text))]),
                const SizedBox(height: 8),
                ThinBar(p.value, height: 10),
                if (p.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(p.note, style: ts(13, c: t.text4, ls: 0))),
              ]),
            ),
        ]);
      case ListBlock():
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (b.title.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(b.title, style: ts(14, w: FontWeight.w600, c: t.text4, ls: 0))),
          for (final i in b.items)
            Container(
              width: double.infinity,
              padding: const EdgeInsets.symmetric(vertical: 12),
              decoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
              child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Padding(padding: const EdgeInsets.only(top: 7, right: 12), child: Container(width: 9, height: 9, decoration: BoxDecoration(color: i.tone == Tone.neutral ? t.text4 : (i.tone == Tone.good ? brandMint : i.tone == Tone.bad ? brandOrange : brandYellow), shape: BoxShape.circle))),
                Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(i.title, style: ts(17, c: t.text, ls: -0.02, h: 1.25)), if (i.subtitle.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 3), child: Text(i.subtitle, style: ts(14, c: t.text4, ls: 0, h: 1.3)))])),
              ]),
            ),
        ]);
      case TasksBlock():
        final tasks = [for (final id in b.ids) if (view.tasks[id] != null) view.tasks[id]!];
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (b.title.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(b.title, style: ts(14, w: FontWeight.w600, c: t.text4, ls: 0))),
          for (final task in tasks)
            TaskTile(title: task.title, state: task.state, project: task.projectName, progress: task.state == TaskState.working ? task.progress : null, onTap: () => _openTask(task)),
        ]);
      case ScreenshotBlock():
        return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (b.image != null)
            ClipRRect(borderRadius: BorderRadius.circular(20), child: Image.memory(b.image!, fit: BoxFit.fitWidth, width: double.infinity, gaplessPlayback: true))
          else
            Container(height: 120, alignment: Alignment.center, decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(20)), child: Text('Could not take a picture. Is the computer on?', style: ts(15, c: t.text4, ls: 0))),
          if (b.caption.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8), child: Text(b.caption, style: ts(14, c: t.text4, ls: 0))),
        ]);
      case ActionsBlock():
        return Wrap(spacing: 8, runSpacing: 8, children: [
          for (final a in b.items) RowButton(a.label, color: a.action == 'approve' ? brandMint : null, onTap: () => _action(a, view.tasks[a.taskId])),
        ]);
    }
  }

  Widget _composer(Tok t, bool hasText) => Container(
        padding: EdgeInsets.fromLTRB(14, 8, 14, MediaQuery.viewInsetsOf(context).bottom > 0 ? 10 : MediaQuery.paddingOf(context).bottom + 12),
        decoration: BoxDecoration(color: t.bg, border: Border(top: BorderSide(color: t.border))),
        child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Expanded(
            child: Container(
              constraints: const BoxConstraints(minHeight: 52),
              padding: const EdgeInsets.symmetric(horizontal: 16),
              decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(20)),
              child: TextField(
                controller: _text,
                minLines: 1,
                maxLines: 4,
                textCapitalization: TextCapitalization.sentences,
                textInputAction: TextInputAction.send,
                onSubmitted: (_) => _send(),
                style: ts(16, c: t.text, ls: 0),
                decoration: InputDecoration(border: InputBorder.none, hintText: _listening ? 'Listening…' : 'Type or tap the mic', hintStyle: ts(16, c: t.text4, ls: 0)),
              ),
            ),
          ),
          const SizedBox(width: 8),
          SqButton(icon: _listening ? Icons.stop : Icons.mic, size: 52, tooltip: _listening ? 'Stop' : 'Speak', onTap: _toggleMic, dark: !_listening && !hasText ? true : false),
          if (hasText) ...[const SizedBox(width: 8), SqButton(icon: Icons.arrow_upward, size: 52, dark: true, tooltip: 'Ask', onTap: _send)],
        ]),
      );
}

/// A block eases in: fades up a little, one after the other, so the screen seems to be built as you watch.
class _Reveal extends StatelessWidget {
  const _Reveal(this.index, this.child);
  final int index;
  final Widget child;

  @override
  Widget build(BuildContext context) => TweenAnimationBuilder<double>(
        tween: Tween(begin: 0, end: 1),
        duration: Duration(milliseconds: 260 + 90 * index.clamp(0, 8)),
        curve: Curves.easeOutCubic,
        builder: (context, v, child) => Opacity(opacity: v, child: Transform.translate(offset: Offset(0, 14 * (1 - v)), child: child)),
        child: child,
      );
}

/// While the Assistant works out the answer: your question, and quiet placeholder lines.
class _Thinking extends StatefulWidget {
  const _Thinking({super.key, required this.question});
  final String question;

  @override
  State<_Thinking> createState() => _ThinkingState();
}

class _ThinkingState extends State<_Thinking> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1100))..repeat(reverse: true);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    Widget bar(double width, double height) => Container(width: width, height: height, decoration: BoxDecoration(color: t.bgTertiary, borderRadius: BorderRadius.circular(height / 2.5)));
    return ListView(
      physics: const NeverScrollableScrollPhysics(),
      padding: const EdgeInsets.fromLTRB(18, 8, 18, 20),
      children: [
        Text(widget.question, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(15, c: t.text4, ls: 0)),
        const SizedBox(height: 6),
        Text('Working on it…', style: ts(34, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
        const SizedBox(height: 22),
        FadeTransition(
          opacity: Tween(begin: 0.45, end: 1.0).animate(_c),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(width: double.infinity, height: 92, decoration: BoxDecoration(color: t.bgTertiary, borderRadius: BorderRadius.circular(20))),
            const SizedBox(height: 18),
            bar(MediaQuery.sizeOf(context).width * 0.8, 16),
            const SizedBox(height: 12),
            bar(MediaQuery.sizeOf(context).width * 0.62, 16),
            const SizedBox(height: 12),
            bar(MediaQuery.sizeOf(context).width * 0.7, 16),
          ]),
        ),
      ],
    );
  }
}
