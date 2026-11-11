import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../menu.dart';
import '../models.dart';
import '../project_controller.dart';
import '../store.dart';
import '../theme.dart';
import '../voice.dart';
import '../widgets.dart';
import 'chat_screen.dart';
import 'code_check_screen.dart';
import 'projects_screen.dart';
import 'prs_screen.dart';
import 'settings_screen.dart';
import 'task_sheet.dart';

/// One project: what needs you, then the tasks in four plain tabs. Everything else hides behind one Filters button.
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
  bool _searching = false;
  bool _listening = false;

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

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final store = widget.store;
    return ListenableBuilder(
      listenable: Listenable.merge([_c, store]),
      builder: (context, _) {
        final brief = store.projectById(widget.projectId);
        final name = brief?.name ?? _c.page?.project.name ?? 'Project';
        return Scaffold(
          appBar: AppBar(
            titleSpacing: 0,
            title: _searching
                ? TextField(
                    controller: _search,
                    autofocus: true,
                    onChanged: _c.setQuery,
                    style: GoogleFonts.poppins(fontSize: 15),
                    decoration: InputDecoration(hintText: 'Search tasks', border: InputBorder.none, suffixIcon: IconButton(icon: Icon(_listening ? Icons.mic : Icons.mic_none, color: _listening ? brandOrange : null), onPressed: _dictate)),
                  )
                : Row(children: [
                    ProjectAvatar(api: store.api, projectId: widget.projectId, name: name, hasLogo: brief?.hasLogo ?? false, size: 28),
                    const SizedBox(width: 10),
                    Expanded(child: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600))),
                  ]),
            bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border)),
            actions: [
              IconButton(
                icon: Icon(_searching ? Icons.close : Icons.search),
                tooltip: 'Search',
                onPressed: () {
                  setState(() => _searching = !_searching);
                  if (!_searching) {
                    _search.clear();
                    _c.setQuery('');
                  }
                },
              ),
              AppMenu(
                tooltip: 'Project menu',
                items: [
                  MenuAction('Pull requests', Icons.call_merge, () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => PrsScreen(store: store, projectId: widget.projectId, projectName: name))), subtitle: 'Every PR in the repo, with merge'),
                  MenuAction('Check against code', Icons.fact_check_outlined, () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => CodeCheckScreen(store: store, projectId: widget.projectId, projectName: name))), subtitle: 'Find tasks already built but still open'),
                  MenuAction('Build, tests and Slack', Icons.tune, () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SettingsScreen(store: store, projectId: widget.projectId, projectName: name))), subtitle: 'How it builds, what must pass'),
                  const MenuAction.divider(),
                  MenuAction('Refresh from Plane and Slack', Icons.sync, () async => toast(context, await store.refreshSources(widget.projectId) ?? 'Fetching from Plane and Slack. This takes a minute.')),
                  MenuAction((brief?.autoPr ?? false) ? 'Turn Auto PR off' : 'Turn Auto PR on', Icons.auto_mode, () async => toast(context, await store.setAutoPr(widget.projectId, !(brief?.autoPr ?? false)) ?? ((brief?.autoPr ?? false) ? 'Auto PR is off' : 'Auto PR is on')), subtitle: 'Start PRs by itself for new tasks'),
                  MenuAction('Edit project', Icons.edit_outlined, () async {
                    if (brief != null) await showProjectForm(context, store, existing: brief);
                  }),
                ],
              ),
            ],
          ),
          body: Column(children: [
            const SizedBox(height: 10),
            Align(
              alignment: Alignment.centerLeft,
              child: Pills<String>(values: const ['Tasks', 'Pull requests'], selected: 'Tasks', label: (x) => x, onTap: (x) {
                if (x == 'Pull requests') Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => PrsScreen(store: store, projectId: widget.projectId, projectName: name)));
              }),
            ),
            const SizedBox(height: 8),
            Row(children: [
              Expanded(
                child: Pills<TaskTab>(values: TaskTab.values, selected: _c.tab, label: (x) => x.label, count: _c.count, onTap: _c.setTab),
              ),
              Padding(
                padding: const EdgeInsets.only(right: 8),
                child: Stack(children: [
                  IconButton(icon: const Icon(Icons.tune), tooltip: 'Filters', onPressed: () => _showFilters(context)),
                  if (_c.activeFilters > 0)
                    Positioned(right: 6, top: 6, child: Container(padding: const EdgeInsets.all(4), decoration: const BoxDecoration(color: brandViolet, shape: BoxShape.circle), child: Text('${_c.activeFilters}', style: GoogleFonts.poppins(fontSize: 10, color: Colors.white, fontWeight: FontWeight.w600)))),
                ]),
              ),
            ]),
            Expanded(child: _list(context)),
          ]),
        );
      },
    );
  }

  Widget _list(BuildContext context) {
    final t = Tok.of(context);
    final needsYou = _c.page?.needsYou ?? 0;
    if (_c.loading && _c.rows.isEmpty) return const Center(child: CircularProgressIndicator());
    final children = <Widget>[
      if (_c.error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_c.error!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
      if (needsYou > 0 && _c.tab != TaskTab.working)
        InkWell(
          onTap: () => _c.setTab(TaskTab.working),
          child: Container(
            margin: const EdgeInsets.fromLTRB(16, 4, 16, 8),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: brandOrange, borderRadius: BorderRadius.circular(12)),
            child: Row(children: [
              const Icon(Icons.priority_high, color: Colors.black, size: 20),
              const SizedBox(width: 8),
              Expanded(child: Text('Claude needs you on $needsYou ${needsYou == 1 ? 'task' : 'tasks'}', style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w600, color: Colors.black))),
              const Icon(Icons.chevron_right, color: Colors.black),
            ]),
          ),
        ),
      if (_c.rows.isEmpty && !_c.loading)
        Padding(
          padding: const EdgeInsets.all(40),
          child: Column(children: [
            Text(_emptyText(), textAlign: TextAlign.center, style: GoogleFonts.poppins(fontSize: 14, color: t.text4)),
            if (_c.activeFilters > 0 || _c.query.isNotEmpty) TextButton(onPressed: () {
              _search.clear();
              _c.setQuery('');
              _c.clearFilters();
            }, child: const Text('Clear filters')),
          ]),
        ),
      for (final row in _c.rows) ...[_TaskTile(row: row, store: widget.store, projectId: widget.projectId), Divider(color: t.border)],
      if (_c.loadingMore) const Padding(padding: EdgeInsets.all(16), child: Center(child: SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)))),
      if (_c.next == null && _c.rows.length >= ProjectController.pageSize) Padding(padding: const EdgeInsets.all(20), child: Center(child: Text('${_c.page?.total ?? _c.rows.length} tasks', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)))),
    ];
    return RefreshIndicator(color: t.text, onRefresh: _c.reload, child: ListView(controller: _scroll, physics: const AlwaysScrollableScrollPhysics(), children: children));
  }

  String _emptyText() {
    if (_c.query.isNotEmpty) return 'Nothing matches "${_c.query}".';
    switch (_c.tab) {
      case TaskTab.mine:
        return 'Nothing waiting for you.';
      case TaskTab.working:
        return 'Claude is not working on anything here.';
      case TaskTab.soon:
        return 'Nothing due in the next 7 days.';
      case TaskTab.done:
        return 'Nothing completed yet.';
      case TaskTab.assistant:
        return 'The Assistant has not raised a pull request for any task yet.';
    }
  }

  void _showFilters(BuildContext context) {
    showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => _FiltersSheet(controller: _c));
  }
}

/// All the narrowing in one place, in plain words. Each section only appears when it has a choice to make.
class _FiltersSheet extends StatelessWidget {
  const _FiltersSheet({required this.controller});
  final ProjectController controller;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final page = controller.page;
        final sources = page?.sources ?? const <String>[];
        final subs = page?.subs ?? const <String>[];
        Widget section(String title, List<Widget> chips) => Padding(
              padding: const EdgeInsets.only(bottom: 16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: GoogleFonts.poppins(fontSize: 12, fontWeight: FontWeight.w500, color: t.text4)),
                const SizedBox(height: 8),
                Wrap(spacing: 6, runSpacing: 6, children: chips),
              ]),
            );
        Widget chip(String text, bool on, VoidCallback tap) => GestureDetector(
              onTap: tap,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 7),
                decoration: BoxDecoration(color: on ? t.text : Colors.transparent, borderRadius: BorderRadius.circular(8), border: Border.all(color: on ? t.text : t.border)),
                child: Text(text, style: GoogleFonts.poppins(fontSize: 13, fontWeight: FontWeight.w500, color: on ? t.bg : t.text2)),
              ),
            );
        return SafeArea(
          child: SingleChildScrollView(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 12),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Text('Filters', style: GoogleFonts.poppins(fontSize: 18, fontWeight: FontWeight.w600))),
                if (controller.activeFilters > 0) TextButton(onPressed: controller.clearFilters, child: const Text('Clear all')),
              ]),
              const SizedBox(height: 8),
              section('When', [for (final d in DateFilter.values) chip(d.label, controller.date == d, () => controller.setFilters(date: d))]),
              if (sources.length > 1) section('Where from', [chip('All', controller.source == 'all', () => controller.setFilters(source: 'all')), for (final s in sources) chip(sourceLabels[s] ?? s, controller.source == s, () => controller.setFilters(source: s))]),
              if (subs.length > 1) section('Plane project', [chip('All', controller.sub == 'all', () => controller.setFilters(sub: 'all')), for (final s in subs) chip(s, controller.sub == s, () => controller.setFilters(sub: s))]),
              if ((page?.unassigned ?? 0) > 0 || controller.unassigned)
                SwitchListTile(contentPadding: EdgeInsets.zero, title: Text('Include unassigned (${page?.unassigned ?? 0})', style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)), value: controller.unassigned, onChanged: (v) => controller.setFilters(unassigned: v)),
              SizedBox(width: double.infinity, child: FilledButton(onPressed: () => Navigator.pop(context), child: Text('Show ${page?.total ?? 0} tasks'))),
            ]),
          ),
        );
      },
    );
  }
}

class _TaskTile extends StatelessWidget {
  const _TaskTile({required this.row, required this.store, required this.projectId});
  final TaskRow row;
  final AppStore store;
  final String projectId;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final due = dueText(row.status, row.dueAt, row.completedAt);
    final overdue = due.startsWith('Overdue');
    final pr = row.pr;
    final hot = pr != null && (pr.needsYou || pr.failed);
    return InkWell(
      onTap: () => showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => TaskSheet(store: store, projectId: projectId, taskId: row.id, title: row.title)),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(row.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500, color: row.status == 'done' ? t.text4 : t.text)),
              const SizedBox(height: 4),
              Wrap(spacing: 12, runSpacing: 2, children: [
                Text(row.origin, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
                if (due.isNotEmpty) Text(due, style: GoogleFonts.poppins(fontSize: 12, color: overdue ? t.errorText : t.text4)),
                if (row.owner == 'unassigned') Text('Unassigned', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
              ]),
              if (pr != null) ...[
                const SizedBox(height: 6),
                Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(pr.active ? Icons.sync : pr.open ? Icons.call_merge : pr.failed ? Icons.error_outline : Icons.check, size: 14, color: hot ? t.errorText : t.text3),
                  const SizedBox(width: 4),
                  Text(pr.label, style: GoogleFonts.poppins(fontSize: 12, fontWeight: FontWeight.w500, color: hot ? t.errorText : t.text3)),
                ]),
              ],
            ]),
          ),
          const SizedBox(width: 12),
          StatusChip(row.status, label: row.status != 'blocked' ? row.stateName : null),
        ]),
      ),
    );
  }
}

void openChat(BuildContext context, AppStore store, String projectId, String taskId, String title) =>
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ChatScreen(store: store, projectId: projectId, taskId: taskId, title: title)));
