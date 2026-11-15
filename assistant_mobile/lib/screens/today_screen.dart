import 'package:flutter/material.dart';

import '../store.dart';
import '../theme.dart';
import '../today_controller.dart';
import '../ui.dart';
import 'assistant_sheet.dart';
import 'task_screen.dart';

/// The first screen. It answers three questions: does anything need me, is work moving, and what is still open.
class TodayScreen extends StatefulWidget {
  const TodayScreen({super.key, required this.store, required this.onSettings});
  final AppStore store;
  final VoidCallback onSettings;

  @override
  State<TodayScreen> createState() => _TodayScreenState();
}

class _TodayScreenState extends State<TodayScreen> {
  late final TodayController _c = TodayController(widget.store);
  final Map<String, bool> _open = {'needs': true, 'today': true, 'earlier': false}; // which sections are unfolded

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  static const _months = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  static const _days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  void _openTask(TodayItem i) => openTask(context, widget.store, i.projectId, i.row.id, i.row.title);

  Widget _action(TodayItem i) {
    switch (i.state) {
      case TaskState.needs:
        return RowButton('Answer', color: brandOrange, onTap: () => openChat(context, widget.store, i.projectId, i.row.id, i.row.title));
      case TaskState.ready:
        return RowButton('Approve', color: brandMint, onTap: () => approveWork(context, widget.store, i.projectId, i.row.id, i.row.title));
      default:
        return RowButton('Look', color: Tok.of(context).bgTertiary, onTap: () => _openTask(i));
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final now = DateTime.now();
    return PageFrame(
      header: AppHeader(
        leading: Row(mainAxisSize: MainAxisSize.min, children: [const BrandMark(size: 32), const SizedBox(width: 10), Text('Assistant', style: ts(19, w: FontWeight.w700, c: t.text, ls: -0.04)), Container(margin: const EdgeInsets.only(left: 2, top: 9), width: 6, height: 6, decoration: const BoxDecoration(color: brandOrange, shape: BoxShape.circle))]),
        trailing: [SqButton(icon: Icons.settings_outlined, tooltip: 'Settings', onTap: widget.onSettings)],
      ),
      body: ListenableBuilder(
        listenable: Listenable.merge([_c, widget.store]),
        builder: (context, _) {
          final store = widget.store;
          if (store.projects == null || !_c.loaded) {
            return Center(child: store.error != null || _c.error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(store.error ?? _c.error!, textAlign: TextAlign.center, style: ts(15, c: t.text4))) : const CircularProgressIndicator());
          }
          if (store.projects!.isEmpty) return const EmptyNote('No projects yet. Add one in Projects.', icon: Icons.folder_outlined);
          final need = _c.needs.length;
          final working = _c.today.where((i) => i.state == TaskState.working).length + _c.earlier.where((i) => i.state == TaskState.working).length;
          final todo = _c.today.where((i) => i.state == TaskState.todo).length;
          final parts = [(_c.doneToday, t.text, 'Done'), (working, brandYellow, 'Working'), (need, brandOrange, 'Waiting for you'), (todo, t.bgTertiary, 'To do')];
          final total = parts.fold<int>(0, (a, b) => a + b.$1);
          return RefreshIndicator(
            color: t.text,
            onRefresh: () async {
              await store.refreshProjects();
              await _c.load();
            },
            child: ListView(padding: const EdgeInsets.only(bottom: 24), physics: const AlwaysScrollableScrollPhysics(), children: [
              Padding(padding: const EdgeInsets.fromLTRB(18, 2, 18, 0), child: Text('${_days[now.weekday - 1]}, ${now.day} ${_months[now.month - 1]}', style: ts(15, c: t.text4, ls: 0))),
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 8, 18, 0),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  BigNumber(need, size: 150),
                  const SizedBox(height: 10),
                  Text(need == 1 ? 'thing needs you' : 'things need you', style: ts(19, w: FontWeight.w500, c: t.text)),
                ]),
              ),
              if (total > 0)
                Padding(
                  padding: const EdgeInsets.fromLTRB(18, 22, 18, 0),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(8),
                      child: SizedBox(height: 16, child: Row(children: [for (final p in parts) if (p.$1 > 0) Expanded(flex: p.$1, child: Container(margin: const EdgeInsets.only(right: 3), decoration: BoxDecoration(color: p.$2, borderRadius: BorderRadius.circular(8))))])),
                    ),
                    const SizedBox(height: 10),
                    Wrap(spacing: 14, runSpacing: 4, children: [
                      for (final p in parts) Row(mainAxisSize: MainAxisSize.min, children: [Container(width: 9, height: 9, decoration: BoxDecoration(color: p.$2, shape: BoxShape.circle)), const SizedBox(width: 6), Text('${p.$1} ${p.$3.toLowerCase()}', style: ts(13, c: t.text4, ls: 0))]),
                    ]),
                  ]),
                ),
              Padding(padding: const EdgeInsets.fromLTRB(18, 22, 18, 0), child: AskBar(store: store, hint: 'Ask about your work')),
              if (need > 0) ...[
                Sec('Needs you', count: need, open: _open['needs'], onTap: () => setState(() => _open['needs'] = !_open['needs']!)),
                _fold(
                  _open['needs']!,
                  Rows(children: [
                    for (final i in _c.needs)
                      TaskTile(title: i.row.title, state: i.state, project: i.projectName, onTap: () => _openTask(i), trailing: _action(i), stateLabel: i.state == TaskState.stuck && i.row.pr?.waitingFor == 'tests' ? 'A check failed' : null),
                  ]),
                ),
              ],
              Sec('Today', count: _c.today.length, open: _open['today'], onTap: () => setState(() => _open['today'] = !_open['today']!)),
              _fold(
                _open['today']!,
                _c.today.isEmpty
                    ? const EmptyNote('Nothing else planned today')
                    : Rows(children: [
                        for (final i in _c.today)
                          TaskTile(title: i.row.title, state: i.state, project: i.projectName, progress: i.progress, onTap: () => _openTask(i), extra: [if (i.row.source == 'slack') Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.tag, size: 14, color: t.text4), Text('Slack', style: ts(14, c: t.text4))])]),
                      ]),
              ),
              if (_c.earlier.isNotEmpty) ...[
                Sec('Still open from earlier', count: _c.earlier.length, open: _open['earlier'], onTap: () => setState(() => _open['earlier'] = !_open['earlier']!)),
                _fold(
                  _open['earlier']!,
                  Rows(children: [
                    for (final i in _c.earlier)
                      TaskTile(title: i.row.title, state: i.state, project: i.projectName, progress: i.progress, onTap: () => _openTask(i), extra: [if (i.row.dueAt != null) Text(_since(i.row.dueAt!), style: ts(14, c: t.text4))]),
                  ]),
                ),
              ],
            ]),
          );
        },
      ),
    );
  }

  // A section's rows, shown or folded away.
  Widget _fold(bool open, Widget child) => AnimatedSize(duration: const Duration(milliseconds: 200), alignment: Alignment.topCenter, child: open ? child : const SizedBox(width: double.infinity));

  String _since(String day) {
    final d = DateTime.tryParse(day);
    if (d == null) return day;
    final days = DateTime.now().difference(DateTime(d.year, d.month, d.day)).inDays;
    return days <= 1 ? 'Yesterday' : '$days days ago';
  }
}
