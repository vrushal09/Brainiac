import 'dart:typed_data';

// Plain data read from the Assistant's phone API. The computer filters, orders and pages everything (see assistant_web/shared/mobile_view.ts),
// so these are small: a list row carries only what a row shows, and the rest comes when a task is opened.

String _pad(int v) => v.toString().padLeft(2, '0');
String localDay(DateTime d) => '${d.year}-${_pad(d.month)}-${_pad(d.day)}';

DateTime? parseStamp(String? iso) => iso == null ? null : DateTime.tryParse(iso)?.toLocal();

class PreviewInfo {
  PreviewInfo({required this.status, this.message, this.url});
  final String status; // building | ready | failed | stopped
  final String? message;
  final String? url; // the phone-reachable address, once the tunnel is up

  factory PreviewInfo.fromJson(Map<String, dynamic> j) => PreviewInfo(status: j['status'] as String? ?? 'building', message: j['message'] as String?, url: j['url'] as String?);
}

class PrInfo {
  PrInfo({required this.status, this.step, this.message, this.prUrl, this.merged = false, this.waitingFor, this.preview, this.gate});
  final String? gate; // block | warn: the project's test gate
  final String status; // queued | running | needs_input | done | failed
  final String? step;
  final String? message;
  final String? prUrl;
  final bool merged;
  final String? waitingFor; // input | blocked | tests
  final PreviewInfo? preview;

  factory PrInfo.fromJson(Map<String, dynamic> j) => PrInfo(
        status: j['status'] as String? ?? 'queued',
        step: j['step'] as String?,
        message: j['message'] as String?,
        prUrl: j['pr_url'] as String?,
        merged: j['merged'] == true || j['merged_at'] != null,
        waitingFor: j['waiting_for'] as String?,
        gate: j['gate'] as String?,
        preview: j['preview'] is Map<String, dynamic> ? PreviewInfo.fromJson(j['preview'] as Map<String, dynamic>) : null,
      );

  bool get open => status == 'done' && prUrl != null && !merged;
  bool get active => status == 'queued' || status == 'running' || status == 'needs_input';
  bool get needsYou => status == 'needs_input';
  bool get failed => status == 'failed';

  String get label {
    if (merged) return 'Merged';
    if (status == 'done' && prUrl != null) return 'PR ready';
    if (status == 'needs_input') return waitingFor == 'blocked' ? 'Blocked, needs you' : waitingFor == 'tests' ? 'Tests failing' : 'Needs you';
    if (status == 'running') return 'Working: ${step ?? 'starting'}';
    if (status == 'queued') return 'Queued';
    if (status == 'failed') return 'PR failed';
    return status;
  }
}

/// One line of a task list.
class TaskRow {
  TaskRow({required this.id, required this.title, required this.status, required this.priority, required this.owner, required this.source, required this.origin, this.dueAt, this.completedAt, this.stateName, this.stateGroup, this.pr});
  final String id;
  final String title;
  final String status; // todo | in_progress | blocked | done
  final String priority;
  final String owner; // me | unassigned
  final String source; // plane | slack | sessions
  final String origin;
  final String? dueAt;
  final String? completedAt;
  final String? stateName; // the Plane state, e.g. In Review
  final String? stateGroup;
  final PrInfo? pr;

  factory TaskRow.fromJson(Map<String, dynamic> j) => TaskRow(
        id: j['id'] as String,
        title: j['title'] as String? ?? '',
        status: j['status'] as String? ?? 'todo',
        priority: j['priority'] as String? ?? 'medium',
        owner: j['owner'] as String? ?? 'me',
        source: j['source'] as String? ?? '',
        origin: j['origin'] as String? ?? '',
        dueAt: j['due_at'] as String?,
        completedAt: j['completed_at'] as String?,
        stateName: j['state_name'] as String?,
        stateGroup: j['state_group'] as String?,
        pr: j['pr'] is Map<String, dynamic> ? PrInfo.fromJson(j['pr'] as Map<String, dynamic>) : null,
      );
}

class PlaneState {
  PlaneState(this.id, this.name, this.group);
  final String id;
  final String name;
  final String group; // backlog | unstarted | started | completed | cancelled

  String get status => group == 'started' ? 'in_progress' : (group == 'completed' || group == 'cancelled') ? 'done' : 'todo';
}

/// Everything about one task, loaded when it is opened.
class TaskDetail {
  TaskDetail({required this.id, required this.title, required this.summary, required this.status, required this.owner, required this.origin, required this.canUndo, this.stateId, this.dueAt, this.completedAt, this.url, this.states = const [], this.pr});
  final String id;
  final String title;
  final String summary;
  final String status;
  final String owner;
  final String origin;
  final bool canUndo;
  final String? stateId;
  final String? dueAt;
  final String? completedAt;
  final String? url;
  final List<PlaneState> states;
  final PrInfo? pr;

  PlaneState? get state {
    for (final s in states) {
      if (s.id == stateId) return s;
    }
    return null;
  }

  factory TaskDetail.fromJson(Map<String, dynamic> j) => TaskDetail(
        id: j['id'] as String,
        title: j['title'] as String? ?? '',
        summary: j['summary'] as String? ?? '',
        status: j['status'] as String? ?? 'todo',
        owner: j['owner'] as String? ?? 'me',
        origin: j['origin'] as String? ?? '',
        canUndo: j['can_undo'] == true,
        stateId: j['state_id'] as String?,
        dueAt: j['due_at'] as String?,
        completedAt: j['completed_at'] as String?,
        url: j['url'] as String?,
        states: [for (final s in (j['states'] as List? ?? const [])) PlaneState((s as Map)['id'] as String, s['name'] as String? ?? '', s['group'] as String? ?? '')],
        pr: j['pr'] is Map<String, dynamic> ? PrInfo.fromJson(j['pr'] as Map<String, dynamic>) : null,
      );
}

/// A project as the Projects list shows it, with live counts.
class ProjectBrief {
  ProjectBrief({required this.id, required this.name, this.description = '', this.hasLogo = false, this.setupDone = true, this.autoPr = false, this.total = 0, this.mine = 0, this.working = 0, this.needsYou = 0});
  final String id;
  final String name;
  final String description;
  final bool hasLogo;
  final bool setupDone;
  final bool autoPr;
  final int total;
  final int mine;
  final int working;
  final int needsYou;

  factory ProjectBrief.fromJson(Map<String, dynamic> j) => ProjectBrief(
        id: j['id'] as String,
        name: j['name'] as String? ?? '',
        description: j['description'] as String? ?? '',
        hasLogo: j['has_logo'] == true,
        setupDone: j['setup_done'] != false,
        autoPr: j['auto_pr'] == true,
        total: (j['total'] as num?)?.toInt() ?? 0,
        mine: (j['mine'] as num?)?.toInt() ?? 0,
        working: (j['working'] as num?)?.toInt() ?? 0,
        needsYou: (j['needs_you'] as num?)?.toInt() ?? 0,
      );
}

/// One page of a project's tasks, plus the counts for the tabs and the choices for the filter sheet.
class TaskPage {
  TaskPage({required this.rows, required this.total, required this.next, required this.counts, required this.subs, required this.sources, required this.needsYou, required this.unassigned, required this.version, required this.project});
  final List<TaskRow> rows;
  final int total;
  final int? next; // the cursor of the next page, or null at the end
  final Map<String, int> counts; // mine | working | soon | done | all
  final List<String> subs;
  final List<String> sources;
  final int needsYou;
  final int unassigned;
  final String version;
  final ProjectBrief project;

  factory TaskPage.fromJson(Map<String, dynamic> j) => TaskPage(
        rows: [for (final r in (j['rows'] as List? ?? const [])) TaskRow.fromJson(r as Map<String, dynamic>)],
        total: (j['total'] as num?)?.toInt() ?? 0,
        next: (j['next'] as num?)?.toInt(),
        counts: {for (final e in ((j['counts'] as Map?) ?? const {}).entries) e.key as String: (e.value as num).toInt()},
        subs: [for (final s in (j['subs'] as List? ?? const [])) s as String],
        sources: [for (final s in (j['sources'] as List? ?? const [])) s as String],
        needsYou: (j['needs_you'] as num?)?.toInt() ?? 0,
        unassigned: (j['unassigned'] as num?)?.toInt() ?? 0,
        version: j['v'] as String? ?? '',
        project: ProjectBrief.fromJson((j['project'] as Map<String, dynamic>?) ?? const {'id': '', 'name': ''}),
      );
}

/// A task Claude is working on right now, shaped like a row of a chat list.
class WorkItem {
  WorkItem({required this.projectId, required this.projectName, required this.hasLogo, required this.taskId, required this.title, required this.origin, required this.pr, this.lastRole, this.lastText, this.activity, this.updatedAt});
  final String projectId;
  final String projectName;
  final bool hasLogo;
  final String taskId;
  final String title;
  final String origin;
  final PrInfo pr;
  final String? lastRole;
  final String? lastText;
  final String? activity; // what Claude is doing this moment
  final DateTime? updatedAt;

  factory WorkItem.fromJson(Map<String, dynamic> j) {
    final last = j['last'] as Map<String, dynamic>?;
    return WorkItem(
      projectId: j['project_id'] as String,
      projectName: j['project_name'] as String? ?? '',
      hasLogo: j['has_logo'] == true,
      taskId: j['task_id'] as String,
      title: j['title'] as String? ?? '',
      origin: j['origin'] as String? ?? '',
      pr: PrInfo.fromJson((j['pr'] as Map<String, dynamic>?) ?? const {}),
      lastRole: last?['role'] as String?,
      lastText: last?['text'] as String?,
      activity: j['activity'] as String?,
      updatedAt: parseStamp(j['updated_at'] as String?),
    );
  }
}

class ChatMessage {
  ChatMessage({required this.id, required this.role, required this.kind, required this.text, required this.at});
  final String id;
  final String role; // user | assistant
  final String kind; // text | tool | status | tests
  final String text;
  final DateTime at;

  factory ChatMessage.fromJson(Map<String, dynamic> j) => ChatMessage(
        id: j['id'] as String? ?? '',
        role: j['role'] as String? ?? 'assistant',
        kind: j['kind'] as String? ?? 'text',
        text: j['text'] as String? ?? '',
        at: parseStamp(j['at'] as String?) ?? DateTime.now(),
      );
}

class ClaudeState {
  ClaudeState({required this.ok, this.reason, this.fix, this.account});
  final bool ok;
  final String? reason;
  final String? fix; // login | install | retry
  final String? account;

  factory ClaudeState.fromJson(Map<String, dynamic> j) => ClaudeState(ok: j['status'] == 'ok', reason: j['reason'] as String?, fix: j['fix'] as String?, account: j['account'] as String?);
}

class AppEvent {
  AppEvent({required this.id, required this.at, required this.kind, required this.title, required this.body, this.projectId, this.taskId, this.url});
  final int id;
  final DateTime at;
  final String kind; // task_assigned | pr_new | working | pr_raised | blocked | needs_input | done | merged | failed | claude_down | claude_up
  final String title;
  final String body;
  final String? projectId;
  final String? taskId;
  final String? url;

  factory AppEvent.fromJson(Map<String, dynamic> j) => AppEvent(
        id: (j['id'] as num).toInt(),
        at: parseStamp(j['at'] as String?) ?? DateTime.now(),
        kind: j['kind'] as String? ?? '',
        title: j['title'] as String? ?? '',
        body: j['body'] as String? ?? '',
        projectId: j['project_id'] as String?,
        taskId: j['task_id'] as String?,
        url: j['url'] as String?,
      );

  /// Needs you to act (or something broke), so it is shown as a high-priority notification.
  bool get urgent => const {'blocked', 'needs_input', 'failed', 'claude_down'}.contains(kind);
}

class EventBatch {
  EventBatch(this.events, this.lastId);
  final List<AppEvent> events;
  final int lastId;
}

// ---- filters the phone sends to the computer ----

enum DateFilter {
  any('any', 'Any time'),
  today('today', 'Today'),
  yesterday('yesterday', 'Yesterday'),
  assignedToday('assigned_today', 'Assigned today'),
  assignedYesterday('assigned_yesterday', 'Assigned yesterday'),
  week('week', 'Due this week'),
  remaining('remaining', 'Not finished');

  const DateFilter(this.wire, this.label);
  final String wire;
  final String label;
}

/// The four tabs of a project. The server decides what is in each.
enum TaskTab {
  mine('mine', 'Mine'),
  working('working', 'Working'),
  soon('soon', 'Due soon'),
  done('done', 'Done'),
  assistant('assistant', 'By Assistant'),
  all('all', 'All');

  const TaskTab(this.wire, this.label);
  final String wire;
  final String label;
}

const statusLabels = {'todo': 'To do', 'in_progress': 'In progress', 'blocked': 'Blocked', 'done': 'Completed'};
const sourceLabels = {'plane': 'Plane', 'slack': 'Slack', 'sessions': 'Sessions'};

/// The Report for a finished pull request: the issue, who and when, how it was solved, what is left, and the build.
class PrReport {
  PrReport({required this.title, required this.summary, required this.origin, required this.assignedTo, required this.solution, required this.files, required this.rounds, required this.tests, this.taskUrl, this.assignedAt, this.why, this.startedAt, this.raisedAt, this.mergedAt, this.prUrl, this.remaining, this.preview, this.stats, this.status = 'todo'});
  final TestStats? stats;
  final String title;
  final String summary;
  final String origin;
  final String status;
  final String? taskUrl;
  final String assignedTo;
  final DateTime? assignedAt;
  final String? why;
  final DateTime? startedAt;
  final DateTime? raisedAt;
  final DateTime? mergedAt;
  final String? prUrl;
  final String solution;
  final String? remaining; // null: not recorded; empty: nothing left
  final List<String> files;
  final int rounds;
  final List<({String name, String status, String summary})> tests;
  final PreviewInfo? preview;

  factory PrReport.fromJson(Map<String, dynamic> j) {
    final task = (j['task'] as Map<String, dynamic>?) ?? const {};
    final assigned = (j['assigned'] as Map<String, dynamic>?) ?? const {};
    final timeline = (j['timeline'] as Map<String, dynamic>?) ?? const {};
    final pr = (j['pr'] as Map<String, dynamic>?) ?? const {};
    return PrReport(
      title: task['title'] as String? ?? '',
      summary: task['summary'] as String? ?? '',
      origin: task['origin'] as String? ?? '',
      status: task['status'] as String? ?? 'todo',
      taskUrl: task['url'] as String?,
      assignedTo: assigned['to'] as String? ?? 'You',
      assignedAt: parseStamp(assigned['at'] as String?),
      why: assigned['why'] as String?,
      startedAt: parseStamp(timeline['started_at'] as String?),
      raisedAt: parseStamp(timeline['raised_at'] as String?),
      mergedAt: parseStamp(timeline['merged_at'] as String?),
      prUrl: pr['url'] as String?,
      solution: j['solution'] as String? ?? '',
      remaining: j['remaining'] as String?,
      files: [for (final f in (j['files'] as List? ?? const [])) f as String],
      rounds: (j['rounds'] as num?)?.toInt() ?? 1,
      tests: [for (final t in (j['tests'] as List? ?? const [])) (name: (t as Map)['name'] as String? ?? '', status: t['status'] as String? ?? '', summary: t['summary'] as String? ?? '')],
      preview: j['preview'] is Map<String, dynamic> ? PreviewInfo.fromJson({...(j['preview'] as Map<String, dynamic>), 'url': (j['preview'] as Map)['public_url']}) : null,
      stats: j['stats'] is Map<String, dynamic> ? TestStats.fromJson(j['stats'] as Map<String, dynamic>) : null,
    );
  }

  /// One line: where the work stands and what the tests found. The same words as the dashboard and the exports.
  String get headline {
    final state = mergedAt != null ? 'Merged' : prUrl != null ? 'Pull request ready' : 'Not raised yet';
    final s = stats;
    if (s == null) return '$state. Test numbers were not recorded.';
    final created = '${s.created} new ${s.created == 1 ? 'test' : 'tests'} (detected)';
    if (!s.counted) return '$state. $created; ${s.suitesPassed} passing and ${s.suitesFailed} failing test suites.';
    return '$state. $created; ${s.passed} passed, ${s.failed} failed${s.skipped > 0 ? ', ${s.skipped} skipped' : ''}.';
  }
}

/// Test numbers for a report: created is detected from the diff, the rest come from the test runners' own summaries.
class TestStats {
  TestStats({required this.created, required this.passed, required this.failed, required this.skipped, required this.counted, required this.suitesPassed, required this.suitesFailed, required this.createdFiles});
  final int created;
  final int passed;
  final int failed;
  final int skipped;
  final bool counted; // false: no runner summary could be read, so passed and failed are not known
  final int suitesPassed;
  final int suitesFailed;
  final List<String> createdFiles;

  factory TestStats.fromJson(Map<String, dynamic> j) => TestStats(
        created: (j['created'] as num?)?.toInt() ?? 0,
        passed: (j['passed'] as num?)?.toInt() ?? 0,
        failed: (j['failed'] as num?)?.toInt() ?? 0,
        skipped: (j['skipped'] as num?)?.toInt() ?? 0,
        counted: j['counted'] == true,
        suitesPassed: (j['suites_passed'] as num?)?.toInt() ?? 0,
        suitesFailed: (j['suites_failed'] as num?)?.toInt() ?? 0,
        createdFiles: [for (final f in (j['created_files'] as List? ?? const [])) f as String],
      );
}

/// Whether PC screen is on, and whether it may control the computer.
class ScreenState {
  ScreenState({required this.on, required this.control, this.expiresAt});
  final bool on;
  final bool control;
  final DateTime? expiresAt;

  Duration get left => expiresAt == null ? Duration.zero : expiresAt!.difference(DateTime.now());

  factory ScreenState.fromJson(Map<String, dynamic> j) => ScreenState(on: j['on'] == true, control: j['control'] == true, expiresAt: parseStamp(j['expires_at'] as String?));
}

/// One picture of the computer's screen, with where its mouse cursor is (0 to 1 of the screen).
class ScreenFrame {
  ScreenFrame(this.jpeg, this.cx, this.cy);
  final Uint8List jpeg;
  final double cx;
  final double cy;
}

/// A pull request of the project's repository, whoever raised it.
class RepoPr {
  RepoPr({required this.number, required this.title, required this.state, required this.branch, required this.base, required this.author, required this.url, required this.updatedAt, required this.checks, required this.mergeable, required this.review, required this.files, required this.additions, required this.deletions, required this.mine, this.taskId});
  final String? taskId; // the task the Assistant raised it for, when it did
  final int number;
  final String title;
  final String state; // open | draft | merged | closed
  final String branch;
  final String base;
  final String author;
  final String url;
  final DateTime? updatedAt;
  final String checks; // passing | failing | pending | none
  final String mergeable; // yes | no | unknown
  final String review;
  final int files;
  final int additions;
  final int deletions;
  final bool mine; // raised by this Assistant

  bool get isOpen => state == 'open' || state == 'draft';

  factory RepoPr.fromJson(Map<String, dynamic> j) => RepoPr(
        number: (j['number'] as num).toInt(),
        title: j['title'] as String? ?? '',
        state: j['state'] as String? ?? 'open',
        branch: j['branch'] as String? ?? '',
        base: j['base'] as String? ?? '',
        author: j['author'] as String? ?? '',
        url: j['url'] as String? ?? '',
        updatedAt: parseStamp(j['updated_at'] as String?),
        checks: j['checks'] as String? ?? 'none',
        mergeable: j['mergeable'] as String? ?? 'unknown',
        review: j['review'] as String? ?? '',
        files: (j['files'] as num?)?.toInt() ?? 0,
        additions: (j['additions'] as num?)?.toInt() ?? 0,
        deletions: (j['deletions'] as num?)?.toInt() ?? 0,
        mine: j['mine'] == true,
        taskId: j['task_id'] as String?,
      );
}

/// A project's build settings, test rules and Slack webhook state, as the settings screen edits them.
class ProjectSettings {
  ProjectSettings({this.guide = '', this.setup = const [], this.services = const [], this.port, this.rules = '', this.checks = const [], this.gate = 'block', this.requireNewTests = true, this.testsSaved = false, this.slackSet = false, this.slackHint = ''});
  final String guide;
  final List<String> setup;
  final List<String> services;
  final int? port;
  final String rules;
  final List<String> checks;
  final String gate; // block | warn
  final bool requireNewTests;
  final bool testsSaved;
  final bool slackSet;
  final String slackHint;

  factory ProjectSettings.fromJson(Map<String, dynamic> j) {
    final b = (j['build'] as Map<String, dynamic>?) ?? const {};
    final t = j['tests'] as Map<String, dynamic>?;
    final s = (j['slack'] as Map<String, dynamic>?) ?? const {};
    List<String> list(dynamic v) => [for (final x in (v as List? ?? const [])) x as String];
    return ProjectSettings(
      guide: b['guide'] as String? ?? '',
      setup: list(b['setup']),
      services: list(b['services']),
      port: (b['port'] as num?)?.toInt(),
      rules: t?['rules'] as String? ?? '',
      checks: list(t?['commands']),
      gate: t?['gate'] as String? ?? 'block',
      requireNewTests: t?['require_new_tests'] != false,
      testsSaved: t != null,
      slackSet: s['set'] == true,
      slackHint: s['hint'] as String? ?? '',
    );
  }
}

/// One open task, as Claude found it in the project's code.
class CodeFinding {
  CodeFinding({required this.taskId, required this.title, required this.origin, required this.verdict, required this.confidence, required this.evidence, required this.note, required this.applied});
  final String taskId, title, origin, verdict, confidence, note;
  final List<String> evidence;
  final bool applied;

  /// Done or mostly done in the code: worth marking completed.
  bool get canComplete => verdict == 'done' || verdict == 'mostly_done';

  factory CodeFinding.fromJson(Map<String, dynamic> j) => CodeFinding(
        taskId: j['task_id'] as String? ?? '',
        title: j['title'] as String? ?? '',
        origin: j['origin'] as String? ?? '',
        verdict: j['verdict'] as String? ?? 'unclear',
        confidence: j['confidence'] as String? ?? 'low',
        evidence: ((j['evidence'] as List?) ?? const []).whereType<String>().toList(),
        note: j['note'] as String? ?? '',
        applied: j['applied'] == true,
      );
}

/// The last "Check against code" of a project: progress while it runs, then one finding per open task.
class CodeCheck {
  CodeCheck({required this.status, this.message, required this.checked, required this.total, required this.findings, required this.dismissed, this.finishedAt});
  final String status; // queued | running | done | failed
  final String? message;
  final int checked, total;
  final List<CodeFinding> findings;
  final Set<String> dismissed;
  final DateTime? finishedAt;

  bool get running => status == 'queued' || status == 'running';

  factory CodeCheck.fromJson(Map<String, dynamic> j) => CodeCheck(
        status: j['status'] as String? ?? 'done',
        message: j['message'] as String?,
        checked: (j['checked'] as num?)?.toInt() ?? 0,
        total: (j['total'] as num?)?.toInt() ?? 0,
        findings: ((j['findings'] as List?) ?? const []).whereType<Map<String, dynamic>>().map(CodeFinding.fromJson).toList(),
        dismissed: ((j['dismissed'] as List?) ?? const []).whereType<String>().toSet(),
        finishedAt: DateTime.tryParse(j['finished_at'] as String? ?? '')?.toLocal(),
      );
}
