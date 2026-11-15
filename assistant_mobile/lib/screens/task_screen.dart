import 'dart:async';

import 'package:flutter/material.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../see_build.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../widgets.dart';
import 'chat_screen.dart';
import 'report_screen.dart';

/// Opens a task as a full page inside the tab you are on, so the header and the bottom bar stay the same.
void openTask(BuildContext context, AppStore store, String projectId, String taskId, String title) {
  Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => TaskScreen(store: store, projectId: projectId, taskId: taskId, title: title)));
}

/// The chat covers the whole screen (it has its own message box), so it opens above the tab bar.
void openChat(BuildContext context, AppStore store, String projectId, String taskId, String title) {
  Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(builder: (_) => ChatScreen(store: store, projectId: projectId, taskId: taskId, title: title)));
}

/// "Approve" in plain words: Claude has checked the work, and this adds it to the product. Asks once, then does it.
Future<bool> approveWork(BuildContext context, AppStore store, String projectId, String taskId, String title) async {
  final t = Tok.of(context);
  final yes = await showModalBottomSheet<bool>(
    context: context,
    useRootNavigator: true,
    showDragHandle: true,
    builder: (c) => SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 0, 18, 12),
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Approve this work?', style: ts(32, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
          const SizedBox(height: 10),
          Text('"$title" will be added to your product. Claude has already checked it.', style: ts(17, c: t.text4, ls: -0.01, h: 1.35)),
          const SizedBox(height: 22),
          BigButton(label: 'Yes, approve', icon: Icons.check, color: brandMint, onTap: () => Navigator.pop(c, true)),
          const SizedBox(height: 8),
          GestureDetector(onTap: () => Navigator.pop(c, false), child: Container(height: 56, alignment: Alignment.center, child: Text('Not yet', style: ts(16, w: FontWeight.w600, c: t.text)))),
        ]),
      ),
    ),
  );
  if (yes != true || !context.mounted) return false;
  final failure = await store.merge(projectId, taskId);
  if (context.mounted) toast(context, failure ?? 'Approved');
  return failure == null;
}

/// One task. Says in plain words where it stands, shows the one thing you can do about it, and keeps the technical
/// details folded under "Details".
class TaskScreen extends StatefulWidget {
  const TaskScreen({super.key, required this.store, required this.projectId, required this.taskId, required this.title});
  final AppStore store;
  final String projectId;
  final String taskId;
  final String title;

  @override
  State<TaskScreen> createState() => _TaskScreenState();
}

class _TaskScreenState extends State<TaskScreen> {
  TaskDetail? _task;
  PrReport? _report;
  String? _question;
  String? _error;
  bool _details = false;
  bool _busy = false;
  Timer? _timer;

  AppStore get _s => widget.store;
  String get _p => widget.projectId;

  @override
  void initState() {
    super.initState();
    _load();
    _s.changed.addListener(_load);
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (_s.foreground) _load();
    });
  }

  @override
  void dispose() {
    _s.changed.removeListener(_load);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final t = await _s.api.task(_p, widget.taskId);
      if (!mounted) return;
      setState(() {
        _task = t;
        _error = null;
      });
      final state = stateOf(t.status, t.pr);
      if (state == TaskState.ready && _report == null) {
        _s.api.report(_p, widget.taskId).then((r) => mounted ? setState(() => _report = r) : null).catchError((_) {});
      }
      if (state == TaskState.needs) {
        final c = await _s.api.chat(_p, widget.taskId);
        final said = c.messages.where((m) => m.role == 'assistant' && m.kind == 'text').toList();
        if (mounted && said.isNotEmpty) setState(() => _question = said.last.text);
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _answer(String text) async {
    setState(() => _busy = true);
    final failure = await _s.run(() => _s.api.sendMessage(_p, widget.taskId, text));
    if (!mounted) return;
    setState(() => _busy = false);
    toast(context, failure ?? 'Sent to Claude');
  }

  Future<void> _pickDay(TaskDetail t, {required bool completed}) async {
    final current = DateTime.tryParse((completed ? t.completedAt : t.dueAt) ?? '') ?? DateTime.now();
    final picked = await showDatePicker(context: context, initialDate: current, firstDate: DateTime(2020), lastDate: DateTime(2100));
    if (picked == null || !mounted) return;
    final day = localDay(picked);
    final failure = completed ? await _s.setCompleted(_p, t.id, day) : await _s.setDue(_p, t.id, day);
    if (mounted) toast(context, failure ?? 'Saved');
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final d = _task;
    final project = _s.projectById(_p);
    final header = AppHeader(back: true, pill: project?.name ?? 'Task', pillColor: t.text4);
    if (d == null) {
      return PageFrame(header: header, body: Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: ts(15, c: t.text4))) : const CircularProgressIndicator()));
    }
    final pr = d.pr;
    final state = stateOf(d.status, pr);
    return PageFrame(
      header: AppHeader(back: true, pill: project?.name ?? 'Task', pillColor: state.dot(t), pillLeading: project == null ? null : ProjectAvatar(api: _s.api, projectId: _p, name: project.name, hasLogo: project.hasLogo, size: 26)),
      dock: _dock(d, state),
      body: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(18, 6, 18, 0),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(d.title, style: ts(32, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
            const SizedBox(height: 14),
            StateLine(state, size: 17),
            if (state == TaskState.working || state == TaskState.stuck && pr != null) ...[
              const SizedBox(height: 14),
              ThinBar(state == TaskState.working ? progressOf(pr) : 0.95, height: 12, color: state == TaskState.stuck ? brandOrange : null),
              const SizedBox(height: 8),
              Text(phaseOf(state, pr), style: ts(14, c: t.text4, ls: 0)),
            ] else if (state != TaskState.todo && state != TaskState.done) ...[
              const SizedBox(height: 6),
              Text(phaseOf(state, pr), style: ts(14, c: t.text4, ls: 0)),
            ],
          ]),
        ),
        const SizedBox(height: 18),
        ..._middle(d, state, t),
        const SizedBox(height: 8),
        Rows(children: [
          PlainRow(top: false, icon: Icons.chat_bubble_outline, title: 'Talk to Claude', subtitle: 'Ask anything about this task', onTap: () => openChat(context, _s, _p, d.id, d.title)),
          if (state == TaskState.ready) PlainRow(icon: Icons.desktop_windows_outlined, title: 'See it on my computer', subtitle: 'Try the result before you approve', onTap: () => seeBuildOnPc(context, _s, _p, d.id)),
          if (state == TaskState.ready && pr?.preview?.status == 'ready') PlainRow(icon: Icons.stop_circle_outlined, title: 'Stop the test copy', onTap: () async => toast(context, await _s.previewStop(_p, d.id) ?? 'Stopped')),
          if (pr?.prUrl != null) PlainRow(icon: Icons.description_outlined, title: 'Read the report', subtitle: 'What was done, and what was checked', onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ReportScreen(store: _s, projectId: _p, taskId: d.id)))),
          PlainRow(icon: Icons.tune, title: 'Details', chevron: false, onTap: () => setState(() => _details = !_details)),
        ]),
        if (_details) _detailsBlock(d, t),
      ]),
    );
  }

  List<Widget> _middle(TaskDetail d, TaskState state, Tok t) {
    final r = _report;
    switch (state) {
      case TaskState.needs:
        return [
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 18),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(22)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              StateLine(TaskState.needs, label: 'Claude asks'),
              const SizedBox(height: 8),
              if (_question != null) MarkdownText(_question!, fontSize: 18) else Text(d.pr?.message ?? 'Claude needs a decision from you.', style: ts(18, c: t.text, h: 1.3)),
              const SizedBox(height: 14),
              for (final a in const ['Yes, go ahead', 'No, do not do that', 'Skip this for now'])
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: GestureDetector(
                    onTap: _busy ? null : () => _answer(a),
                    child: Container(height: 52, padding: const EdgeInsets.symmetric(horizontal: 16), decoration: BoxDecoration(color: t.bg, borderRadius: BorderRadius.circular(15)), alignment: Alignment.centerLeft, child: Text(a, style: ts(16, w: FontWeight.w600, c: t.text))),
                  ),
                ),
            ]),
          ),
        ];
      case TaskState.ready:
        final s = r?.stats;
        return [
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 18),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: brandMint.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(22)),
            child: Column(children: [
              _tick('Everything was checked', t),
              if (s != null && s.counted) _tick('${s.passed} tests passed${s.failed > 0 ? ', ${s.failed} failed' : ''}', t, bad: s.failed > 0),
              if (r != null && r.files.isNotEmpty) _tick('${r.files.length} ${r.files.length == 1 ? 'file' : 'files'} changed', t),
            ]),
          ),
        ];
      case TaskState.stuck:
        return [
          Container(
            margin: const EdgeInsets.symmetric(horizontal: 18),
            padding: const EdgeInsets.all(16),
            decoration: BoxDecoration(color: brandOrange.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(22)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(d.pr?.waitingFor == 'tests' ? 'A check failed' : 'Claude is waiting for you', style: ts(18, w: FontWeight.w600, c: brandOrange)),
              if ((d.pr?.message ?? '').isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(d.pr!.message!, style: ts(16, c: t.text, ls: -0.01, h: 1.3))),
            ]),
          ),
        ];
      default:
        return [if (d.summary.isNotEmpty) Padding(padding: const EdgeInsets.symmetric(horizontal: 18), child: MarkdownText(d.summary, fontSize: 15))];
    }
  }

  Widget _tick(String text, Tok t, {bool bad = false}) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 5),
        child: Row(children: [Icon(bad ? Icons.close : Icons.check, size: 20, color: bad ? brandOrange : brandMint), const SizedBox(width: 10), Expanded(child: Text(text, style: ts(16, c: t.text, ls: -0.01)))]),
      );

  Widget? _dock(TaskDetail d, TaskState state) {
    final pr = d.pr;
    switch (state) {
      case TaskState.todo:
        return Dock(child: BigButton(label: 'Let Claude start', icon: Icons.play_arrow, busy: _busy, onTap: () async {
          setState(() => _busy = true);
          final failure = await _s.startPr(_p, d.id);
          if (!mounted) return;
          setState(() => _busy = false);
          toast(context, failure ?? 'Claude is on it');
        }));
      case TaskState.working:
        return Dock(child: BigButton(label: 'Watch Claude work', icon: Icons.visibility_outlined, onTap: () => openChat(context, _s, _p, d.id, d.title)));
      case TaskState.needs:
        return Dock(child: BigButton(label: 'Answer in chat', icon: Icons.chat_bubble_outline, color: brandOrange, onTap: () => openChat(context, _s, _p, d.id, d.title)));
      case TaskState.ready:
        return Dock(child: BigButton(label: 'Approve', icon: Icons.check, color: brandMint, onTap: () async {
          final ok = await approveWork(context, _s, _p, d.id, d.title);
          if (ok && mounted) Navigator.of(context).maybePop();
        }));
      case TaskState.stuck:
        if (pr != null && pr.failed) {
          return Dock(child: BigButton(label: 'Try again', icon: Icons.auto_awesome, color: brandOrange, onTap: () async => toast(context, await _s.startPr(_p, d.id) ?? 'Claude is on it')));
        }
        return Dock(child: BigButton(label: 'Open chat', icon: Icons.chat_bubble_outline, color: brandOrange, onTap: () => openChat(context, _s, _p, d.id, d.title)));
      case TaskState.done:
        return null;
    }
  }

  Widget _detailsBlock(TaskDetail d, Tok t) {
    Widget kv(String k, String v) => Padding(padding: const EdgeInsets.symmetric(vertical: 9), child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [SizedBox(width: 90, child: Text(k, style: ts(15, c: t.text4, ls: 0))), Expanded(child: Text(v, style: ts(15, c: t.text, ls: 0)))]));
    final stateName = d.state?.name ?? statusLabels[d.status] ?? d.status;
    return Padding(
      padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        kv('From', d.origin),
        kv('Status', stateName),
        kv('Due', d.dueAt ?? 'Not set'),
        kv('Assigned', d.owner == 'me' ? 'You' : 'Nobody'),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final s in d.states) _Choice(text: s.name, selected: d.stateId == s.id && d.status != 'blocked', onTap: () async => toast(context, await _s.setTaskState(_p, d.id, s) ?? 'Set to ${s.name}')),
          if (d.states.isEmpty)
            for (final s in const ['todo', 'in_progress', 'blocked', 'done']) _Choice(text: statusLabels[s]!, selected: d.status == s, onTap: () async => toast(context, await _s.setTaskStatus(_p, d.id, s) ?? 'Set to ${statusLabels[s]}')),
        ]),
        const SizedBox(height: 12),
        Wrap(spacing: 8, runSpacing: 8, children: [
          _Small(icon: Icons.calendar_today_outlined, label: d.dueAt == null ? 'Set due date' : 'Due ${d.dueAt}', onTap: () => _pickDay(d, completed: false)),
          if (d.dueAt != null) _Small(icon: Icons.close, label: 'Clear date', onTap: () async => toast(context, await _s.setDue(_p, d.id, null) ?? 'Cleared')),
          if (d.owner == 'unassigned') _Small(icon: Icons.person_add_alt, label: 'Assign to me', onTap: () async => toast(context, await _s.assignToMe(_p, d.id) ?? 'Assigned to you')),
          if (d.canUndo) _Small(icon: Icons.undo, label: 'Undo last change', onTap: () async => toast(context, await _s.undo(_p, d.id) ?? 'Change undone')),
          if (d.url != null) _Small(icon: Icons.open_in_new, label: 'Open task', onTap: () => launchUrl(Uri.parse(d.url!), mode: LaunchMode.externalApplication)),
          if (d.pr?.prUrl != null) _Small(icon: Icons.call_merge, label: 'Open pull request', onTap: () => launchUrl(Uri.parse(d.pr!.prUrl!), mode: LaunchMode.externalApplication)),
        ]),
        const SizedBox(height: 8),
      ]),
    );
  }
}

class _Choice extends StatelessWidget {
  const _Choice({required this.text, required this.selected, required this.onTap});
  final String text;
  final bool selected;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
        decoration: BoxDecoration(color: selected ? t.text : Colors.transparent, borderRadius: BorderRadius.circular(14), border: Border.all(color: selected ? t.text : t.borderStrong)),
        child: Text(text, style: ts(14, w: FontWeight.w600, c: selected ? t.bg : t.text)),
      ),
    );
  }
}

class _Small extends StatelessWidget {
  const _Small({required this.icon, required this.label, required this.onTap});
  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
        decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(14)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(icon, size: 16, color: t.text), const SizedBox(width: 6), Text(label, style: ts(14, w: FontWeight.w600, c: t.text))]),
      ),
    );
  }
}
