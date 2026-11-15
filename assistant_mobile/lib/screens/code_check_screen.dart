import 'dart:async';

import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../widgets.dart';

const _verdictLabel = {'done': 'Looks finished', 'mostly_done': 'Mostly finished', 'partly_done': 'Partly finished', 'not_started': 'Not started', 'unclear': 'Unclear'};
const _shown = ['done', 'mostly_done', 'partly_done']; // the rest only counts

/// "Find finished work": Claude reads the project's code on the computer and says which open tasks are already built.
/// Tasks done in the code but still open get "Mark completed", which updates Plane too. Nothing changes without a tap.
class CodeCheckScreen extends StatefulWidget {
  const CodeCheckScreen({super.key, required this.store, required this.projectId, required this.projectName});
  final AppStore store;
  final String projectId;
  final String projectName;

  @override
  State<CodeCheckScreen> createState() => _CodeCheckScreenState();
}

class _CodeCheckScreenState extends State<CodeCheckScreen> {
  CodeCheck? _check;
  String? _error;
  final Set<String> _busy = {};
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 3), (_) {
      if (widget.store.foreground && (_check?.running ?? false)) _load();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final check = await widget.store.api.codeCheck(widget.projectId);
      if (mounted) {
        setState(() {
          _check = check;
          _error = null;
        });
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _start() async {
    try {
      final check = await widget.store.api.startCodeCheck(widget.projectId);
      if (mounted) setState(() => _check = check);
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
  }

  Future<void> _act(CodeFinding f, {required bool complete}) async {
    setState(() => _busy.add(f.taskId));
    final failure = await widget.store.run(() => complete ? widget.store.api.completeFromCheck(widget.projectId, f.taskId) : widget.store.api.dismissFinding(widget.projectId, f.taskId));
    if (!mounted) return;
    setState(() => _busy.remove(f.taskId));
    if (failure != null) {
      toast(context, failure);
    } else if (complete) {
      toast(context, 'Marked completed', action: SnackBarAction(label: 'Undo', onPressed: () => widget.store.run(() => widget.store.api.undo(widget.projectId, f.taskId))));
    }
    await _load();
  }

  Future<void> _completeAll(List<CodeFinding> list) async {
    for (final f in list) {
      if (f.canComplete && !f.applied) await _act(f, complete: true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final c = _check;
    final visible = (c?.findings ?? const <CodeFinding>[]).where((f) => !(c?.dismissed.contains(f.taskId) ?? false)).toList();
    final listed = visible.where((f) => _shown.contains(f.verdict)).toList()..sort((a, b) => _shown.indexOf(a.verdict).compareTo(_shown.indexOf(b.verdict)));
    final running = c?.running ?? false;
    final finished = c != null && !running && c.finishedAt != null;
    final completable = listed.where((f) => f.canComplete && !f.applied).toList();
    final percent = c != null && c.total > 0 ? (c.checked * 100 / c.total).round() : 0;

    Widget body;
    if (c == null) {
      body = Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: ts(15, c: t.errorText))) : const CircularProgressIndicator());
    } else if (running) {
      body = ListView(padding: const EdgeInsets.fromLTRB(18, 8, 18, 24), children: [
        BigNumber(percent, size: 120, unit: '%'),
        const SizedBox(height: 10),
        Text(c.message ?? (c.total > 0 ? 'Reading your project' : 'Waiting for your computer to start'), style: ts(19, c: t.text)),
        const SizedBox(height: 16),
        ThinBar(c.total > 0 ? c.checked / c.total : 0, height: 12, color: t.text),
      ]);
    } else if (!finished) {
      body = ListView(padding: const EdgeInsets.fromLTRB(18, 8, 18, 24), children: [
        Text('Is anything already finished?', style: ts(34, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
        const SizedBox(height: 14),
        Text('Claude reads your project and tells you which open tasks are already built, so your list stays honest. Nothing changes until you say yes.', style: ts(17, c: t.text4, ls: -0.01, h: 1.4)),
        if (c.status == 'failed' && c.message != null) Padding(padding: const EdgeInsets.only(top: 16), child: Text(c.message!, style: ts(15, c: t.errorText))),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 16), child: Text(_error!, style: ts(15, c: t.errorText))),
      ]);
    } else {
      body = RefreshIndicator(
        color: t.text,
        onRefresh: _load,
        child: ListView(padding: const EdgeInsets.only(bottom: 24), physics: const AlwaysScrollableScrollPhysics(), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(18, 8, 18, 0),
            child: Text(listed.isEmpty ? 'Nothing looks finished yet' : '${listed.length} ${listed.length == 1 ? 'task looks' : 'tasks look'} finished', style: ts(34, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
          ),
          if (listed.isNotEmpty) Padding(padding: const EdgeInsets.fromLTRB(18, 8, 18, 0), child: Text('Tap Yes to mark a task done.', style: ts(16, c: t.text4, ls: 0))),
          Padding(padding: const EdgeInsets.only(top: 12), child: Rows(children: [for (final f in listed) _FindingRow(finding: f, busy: _busy.contains(f.taskId), onComplete: () => _act(f, complete: true), onHide: () => _act(f, complete: false))])),
        ]),
      );
    }

    Widget? dock;
    if (c != null) {
      dock = Dock(
        child: running
            ? const BigButton(label: 'Working', busy: true, onTap: null)
            : !finished
                ? BigButton(label: 'Start', icon: Icons.play_arrow, onTap: _start)
                : completable.length > 1
                    ? BigButton(label: 'Yes to all', icon: Icons.check, onTap: () => _completeAll(completable))
                    : BigButton(label: 'Check again', icon: Icons.refresh, onTap: _start),
      );
    }
    return PageFrame(header: const AppHeader(back: true, pill: 'Find finished work'), body: body, dock: dock);
  }
}

class _FindingRow extends StatelessWidget {
  const _FindingRow({required this.finding, required this.busy, required this.onComplete, required this.onHide});
  final CodeFinding finding;
  final bool busy;
  final VoidCallback onComplete;
  final VoidCallback onHide;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final f = finding;
    final sure = f.confidence == 'high' ? 'Sure' : f.confidence == 'medium' ? 'Fairly sure' : 'Not sure';
    return Container(
      padding: const EdgeInsets.symmetric(vertical: 14),
      decoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(f.title, style: ts(17, c: t.text, ls: -0.025, h: 1.2)),
        const SizedBox(height: 7),
        Text('${_verdictLabel[f.verdict] ?? f.verdict}  ·  $sure', style: ts(14, c: t.text4, ls: 0)),
        if (f.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text(f.note, style: ts(14, c: t.text4, ls: 0, h: 1.35))),
        const SizedBox(height: 12),
        if (f.applied)
          StateLine(TaskState.done, label: 'Marked done')
        else
          Row(children: [
            RowButton('No', color: t.bgTertiary, onTap: busy ? () {} : onHide),
            if (f.canComplete) ...[const SizedBox(width: 8), RowButton('Yes', icon: Icons.check, onTap: busy ? () {} : onComplete)],
          ]),
      ]),
    );
  }
}
