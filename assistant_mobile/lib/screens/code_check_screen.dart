import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../widgets.dart';

const _verdictLabel = {'done': 'Done in code', 'mostly_done': 'Mostly done', 'partly_done': 'Partly done', 'not_started': 'Not started', 'unclear': 'Unclear'};
const _shown = ['done', 'mostly_done', 'partly_done']; // the rest only counts

/// "Check against code": Claude reads the project's code on the computer and says which open tasks are already built.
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

  String _headline(CodeCheck? c) {
    if (c == null) return '';
    if (c.running) return c.message ?? (c.total > 0 ? 'Claude is reading the code: ${c.checked} of ${c.total} tasks checked' : 'Waiting for the computer to start it');
    if (c.finishedAt == null) return 'Claude reads this project\'s code on your computer and says which open tasks are already built.';
    final at = c.finishedAt!;
    return 'Checked ${at.day}/${at.month} ${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final c = _check;
    final visible = (c?.findings ?? const <CodeFinding>[]).where((f) => !(c?.dismissed.contains(f.taskId) ?? false)).toList();
    final listed = visible.where((f) => _shown.contains(f.verdict)).toList()..sort((a, b) => _shown.indexOf(a.verdict).compareTo(_shown.indexOf(b.verdict)));
    final others = visible.length - listed.length;
    final running = c?.running ?? false;
    return Scaffold(
      appBar: AppBar(
        title: Text('Check against code', style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600)),
        bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border)),
      ),
      body: c == null
          ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: GoogleFonts.poppins(color: t.errorText))) : const CircularProgressIndicator())
          : RefreshIndicator(
              color: t.text,
              onRefresh: _load,
              child: ListView(padding: const EdgeInsets.only(bottom: 32), children: [
                Padding(
                  padding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Text(widget.projectName, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
                    const SizedBox(height: 4),
                    Text(_headline(c), style: GoogleFonts.poppins(fontSize: 14, color: t.text2)),
                    if (running && c.total > 0) ...[
                      const SizedBox(height: 10),
                      ClipRRect(borderRadius: BorderRadius.circular(4), child: LinearProgressIndicator(value: c.checked / c.total, minHeight: 4, backgroundColor: t.bgSecondary)),
                    ],
                    if (c.status == 'failed' && c.message != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(c.message!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
                    if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
                    const SizedBox(height: 12),
                    FilledButton.icon(
                      onPressed: running ? null : _start,
                      icon: running ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.fact_check_outlined, size: 18),
                      label: Text(running ? 'Checking' : (c.finishedAt == null ? 'Start check' : 'Check again')),
                    ),
                  ]),
                ),
                Divider(color: t.border),
                for (final f in listed) ...[_FindingTile(finding: f, busy: _busy.contains(f.taskId), onComplete: () => _act(f, complete: true), onHide: () => _act(f, complete: false)), Divider(color: t.border)],
                if (!running && c.finishedAt != null && listed.isEmpty)
                  Padding(padding: const EdgeInsets.all(40), child: Center(child: Text('None of the open tasks look built in the code yet.', textAlign: TextAlign.center, style: GoogleFonts.poppins(color: t.text4)))),
                if (!running && others > 0) Padding(padding: const EdgeInsets.all(16), child: Text('$others more ${others == 1 ? 'task is' : 'tasks are'} not started or unclear in the code.', style: GoogleFonts.poppins(fontSize: 12, color: t.text4))),
              ]),
            ),
    );
  }
}

class _FindingTile extends StatelessWidget {
  const _FindingTile({required this.finding, required this.busy, required this.onComplete, required this.onHide});
  final CodeFinding finding;
  final bool busy;
  final VoidCallback onComplete;
  final VoidCallback onHide;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final f = finding;
    final color = f.canComplete ? brandMint : brandYellow;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Tag(_verdictLabel[f.verdict] ?? f.verdict, color),
          Text(f.origin, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
          if (f.confidence != 'high') Text('${f.confidence} confidence', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
        ]),
        const SizedBox(height: 6),
        Text(f.title, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
        if (f.note.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(f.note, style: GoogleFonts.poppins(fontSize: 13, color: t.text3))),
        if (f.evidence.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 4), child: Text(f.evidence.join('  ·  '), style: GoogleFonts.robotoMono(fontSize: 11, color: t.text4))),
        const SizedBox(height: 8),
        if (f.applied)
          const Tag('Marked completed', brandMint, icon: Icons.check)
        else
          Row(children: [
            if (f.canComplete)
              FilledButton.icon(
                onPressed: busy ? null : onComplete,
                icon: busy ? const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.check, size: 16),
                label: const Text('Mark completed'),
              ),
            if (f.canComplete) const SizedBox(width: 8),
            OutlinedButton(onPressed: busy ? null : onHide, child: const Text('Hide')),
          ]),
      ]),
    );
  }
}
