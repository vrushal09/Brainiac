import 'package:flutter/material.dart';

import '../api.dart';
import '../models.dart';
import '../project_controller.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../voice.dart';
import '../widgets.dart';
import 'code_check_screen.dart';
import 'project_settings_screen.dart';
import 'prs_screen.dart';
import 'task_screen.dart';

/// One project: how far along it is, one list grouped by what needs doing, and a search box. No tabs, no filters.
class ProjectScreen extends StatefulWidget {
  const ProjectScreen({super.key, required this.store, required this.projectId});
  final AppStore store;
  final String projectId;

  @override
  State<ProjectScreen> createState() => _ProjectScreenState();
}

class _ProjectScreenState extends State<ProjectScreen> {
  late final ProjectController _c = ProjectController(widget.store, widget.projectId);
  final _scroll = ScrollController();
  final _search = TextEditingController();
  final _voice = VoiceInput();
  bool _listening = false;
  bool _showDone = false;
  final Map<String, bool> _fold = {'needs': true, 'working': true, 'todo': true}; // which groups are unfolded
  int _tab = 0; // 0 Tasks, 1 Pull requests
  List<TaskRow>? _done;

  @override
  void initState() {
    super.initState();
    _scroll.addListener(() {
      if (_scroll.position.pixels > _scroll.position.maxScrollExtent - 600) _c.loadMore();
    });
  }

  @override
  void dispose() {
    _c.dispose();
    _scroll.dispose();
    _search.dispose();
    _voice.stop();
    super.dispose();
  }

  Future<void> _dictate() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    setState(() => _listening = true);
    final ok = await _voice.start(
      onText: (text, _) {
        _search.text = text;
        _c.setQuery(text);
      },
      onDone: () => mounted ? setState(() => _listening = false) : null,
    );
    if (!ok && mounted) {
      setState(() => _listening = false);
      toast(context, 'Voice needs the microphone and speech recognition allowed for this app.');
    }
  }

  Future<void> _toggleDone() async {
    setState(() => _showDone = !_showDone);
    if (_showDone) {
      try {
        final page = await widget.store.api.tasks(widget.projectId, tab: TaskTab.done, limit: 30);
        if (mounted && page != null) setState(() => _done = page.rows);
      } on ApiError catch (e) {
        if (mounted) toast(context, e.message);
      }
    }
  }

  void _open(TaskRow r) => openTask(context, widget.store, widget.projectId, r.id, r.title);

  Widget _tile(TaskRow r, {bool done = false}) {
    final s = stateOf(r.status, r.pr);
    final t = Tok.of(context);
    Widget? trailing;
    if (s == TaskState.needs) trailing = RowButton('Answer', color: brandOrange, onTap: () => openChat(context, widget.store, widget.projectId, r.id, r.title));
    if (s == TaskState.ready) trailing = RowButton('Approve', color: brandMint, onTap: () => approveWork(context, widget.store, widget.projectId, r.id, r.title));
    if (s == TaskState.stuck) trailing = RowButton('Look', color: t.bgTertiary, onTap: () => _open(r));
    return TaskTile(
      title: r.title,
      state: s,
      done: done,
      progress: s == TaskState.working ? progressOf(r.pr) : null,
      trailing: trailing,
      onTap: () => _open(r),
      extra: [
        if (r.source == 'slack') Row(mainAxisSize: MainAxisSize.min, children: [Icon(Icons.tag, size: 14, color: t.text4), Text('Slack', style: ts(14, c: t.text4))]),
        if (!done && r.dueAt != null && r.dueAt == localDay(DateTime.now())) Text('Due today', style: ts(14, c: t.text4)),
        if (!done && r.dueAt != null && r.dueAt!.compareTo(localDay(DateTime.now())) < 0) Text('Overdue', style: ts(14, w: FontWeight.w600, c: brandOrange)),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final store = widget.store;
    return ListenableBuilder(
      listenable: Listenable.merge([_c, store]),
      builder: (context, _) {
        final brief = store.projectById(widget.projectId);
        final name = brief?.name ?? _c.page?.project.name ?? 'Project';
        final page = _c.page;
        final all = page?.counts['all'] ?? 0;
        final doneN = page?.counts['done'] ?? 0;
        final pct = all == 0 ? 0 : (doneN * 100 / all).round();
        final rows = _c.rows;
        final needs = rows.where((r) => stateOf(r.status, r.pr).needsYou).toList();
        final working = rows.where((r) => stateOf(r.status, r.pr) == TaskState.working).toList();
        final todo = rows.where((r) => stateOf(r.status, r.pr) == TaskState.todo).toList();

        Widget group(String key, String title, List<TaskRow> list) => list.isEmpty
            ? const SizedBox.shrink()
            : Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Sec(title, count: list.length, open: _fold[key], onTap: () => setState(() => _fold[key] = !_fold[key]!)),
                AnimatedSize(duration: const Duration(milliseconds: 200), alignment: Alignment.topCenter, child: _fold[key]! ? Rows(children: [for (final r in list) _tile(r)]) : const SizedBox(width: double.infinity)),
              ]);

        return PageFrame(
          header: AppHeader(back: true, pill: name, pillLeading: ProjectAvatar(api: store.api, projectId: widget.projectId, name: name, hasLogo: brief?.hasLogo ?? false, size: 26), trailing: [SqButton(icon: Icons.settings_outlined, tooltip: 'Project settings', onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ProjectSettingsScreen(store: store, projectId: widget.projectId, projectName: name))))]),
          dock: _ProjectTabs(index: _tab, onTap: (i) => setState(() => _tab = i)),
          body: _tab == 1 ? PrsScreen(store: store, projectId: widget.projectId, projectName: name, embedded: true) : RefreshIndicator(
            color: t.text,
            onRefresh: _c.reload,
            child: ListView(controller: _scroll, padding: const EdgeInsets.only(bottom: 24), physics: const AlwaysScrollableScrollPhysics(), children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 4, 18, 0),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  BigNumber(pct, size: 96, unit: '%'),
                  const SizedBox(height: 8),
                  Text(all == 0 ? 'No tasks yet' : '$doneN of $all tasks done', style: ts(18, c: t.text)),
                  const SizedBox(height: 14),
                  ThinBar(all == 0 ? 0 : doneN / all, height: 10, color: t.text),
                ]),
              ),
              Padding(padding: const EdgeInsets.fromLTRB(18, 18, 18, 0), child: CardRow(icon: Icons.fact_check_outlined, title: 'Find finished work', subtitle: 'See which open tasks are already built', onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => CodeCheckScreen(store: store, projectId: widget.projectId, projectName: name))))),
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 12, 18, 0),
                child: Container(
                  height: 48,
                  padding: const EdgeInsets.only(left: 14, right: 4),
                  decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(15)),
                  child: Row(children: [
                    Icon(Icons.search, size: 20, color: t.text4),
                    const SizedBox(width: 10),
                    Expanded(child: TextField(controller: _search, onChanged: _c.setQuery, style: ts(16, c: t.text), decoration: InputDecoration(hintText: 'Search tasks', hintStyle: ts(16, c: t.text4), border: InputBorder.none, isDense: true))),
                    IconButton(icon: Icon(_listening ? Icons.mic : Icons.mic_none, size: 20, color: _listening ? brandOrange : t.text4), onPressed: _dictate),
                  ]),
                ),
              ),
              if (_c.error != null) Padding(padding: const EdgeInsets.all(18), child: Text(_c.error!, style: ts(14, c: t.errorText))),
              if (_c.loading && rows.isEmpty) const Padding(padding: EdgeInsets.all(40), child: Center(child: CircularProgressIndicator())),
              group('needs', 'Needs you', needs),
              group('working', 'Assistant is working', working),
              group('todo', 'To do', todo),
              if (rows.isEmpty && !_c.loading) EmptyNote(_c.query.isNotEmpty ? 'Nothing matches "${_c.query}"' : 'Nothing open here'),
              if (_c.loadingMore) const Padding(padding: EdgeInsets.all(16), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)))),
              if (doneN > 0) ...[
                Sec('Done', count: doneN, open: _showDone, onTap: _toggleDone),
                if (_showDone) _done == null ? const Padding(padding: EdgeInsets.all(20), child: Center(child: CircularProgressIndicator())) : Rows(children: [for (final r in _done!) _tile(r, done: true)]),
              ],
            ]),
          ),
        );
      },
    );
  }
}

/// The two views of a project, always at the bottom: its tasks, and its pull requests.
class _ProjectTabs extends StatelessWidget {
  const _ProjectTabs({required this.index, required this.onTap});
  final int index;
  final ValueChanged<int> onTap;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    const items = [(Icons.check_circle_outline, 'Tasks'), (Icons.call_merge, 'Pull requests')];
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 6, 16, 2),
      child: Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(18)),
        child: Row(children: [
          for (var i = 0; i < items.length; i++)
            Expanded(
              child: GestureDetector(
                onTap: () => onTap(i),
                behavior: HitTestBehavior.opaque,
                child: Container(
                  height: 44,
                  decoration: BoxDecoration(color: i == index ? t.text : Colors.transparent, borderRadius: BorderRadius.circular(14)),
                  alignment: Alignment.center,
                  child: Row(mainAxisSize: MainAxisSize.min, children: [Icon(items[i].$1, size: 18, color: i == index ? t.bg : t.text4), const SizedBox(width: 8), Text(items[i].$2, style: ts(14, w: FontWeight.w600, c: i == index ? t.bg : t.text4))]),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}
