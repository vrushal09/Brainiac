import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

import 'assistant_view.dart';
import 'config.dart';
import 'models.dart';
import 'update.dart';

class ApiError implements Exception {
  ApiError(this.message);
  final String message;
  @override
  String toString() => message;
}

const _ntfy = 'https://ntfy.sh';
const _baseKey = 'base_url';

/// Same formula as the server (assistant_web/shared/phone_link.ts): first 32 hex characters of sha256("assistant-topic:" + token).
String phoneTopic(String token) => 'assistant-${sha256.convert(utf8.encode('assistant-topic:$token')).toString().substring(0, 32)}';

/// Talks to the Assistant on the computer through the phone API. Only the token is baked into the build. The computer's
/// address changes whenever it restarts, so it is looked up by itself: the computer posts its newest address to a private
/// topic and the phone reads it, remembers it, and looks again whenever the saved one stops answering.
class Api {
  Api({String? token, http.Client? client})
      : _token = token ?? kToken,
        _client = client ?? http.Client();

  final String _token;
  final http.Client _client;
  static String? _cached; // per isolate: the app and its background service each keep their own

  Map<String, String> get _headers => {'authorization': 'Bearer $_token', 'content-type': 'application/json'};

  Future<String?> _discover() async {
    try {
      final r = await _client.get(Uri.parse('$_ntfy/${phoneTopic(_token)}/json?poll=1&since=all')).timeout(const Duration(seconds: 15));
      String? newest;
      for (final line in const LineSplitter().convert(utf8.decode(r.bodyBytes))) {
        try {
          final j = jsonDecode(line) as Map<String, dynamic>;
          final message = (j['message'] as String?)?.trim();
          if (j['event'] == 'message' && message != null && message.startsWith('https://')) newest = message;
        } catch (_) {
          // not a message line
        }
      }
      return newest;
    } catch (_) {
      return null;
    }
  }

  Future<String> _base({bool lookAgain = false}) async {
    final prefs = await SharedPreferences.getInstance();
    if (!lookAgain) {
      _cached ??= prefs.getString(_baseKey);
      if (_cached != null) return _cached!;
    }
    final found = await _discover();
    if (found != null) {
      _cached = found;
      await prefs.setString(_baseKey, found);
      return found;
    }
    if (_cached != null) return _cached!;
    if (kBaseUrl.isNotEmpty) return kBaseUrl.replaceAll(RegExp(r'/+$'), '');
    throw ApiError('Looking for your computer. Is it on and signed in?');
  }

  // A tunnel that is gone answers 502 to 530 or not at all. Look up the newest address once and try again.
  Future<http.Response> _send(Future<http.Response> Function(String base) go) async {
    try {
      final r = await go(await _base());
      if (r.statusCode < 502 || r.statusCode > 530) return r;
    } on ApiError {
      rethrow;
    } catch (_) {
      // fall through to the lookup
    }
    return go(await _base(lookAgain: true));
  }

  Map<String, dynamic> _decode(http.Response r) {
    Map<String, dynamic> body = {};
    try {
      body = jsonDecode(utf8.decode(r.bodyBytes)) as Map<String, dynamic>;
    } catch (_) {
      // a tunnel error page or an empty reply
    }
    if (r.statusCode >= 200 && r.statusCode < 300) return body;
    final message = body['error'] as String?;
    if (r.statusCode == 401) throw ApiError('The app token does not match the computer. Rebuild the app.');
    if (r.statusCode == 503) throw ApiError(message ?? 'Phone access is not set up on the computer.');
    if (r.statusCode >= 502 && r.statusCode <= 530) throw ApiError('The computer is not reachable. Is it on, with the Assistant running?');
    throw ApiError(message ?? 'Request failed (${r.statusCode})');
  }

  Future<Map<String, dynamic>> _get(String path, {Duration timeout = const Duration(seconds: 20)}) async {
    try {
      return _decode(await _send((base) => _client.get(Uri.parse('$base/api/mobile/$path'), headers: _headers).timeout(timeout)));
    } on ApiError {
      rethrow;
    } catch (_) {
      throw ApiError('The computer is not reachable.');
    }
  }

  Future<Map<String, dynamic>> _post(String action, Map<String, dynamic> body, {Duration timeout = const Duration(seconds: 60)}) async {
    try {
      return _decode(await _send((base) => _client.post(Uri.parse('$base/api/mobile/$action'), headers: _headers, body: jsonEncode(body)).timeout(timeout)));
    } on ApiError {
      rethrow;
    } catch (_) {
      throw ApiError('The computer is not reachable.');
    }
  }

  // ---- reads (small, paged, on demand) ----

  Future<List<ProjectBrief>> projects() async {
    final j = await _get('projects');
    return [for (final p in (j['projects'] as List? ?? const [])) ProjectBrief.fromJson(p as Map<String, dynamic>)];
  }

  /// One page of a project's tasks. Pass the [version] of what is on screen: when nothing changed the computer sends back
  /// only {unchanged: true} and this returns null.
  Future<TaskPage?> tasks(String projectId, {TaskTab tab = TaskTab.mine, String source = 'all', String sub = 'all', DateFilter date = DateFilter.any, String q = '', bool unassigned = false, int cursor = 0, int limit = 30, String? version}) async {
    final params = {
      'project_id': projectId,
      'tab': tab.wire,
      if (source != 'all') 'source': source,
      if (sub != 'all') 'sub': sub,
      if (date != DateFilter.any) 'date': date.wire,
      if (q.trim().isNotEmpty) 'q': q.trim(),
      if (unassigned) 'unassigned': '1',
      if (cursor > 0) 'cursor': '$cursor',
      'limit': '$limit',
      if (version != null && version.isNotEmpty) 'v': version,
    };
    final j = await _get('tasks?${Uri(queryParameters: params).query}');
    return j['unchanged'] == true ? null : TaskPage.fromJson(j);
  }

  Future<TaskDetail> task(String projectId, String taskId) async => TaskDetail.fromJson(await _get('task?${Uri(queryParameters: {'project_id': projectId, 'task_id': taskId}).query}'));

  Future<PrReport> report(String projectId, String taskId) async => PrReport.fromJson(await _get('report?${Uri(queryParameters: {'project_id': projectId, 'task_id': taskId}).query}'));

  Future<List<RepoPr>> repoPrs(String projectId, {bool finished = false, bool fresh = false}) async {
    final j = await _get('prs?${Uri(queryParameters: {'project_id': projectId, if (finished) 'state': 'finished', if (fresh) 'fresh': '1'}).query}');
    return [for (final p in (j['prs'] as List? ?? const [])) RepoPr.fromJson(p as Map<String, dynamic>)];
  }

  /// Merges any open pull request. [method] is merge, squash or rebase. [force] merges even when checks fail.
  Future<void> mergeRepoPr(String projectId, int number, {String method = 'merge', bool force = false}) => _post('pr_merge', {'project_id': projectId, 'number': number, 'method': method, 'force': force});

  Future<ProjectSettings> settings(String projectId) async => ProjectSettings.fromJson(await _get('settings?${Uri(queryParameters: {'project_id': projectId}).query}'));

  Future<ProjectSettings> saveSettings(String projectId, {Map<String, dynamic>? build, Map<String, dynamic>? tests, String? slackWebhook, bool removeSlack = false}) async => ProjectSettings.fromJson(await _post('settings_save', {
        'project_id': projectId,
        if (build != null) 'build': build,
        if (tests != null) 'tests': tests,
        if (slackWebhook != null) 'slack_webhook': slackWebhook,
        if (removeSlack) 'slack_webhook': null,
      }));

  /// Claude reads the project and suggests the build commands. Nothing is saved until you press Save.
  Future<ProjectSettings> suggestBuild(String projectId, String guide) async => ProjectSettings.fromJson({'build': await _post('build_suggest', {'project_id': projectId, 'guide': guide}, timeout: const Duration(minutes: 4))});

  Future<({String subject, String body})> reportText(String projectId, String taskId) async {
    final j = await _get('report_text?${Uri(queryParameters: {'project_id': projectId, 'task_id': taskId}).query}');
    return (subject: j['subject'] as String? ?? 'Report', body: j['body'] as String? ?? '');
  }

  Future<void> reportToSlack(String projectId, String taskId) => _post('report_slack', {'project_id': projectId, 'task_id': taskId});

  /// A five-minute, one-time link to the report as a file. Opened in the phone browser it downloads or shows the report.
  Future<String> reportLink(String projectId, String taskId, {String format = 'html'}) async => '${await _base()}${(await _post('report_link', {'project_id': projectId, 'task_id': taskId, 'format': format}))['path']}';

  // ---- PC screen ----

  /// Opens the running build in the computer's browser, so it can be watched through PC screen.
  Future<void> showPreviewOnPc(String projectId, String taskId) => _post('preview_show', {'project_id': projectId, 'task_id': taskId});

  Future<ScreenState> screenStatus() async => ScreenState.fromJson(await _get('screen_status'));
  Future<ScreenState> screenStart({required bool control}) async => ScreenState.fromJson(await _post('screen_start', {'control': control}));
  Future<ScreenState> screenStop() async => ScreenState.fromJson(await _post('screen_stop', {}));
  Future<void> screenInput(Map<String, dynamic> input) => _post('screen_input', input);

  /// The live pictures. Each packet is: 4 bytes picture length, 2 bytes cursor x, 2 bytes cursor y, then the JPEG.
  /// An empty packet is only a keepalive. The stream ends when the connection does.
  Stream<ScreenFrame> screenStream() async* {
    final client = http.Client();
    try {
      final request = http.Request('GET', Uri.parse('${await _base()}/api/mobile/screen_stream'))..headers.addAll(_headers);
      final response = await client.send(request).timeout(const Duration(seconds: 30));
      if (response.statusCode != 200) throw ApiError(response.statusCode == 409 ? 'PC screen is off.' : 'Could not open the PC screen (${response.statusCode}).');
      var buffer = Uint8List(0);
      await for (final chunk in response.stream) {
        final joined = Uint8List(buffer.length + chunk.length)..setAll(0, buffer)..setAll(buffer.length, chunk);
        buffer = joined;
        var at = 0;
        while (buffer.length - at >= 8) {
          final view = ByteData.sublistView(buffer, at, at + 8);
          final length = view.getUint32(0);
          if (buffer.length - at < 8 + length) break;
          if (length > 0) yield ScreenFrame(Uint8List.sublistView(buffer, at + 8, at + 8 + length), view.getUint16(4) / 65535, view.getUint16(6) / 65535);
          at += 8 + length;
        }
        if (at > 0) buffer = Uint8List.sublistView(buffer, at);
      }
    } finally {
      client.close();
    }
  }

  /// Asks the Assistant something in your own words and gets back a custom screen. [projectId] limits it to one project.
  /// Claude reads the tasks to answer, so it can take a little while.
  Future<AssistantView> ask(String text, {String? projectId, ({String ask, String title})? previous}) async => AssistantView.fromJson(await _post('ask', {
        'text': text,
        if (projectId != null) 'project_id': projectId,
        if (previous != null) 'previous': {'ask': previous.ask, 'title': previous.title},
      }, timeout: const Duration(seconds: 150)));

  // ---- app updates ----

  Future<List<AppRelease>> appReleases() async {
    final j = await _get('app_update');
    return [for (final r in (j['releases'] as List? ?? const [])) AppRelease.fromJson(r as Map<String, dynamic>)];
  }

  /// The newest APK as a download stream, with the same address lookup as every other call.
  /// [from] is how many bytes are already on the phone: the computer sends only the rest.
  Future<http.StreamedResponse> openApk({int from = 0}) async {
    Future<http.StreamedResponse> go(String base) => _client.send(http.Request('GET', Uri.parse('$base/api/mobile/app_apk'))..headers.addAll({..._headers, if (from > 0) 'range': 'bytes=$from-'})).timeout(const Duration(seconds: 30));
    http.StreamedResponse r;
    try {
      r = await go(await _base());
      if (r.statusCode >= 502 && r.statusCode <= 530) r = await go(await _base(lookAgain: true));
    } catch (_) {
      r = await go(await _base(lookAgain: true));
    }
    if (r.statusCode != 200 && r.statusCode != 206) throw ApiError(r.statusCode == 404 ? 'No app build is published on the computer yet.' : 'The computer could not send the update (${r.statusCode}).');
    return r;
  }

  Future<List<WorkItem>> working() async {
    final j = await _get('working');
    return [for (final w in (j['working'] as List? ?? const [])) WorkItem.fromJson(w as Map<String, dynamic>)];
  }

  Future<({ClaudeState? claude, int lastEventId, String? webVersion})> status() async {
    final j = await _get('status');
    final v = j['web_version'] as Map<String, dynamic>?;
    return (claude: j['claude'] is Map<String, dynamic> ? ClaudeState.fromJson(j['claude'] as Map<String, dynamic>) : null, lastEventId: (j['last_event_id'] as num?)?.toInt() ?? 0, webVersion: v == null ? null : '${v['version']} (${v['commit']})');
  }

  /// Waits up to [wait] seconds on the computer for anything newer than [since], so a new event arrives within a moment.
  Future<EventBatch> events(int since, {int wait = 0}) async {
    final j = await _get('events?since=$since&wait=$wait', timeout: Duration(seconds: wait + 15));
    return EventBatch(((j['events'] as List?) ?? const []).map((e) => AppEvent.fromJson(e as Map<String, dynamic>)).toList(), (j['last_id'] as num?)?.toInt() ?? 0);
  }

  /// New messages since [afterId] (or the latest ones when null). [reset] means the list must be replaced, not extended.
  Future<({bool reset, List<ChatMessage> messages, Set<String> pending})> chat(String projectId, String taskId, {String? afterId}) async {
    final j = await _get('chat?${Uri(queryParameters: {'project_id': projectId, 'task_id': taskId, if (afterId != null) 'after': afterId}).query}');
    return (
      reset: j['reset'] == true,
      messages: [for (final m in (j['messages'] as List? ?? const [])) ChatMessage.fromJson(m as Map<String, dynamic>)],
      pending: ((j['pending'] as List?) ?? const []).whereType<String>().toSet(),
    );
  }

  /// The address and headers to load a project's logo with Image.network, without downloading all logos up front.
  Future<({String url, Map<String, String> headers})> logo(String projectId) async => (url: '${await _base()}/api/mobile/logo?project_id=${Uri.encodeQueryComponent(projectId)}', headers: {'authorization': 'Bearer $_token'});

  // ---- actions ----

  Future<void> setStatus(String projectId, String taskId, String status) => _post('task', {'project_id': projectId, 'task_id': taskId, 'status': status});
  Future<void> setState(String projectId, String taskId, String stateId) => _post('task', {'project_id': projectId, 'task_id': taskId, 'state_id': stateId});

  /// A day as YYYY-MM-DD, or null to clear it.
  Future<void> setDue(String projectId, String taskId, String? day) => _post('task', {'project_id': projectId, 'task_id': taskId, 'due_at': day});
  Future<void> setCompleted(String projectId, String taskId, String? day) => _post('task', {'project_id': projectId, 'task_id': taskId, 'completed_at': day});
  Future<void> assignToMe(String projectId, String taskId) => _post('assign', {'project_id': projectId, 'task_id': taskId});
  Future<void> undo(String projectId, String taskId) => _post('undo', {'project_id': projectId, 'task_id': taskId});
  Future<void> startPr(String projectId, String taskId) => _post('pr', {'project_id': projectId, 'task_id': taskId});
  Future<void> previewStart(String projectId, String taskId) => _post('preview_start', {'project_id': projectId, 'task_id': taskId});
  Future<void> previewStop(String projectId, String taskId) => _post('preview_stop', {'project_id': projectId, 'task_id': taskId});
  Future<void> merge(String projectId, String taskId) => _post('merge', {'project_id': projectId, 'task_id': taskId});
  Future<void> setAutoPr(String projectId, bool enabled) => _post('auto_pr', {'project_id': projectId, 'enabled': enabled});
  Future<CodeCheck> codeCheck(String projectId) async => CodeCheck.fromJson(await _get('code_check?${Uri(queryParameters: {'project_id': projectId}).query}'));
  Future<CodeCheck> startCodeCheck(String projectId) async => CodeCheck.fromJson(await _post('code_check_start', {'project_id': projectId}));
  Future<void> completeFromCheck(String projectId, String taskId) => _post('code_check_complete', {'project_id': projectId, 'task_id': taskId});
  Future<void> dismissFinding(String projectId, String taskId) => _post('code_check_dismiss', {'project_id': projectId, 'task_id': taskId});
  Future<void> refreshSource(String projectId, String source) => _post('refresh', {'project_id': projectId, 'source': source});
  Future<void> sendMessage(String projectId, String taskId, String text) => _post('message', {'project_id': projectId, 'task_id': taskId, 'text': text});
  Future<void> chatAction(String projectId, String taskId, String action) => _post('chat_action', {'project_id': projectId, 'task_id': taskId, 'action': action});
  Future<ClaudeState> reconnectClaude({bool login = false}) async => ClaudeState.fromJson(await _post('claude', {'login': login}));

  /// Opens the folder dialog on the computer and returns what was chosen there (null if closed).
  Future<String?> pickFolderOnComputer() async => (await _post('pick_folder', {}, timeout: const Duration(minutes: 3)))['folder_path'] as String?;
  Future<ProjectBrief> createProject(String name, String description, String folderPath) async => ProjectBrief.fromJson(await _post('project_create', {'name': name, 'description': description, 'folder_path': folderPath}));
  Future<ProjectBrief> updateProject(String id, String name, String description) async => ProjectBrief.fromJson(await _post('project_update', {'project_id': id, 'name': name, 'description': description}));
  Future<void> deleteProject(String id) => _post('project_delete', {'project_id': id});
}
