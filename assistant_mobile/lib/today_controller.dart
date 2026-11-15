import 'dart:async';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'models.dart';
import 'store.dart';
import 'ui.dart';

/// One task with the project it belongs to, as Today lists it.
class TodayItem {
  TodayItem(this.row, this.projectId, this.projectName);
  final TaskRow row;
  final String projectId;
  final String projectName;

  TaskState get state => stateOf(row.status, row.pr);
  double get progress => state == TaskState.working ? progressOf(row.pr) : 0;
}

/// What the Today screen shows, gathered from every project: what needs you, what is planned for today, and what is still
/// open from earlier. It asks each project for two small lists and keeps the answers, so an unchanged project costs nothing.
class TodayController extends ChangeNotifier {
  TodayController(this.store) {
    store.changed.addListener(_refresh);
    store.addListener(_onStore);
    _timer = Timer.periodic(const Duration(seconds: 8), (_) {
      if (store.foreground && !store.disconnected) load();
    });
    load();
  }

  final AppStore store;
  Timer? _timer;
  bool _busy = false;
  final Map<String, List<TaskRow>> _todayRows = {};
  final Map<String, List<TaskRow>> _openRows = {};
  final Map<String, String> _vToday = {};
  final Map<String, String> _vOpen = {};

  bool loaded = false;
  String? error;
  List<TodayItem> needs = const [];
  List<TodayItem> today = const [];
  List<TodayItem> earlier = const [];
  int doneToday = 0;

  void _refresh() => load();
  void _onStore() {
    if (!loaded && store.projects != null) load();
  }

  @override
  void dispose() {
    store.changed.removeListener(_refresh);
    store.removeListener(_onStore);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> load() async {
    final projects = store.projects;
    if (projects == null || _busy) return;
    _busy = true;
    try {
      await Future.wait(projects.map(_one));
      _build(projects);
      error = null;
      loaded = true;
    } on ApiError catch (e) {
      error = e.message;
    } finally {
      _busy = false;
    }
    notifyListeners();
  }

  Future<void> _one(ProjectBrief p) async {
    final a = await store.api.tasks(p.id, tab: TaskTab.all, date: DateFilter.today, limit: 100, version: _vToday[p.id]);
    if (a != null) {
      _vToday[p.id] = a.version;
      _todayRows[p.id] = a.rows;
    }
    final b = await store.api.tasks(p.id, tab: TaskTab.mine, limit: 100, version: _vOpen[p.id]);
    if (b != null) {
      _vOpen[p.id] = b.version;
      _openRows[p.id] = b.rows;
    }
  }

  void _build(List<ProjectBrief> projects) {
    final day = localDay(DateTime.now());
    final needsList = <TodayItem>[];
    final todayList = <TodayItem>[];
    final earlierList = <TodayItem>[];
    var done = 0;
    for (final p in projects) {
      final todayRows = _todayRows[p.id] ?? const <TaskRow>[];
      final todayIds = {for (final r in todayRows) r.id};
      for (final r in todayRows) {
        final item = TodayItem(r, p.id, p.name);
        if (item.state == TaskState.done) {
          done++;
        } else if (item.state.needsYou) {
          needsList.add(item);
        } else {
          todayList.add(item);
        }
      }
      for (final r in _openRows[p.id] ?? const <TaskRow>[]) {
        final item = TodayItem(r, p.id, p.name);
        if (item.state.needsYou) {
          if (!todayIds.contains(r.id)) needsList.add(item);
        } else if (!todayIds.contains(r.id) && (item.state == TaskState.working || (r.dueAt != null && r.dueAt!.compareTo(day) < 0))) {
          earlierList.add(item);
        }
      }
    }
    int rank(TodayItem i) => switch (i.state) { TaskState.needs => 0, TaskState.stuck => 1, _ => 2 };
    needsList.sort((a, b) => rank(a).compareTo(rank(b)));
    todayList.sort((a, b) => (a.state == TaskState.working ? 0 : 1).compareTo(b.state == TaskState.working ? 0 : 1));
    needs = needsList;
    today = todayList;
    earlier = earlierList;
    doneToday = done;
  }
}
