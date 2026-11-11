import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/widgets.dart';

import 'api.dart';
import 'background.dart';
import 'models.dart';

/// What every screen shares: the list of projects with their counts, what Claude is working on, the connection state,
/// and the way to run an action. A project's own task list lives in [ProjectController], one per open project.
/// Nothing here holds tasks: that is what keeps the app light with many projects and very large task lists.
class AppStore extends ChangeNotifier with WidgetsBindingObserver {
  AppStore(this.api);

  final Api api;

  /// Goes up after every action, so open task lists reload by themselves.
  final ValueNotifier<int> changed = ValueNotifier(0);

  List<ProjectBrief>? projects;
  String? error;
  List<WorkItem> working = const [];
  ClaudeState? claude;
  String? webVersion; // the computer's build number, as the computer reports it
  bool disconnected = false;
  bool foreground = true;
  Timer? _timer;
  int _tick = 0;

  int get needsYouTotal => working.where((w) => w.pr.needsYou).length;

  Future<void> start() async {
    WidgetsBinding.instance.addObserver(this);
    disconnected = await isDisconnected();
    notifyListeners();
    if (!disconnected) _begin();
  }

  void _begin() {
    _poll();
    _timer?.cancel();
    // Only while the app is open. In the background the notification service (a long wait for events) takes over.
    _timer = Timer.periodic(const Duration(seconds: 5), (_) {
      if (foreground) _poll();
    });
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    foreground = state == AppLifecycleState.resumed;
    if (foreground && !disconnected) {
      _poll();
      changed.value++;
    }
  }

  Future<void> _poll() async {
    _tick++;
    await Future.wait([refreshProjects(quiet: true), refreshWorking(), if (_tick % 6 == 1) refreshClaude()]);
  }

  /// Disconnect stops looking for the computer and stops notifications; Connect starts again. Nothing else ever stops it.
  Future<void> setConnected(bool connected) async {
    disconnected = !connected;
    await setDisconnected(disconnected);
    if (connected) {
      _begin();
    } else {
      _timer?.cancel();
      projects = null;
      working = const [];
      error = null;
    }
    notifyListeners();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    changed.dispose();
    super.dispose();
  }

  Future<void> refreshProjects({bool quiet = false}) async {
    try {
      projects = await api.projects();
      error = null;
    } on ApiError catch (e) {
      error = e.message;
    }
    notifyListeners();
  }

  Future<void> refreshWorking() async {
    try {
      working = await api.working();
      notifyListeners();
    } on ApiError {
      // the Projects call reports the connection problem
    }
  }

  Future<void> refreshClaude() async {
    try {
      final s = await api.status();
      claude = s.claude;
      webVersion = s.webVersion;
      notifyListeners();
    } on ApiError {
      // same
    }
  }

  /// Runs an action on the computer, then reloads what is on screen. Returns the error text, or null when it worked.
  Future<String?> run(Future<void> Function() action) async {
    String? failure;
    try {
      await action();
    } on ApiError catch (e) {
      failure = e.message;
    }
    changed.value++;
    unawaited(refreshProjects(quiet: true));
    unawaited(refreshWorking());
    return failure;
  }

  ProjectBrief? projectById(String id) {
    for (final p in projects ?? const <ProjectBrief>[]) {
      if (p.id == id) return p;
    }
    return null;
  }

  Future<String?> setTaskStatus(String projectId, String taskId, String value) => run(() => api.setStatus(projectId, taskId, value));
  Future<String?> setTaskState(String projectId, String taskId, PlaneState s) => run(() => api.setState(projectId, taskId, s.id));
  Future<String?> setDue(String projectId, String taskId, String? day) => run(() => api.setDue(projectId, taskId, day));
  Future<String?> setCompleted(String projectId, String taskId, String? day) => run(() => api.setCompleted(projectId, taskId, day));
  Future<String?> assignToMe(String projectId, String taskId) => run(() => api.assignToMe(projectId, taskId));
  Future<String?> undo(String projectId, String taskId) => run(() => api.undo(projectId, taskId));
  Future<String?> startPr(String projectId, String taskId) => run(() => api.startPr(projectId, taskId));
  Future<String?> previewStart(String projectId, String taskId) => run(() => api.previewStart(projectId, taskId));
  Future<String?> previewStop(String projectId, String taskId) => run(() => api.previewStop(projectId, taskId));
  Future<String?> merge(String projectId, String taskId) => run(() => api.merge(projectId, taskId));
  Future<String?> setAutoPr(String projectId, bool enabled) => run(() => api.setAutoPr(projectId, enabled));
  Future<String?> reconnectClaude({bool login = false}) => run(() => api.reconnectClaude(login: login));
  Future<String?> deleteProject(String id) => run(() => api.deleteProject(id));

  /// Asks the computer to fetch Plane and Slack again (it takes a minute or two; the list updates by itself).
  Future<String?> refreshSources(String projectId) => run(() async {
        await api.refreshSource(projectId, 'plane');
        await api.refreshSource(projectId, 'slack');
      });
}
