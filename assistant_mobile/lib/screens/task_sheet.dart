import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../widgets.dart';
import 'chat_screen.dart';
import 'report_screen.dart';
import 'screen_screen.dart';

/// One task, loaded when opened. One big button for the obvious next step; changing status or dates is folded away under "Edit".
class TaskSheet extends StatefulWidget {
  const TaskSheet({super.key, required this.store, required this.projectId, required this.taskId, required this.title});
  final AppStore store;
  final String projectId;
  final String taskId;
  final String title;

  @override
  State<TaskSheet> createState() => _TaskSheetState();
}

class _TaskSheetState extends State<TaskSheet> {
  TaskDetail? _task;
  String? _error;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    widget.store.changed.addListener(_load);
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (widget.store.foreground) _load();
    });
  }

  @override
  void dispose() {
    widget.store.changed.removeListener(_load);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final t = await widget.store.api.task(widget.projectId, widget.taskId);
      if (mounted) {
        setState(() {
          _task = t;
          _error = null;
        });
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  AppStore get _s => widget.store;
  String get _p => widget.projectId;

  Future<void> _pickDay(TaskDetail t, {required bool completed}) async {
    final current = DateTime.tryParse((completed ? t.completedAt : t.dueAt) ?? '') ?? DateTime.now();
    final picked = await showDatePicker(context: context, initialDate: current, firstDate: DateTime(2020), lastDate: DateTime(2100));
    if (picked == null || !mounted) return;
    final day = localDay(picked);
    final failure = completed ? await _s.setCompleted(_p, t.id, day) : await _s.setDue(_p, t.id, day);
    if (mounted) toast(context, failure ?? 'Saved');
  }

  Future<void> _confirmMerge(TaskDetail t) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Merge this pull request?'),
        content: Text(t.title),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Merge'))],
      ),
    );
    if (yes == true && mounted) toast(context, await _s.merge(_p, t.id) ?? 'Merged');
  }

  void _chat(TaskDetail t) {
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ChatScreen(store: _s, projectId: _p, taskId: t.id, title: t.title)));
  }

  @override
  Widget build(BuildContext context) {
    final tk = Tok.of(context);
    final t = _task;
    if (t == null) {
      return SizedBox(height: 200, child: Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)) : const CircularProgressIndicator()));
    }
    final pr = t.pr;
    final label = GoogleFonts.poppins(fontSize: 12, fontWeight: FontWeight.w500, color: tk.text4);
    final stateName = t.state?.name;

    // The one obvious next step.
    Widget primary;
    if (pr == null || pr.failed) {
      primary = FilledButton.icon(icon: const Icon(Icons.play_arrow, size: 18), label: Text(pr == null ? 'Create PR' : 'Try again'), onPressed: () async => toast(context, await _s.startPr(_p, t.id) ?? 'Claude is on it'));
    } else if (pr.needsYou) {
      primary = FilledButton.icon(style: FilledButton.styleFrom(backgroundColor: brandOrange, foregroundColor: Colors.black), icon: const Icon(Icons.chat_bubble_outline, size: 18), label: const Text('Answer Claude'), onPressed: () => _chat(t));
    } else if (pr.active) {
      primary = FilledButton.icon(icon: const Icon(Icons.chat_bubble_outline, size: 18), label: const Text('Watch it work'), onPressed: () => _chat(t));
    } else if (pr.open) {
      primary = FilledButton.icon(icon: const Icon(Icons.call_merge, size: 18), label: const Text('Merge'), onPressed: () => _confirmMerge(t));
    } else {
      primary = OutlinedButton.icon(icon: const Icon(Icons.chat_bubble_outline, size: 16), label: const Text('Open chat'), onPressed: () => _chat(t));
    }

    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 0, 20, 20),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(t.title, style: GoogleFonts.poppins(fontSize: 16, fontWeight: FontWeight.w600)),
          const SizedBox(height: 6),
          Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
            StatusChip(t.status, label: t.status != 'blocked' ? stateName : null),
            Text(t.origin, style: GoogleFonts.poppins(fontSize: 12, color: tk.text4)),
            if (dueText(t.status, t.dueAt, t.completedAt).isNotEmpty) Text(dueText(t.status, t.dueAt, t.completedAt), style: GoogleFonts.poppins(fontSize: 12, color: tk.text4)),
          ]),
          if (t.summary.isNotEmpty) ...[const SizedBox(height: 12), MarkdownText(t.summary, fontSize: 13)],
          if (pr != null) ...[
            const SizedBox(height: 12),
            Text('${pr.label}${(pr.failed || pr.needsYou) && (pr.message ?? '').isNotEmpty ? ': ${pr.message}' : ''}', style: GoogleFonts.poppins(fontSize: 13, color: pr.failed || pr.needsYou ? tk.errorText : tk.text3)),
          ],
          const SizedBox(height: 16),
          SizedBox(width: double.infinity, child: primary),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 8, children: [
            if (pr != null && !pr.needsYou && !pr.active) OutlinedButton.icon(icon: const Icon(Icons.chat_bubble_outline, size: 16), label: const Text('Chat'), onPressed: () => _chat(t)),
            if (pr != null && pr.prUrl != null && !pr.active) FilledButton.tonalIcon(icon: const Icon(Icons.description_outlined, size: 16), label: const Text('Report'), onPressed: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ReportScreen(store: _s, projectId: _p, taskId: t.id)))),
            if (pr?.prUrl != null) OutlinedButton.icon(icon: const Icon(Icons.open_in_new, size: 16), label: const Text('Open PR'), onPressed: () => launchUrl(Uri.parse(pr!.prUrl!), mode: LaunchMode.externalApplication)),
            if (t.url != null) OutlinedButton.icon(icon: const Icon(Icons.link, size: 16), label: const Text('Open task'), onPressed: () => launchUrl(Uri.parse(t.url!), mode: LaunchMode.externalApplication)),
          ]),
          if (pr?.open == true) _PreviewRow(store: _s, projectId: _p, task: t),
          Theme(
            data: Theme.of(context).copyWith(dividerColor: Colors.transparent),
            child: ExpansionTile(
              tilePadding: EdgeInsets.zero,
              childrenPadding: EdgeInsets.zero,
              title: Text('Edit status and dates', style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
              children: [
                Align(alignment: Alignment.centerLeft, child: Text('Status', style: label)),
                const SizedBox(height: 8),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  if (t.states.isNotEmpty)
                    for (final s in t.states) _Choice(text: s.name, selected: t.stateId == s.id && t.status != 'blocked', color: statusColor(s.status, tk), onTap: () => _changeState(t, s))
                  else
                    for (final s in const ['todo', 'in_progress', 'blocked', 'done']) _Choice(text: statusLabels[s]!, selected: t.status == s, color: statusColor(s, tk), onTap: () => _changeStatus(t, s)),
                  if (t.states.isNotEmpty && t.status != 'done') _Choice(text: 'Blocked', selected: t.status == 'blocked', color: brandOrange, onTap: () => _changeStatus(t, 'blocked')),
                ]),
                const SizedBox(height: 12),
                Align(alignment: Alignment.centerLeft, child: Text('Dates', style: label)),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  OutlinedButton.icon(icon: const Icon(Icons.calendar_today_outlined, size: 16), label: Text(t.dueAt == null ? 'Set due date' : 'Due ${t.dueAt}'), onPressed: () => _pickDay(t, completed: false)),
                  if (t.dueAt != null) TextButton(onPressed: () async => toast(context, await _s.setDue(_p, t.id, null) ?? 'Cleared'), child: const Text('Clear')),
                  if (t.status == 'done') OutlinedButton.icon(icon: const Icon(Icons.event_available, size: 16), label: Text(t.completedAt == null ? 'Set completed day' : 'Completed ${t.completedAt}'), onPressed: () => _pickDay(t, completed: true)),
                ]),
                if (t.owner == 'unassigned') Padding(padding: const EdgeInsets.only(top: 8), child: Align(alignment: Alignment.centerLeft, child: OutlinedButton.icon(icon: const Icon(Icons.person_add_alt, size: 16), label: const Text('Assign to me'), onPressed: () async => toast(context, await _s.assignToMe(_p, t.id) ?? 'Assigned to you')))),
                if (t.canUndo) Padding(padding: const EdgeInsets.only(top: 8), child: Align(alignment: Alignment.centerLeft, child: OutlinedButton.icon(icon: const Icon(Icons.undo, size: 16), label: const Text('Undo last change'), onPressed: () async => toast(context, await _s.undo(_p, t.id) ?? 'Change undone')))),
              ],
            ),
          ),
        ]),
      ),
    );
  }

  Future<void> _changeState(TaskDetail t, PlaneState s) async {
    final failure = await _s.setTaskState(_p, t.id, s);
    if (mounted) toast(context, failure ?? 'Set to ${s.name}', action: failure == null ? SnackBarAction(label: 'Undo', onPressed: () => _s.undo(_p, t.id)) : null);
  }

  Future<void> _changeStatus(TaskDetail t, String s) async {
    final failure = await _s.setTaskStatus(_p, t.id, s);
    if (mounted) toast(context, failure ?? 'Set to ${statusLabels[s]}', action: failure == null ? SnackBarAction(label: 'Undo', onPressed: () => _s.undo(_p, t.id)) : null);
  }
}

class _Choice extends StatelessWidget {
  const _Choice({required this.text, required this.selected, required this.color, required this.onTap});
  final String text;
  final bool selected;
  final Color color;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final tk = Tok.of(context);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
        decoration: BoxDecoration(color: selected ? color : Colors.transparent, borderRadius: BorderRadius.circular(6), border: Border.all(color: selected ? Colors.transparent : tk.border)),
        child: Text(text, style: GoogleFonts.poppins(fontSize: 13, fontWeight: FontWeight.w500, color: selected && color != tk.bgSecondary ? Colors.black : tk.text2)),
      ),
    );
  }
}

/// Runs the pull request on the computer and opens it on the phone, to try in the phone browser at its own width.
class _PreviewRow extends StatelessWidget {
  const _PreviewRow({required this.store, required this.projectId, required this.task});
  final AppStore store;
  final String projectId;
  final TaskDetail task;

  @override
  Widget build(BuildContext context) {
    final tk = Tok.of(context);
    final p = task.pr?.preview;
    final building = p?.status == 'building';
    final ready = p?.status == 'ready';
    const spinner = SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2));
    return Padding(
      padding: const EdgeInsets.only(top: 12),
      child: Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(borderRadius: BorderRadius.circular(10), border: Border.all(color: tk.border)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('Try it on your phone', style: GoogleFonts.poppins(fontSize: 12, fontWeight: FontWeight.w500, color: tk.text4)),
          const SizedBox(height: 6),
          if (p == null || p.status == 'stopped' || p.status == 'failed') ...[
            if (p?.status == 'failed') Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(p?.message ?? 'The preview failed.', style: GoogleFonts.poppins(fontSize: 13, color: tk.errorText))),
            OutlinedButton.icon(icon: const Icon(Icons.play_circle_outline, size: 16), label: const Text('Start preview'), onPressed: () async => toast(context, await store.previewStart(projectId, task.id) ?? 'Building the preview on your computer')),
          ] else if (building)
            Row(children: [spinner, const SizedBox(width: 10), Expanded(child: Text(p.message ?? 'Building', style: GoogleFonts.poppins(fontSize: 13, color: tk.text3)))])
          else if (ready) ...[

            Wrap(spacing: 8, children: [
              FilledButton.icon(
                icon: const Icon(Icons.desktop_windows_outlined, size: 16),
                label: const Text('See build on PC screen'),
                onPressed: () async {
                  try {
                    await store.api.showPreviewOnPc(projectId, task.id);
                  } on ApiError catch (e) {
                    toast(context, e.message);
                    return;
                  }
                  if (context.mounted) Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScreenScreen(store: store, startWithControl: true)));
                },
              ),
              OutlinedButton(onPressed: () async => toast(context, await store.previewStop(projectId, task.id) ?? 'Preview stopped'), child: const Text('Stop')),
            ]),
          ],
        ]),
      ),
    );
  }
}
