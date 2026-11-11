import 'dart:async';

import 'package:flutter/foundation.dart';

import 'api.dart';
import 'models.dart';
import 'store.dart';

/// One open project's task list: the filters, the pages loaded so far, and the reload loop. It keeps rows as the computer
/// sent them (already filtered, ordered and paged there) and never more than a few pages at a time.
class ProjectController extends ChangeNotifier {
  ProjectController(this.store, this.projectId) {
    store.changed.addListener(_onChanged);
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (store.foreground && !store.disconnected) reload(quiet: true);
    });
    reload();
  }

  static const pageSize = 30;
  static const _refreshCap = 100; // a quiet reload asks for at most this many rows in one go

  final AppStore store;
  final String projectId;

  TaskTab tab = TaskTab.mine;
  String source = 'all';
  String sub = 'all';
  DateFilter date = DateFilter.any;
  bool unassigned = false;
  String query = '';

  List<TaskRow> rows = const [];
  TaskPage? page; // the latest answer: counts, choices for the filter sheet, project info
  int? next;
  bool loading = true;
  bool loadingMore = false;
  String? error;
  String _version = '';
  Timer? _timer;
  Timer? _debounce;
  int _generation = 0; // a slow answer to an old filter is ignored

  int get activeFilters => (source != 'all' ? 1 : 0) + (sub != 'all' ? 1 : 0) + (date != DateFilter.any ? 1 : 0) + (unassigned ? 1 : 0);
  int count(TaskTab t) => page?.counts[t.wire] ?? 0;

  void _onChanged() => reload(quiet: true);

  @override
  void dispose() {
    store.changed.removeListener(_onChanged);
    _timer?.cancel();
    _debounce?.cancel();
    super.dispose();
  }

  void _filtersChanged() {
    _version = '';
    rows = const [];
    next = null;
    loading = true;
    notifyListeners();
    reload();
  }

  void setTab(TaskTab value) {
    if (value == tab) return;
    tab = value;
    _filtersChanged();
  }

  void setFilters({String? source, String? sub, DateFilter? date, bool? unassigned}) {
    this.source = source ?? this.source;
    this.sub = sub ?? this.sub;
    this.date = date ?? this.date;
    this.unassigned = unassigned ?? this.unassigned;
    _filtersChanged();
  }

  void clearFilters() {
    source = 'all';
    sub = 'all';
    date = DateFilter.any;
    unassigned = false;
    _filtersChanged();
  }

  void setQuery(String value) {
    query = value;
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 350), _filtersChanged);
  }

  /// Reloads what is on screen (all loaded pages, up to a cap). When nothing changed on the computer, no rows are sent.
  Future<void> reload({bool quiet = false}) async {
    final generation = ++_generation;
    final want = rows.isEmpty ? pageSize : rows.length.clamp(pageSize, _refreshCap);
    try {
      final got = await store.api.tasks(projectId, tab: tab, source: source, sub: sub, date: date, q: query, unassigned: unassigned, limit: want, version: quiet ? _version : null);
      if (generation != _generation) return;
      error = null;
      loading = false;
      if (got != null) {
        _version = got.version;
        page = got;
        // More rows were loaded than one reload covers: keep the tail the phone already has.
        rows = rows.length > _refreshCap ? [...got.rows, ...rows.skip(_refreshCap)] : got.rows;
        next = rows.length > _refreshCap ? next : got.next;
      }
    } on ApiError catch (e) {
      if (generation != _generation) return;
      error = e.message;
      loading = false;
    }
    notifyListeners();
  }

  Future<void> loadMore() async {
    final cursor = next;
    if (cursor == null || loadingMore || loading) return;
    loadingMore = true;
    notifyListeners();
    final generation = _generation;
    try {
      final got = await store.api.tasks(projectId, tab: tab, source: source, sub: sub, date: date, q: query, unassigned: unassigned, cursor: cursor, limit: pageSize);
      if (generation == _generation && got != null) {
        final seen = {for (final r in rows) r.id};
        rows = [...rows, ...got.rows.where((r) => !seen.contains(r.id))];
        next = got.next;
        _version = ''; // the combined list no longer matches a single server version
      }
    } on ApiError catch (e) {
      error = e.message;
    }
    loadingMore = false;
    notifyListeners();
  }
}
