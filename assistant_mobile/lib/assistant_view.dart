import 'dart:convert';
import 'dart:typed_data';

import 'ui.dart';

// The custom screen the Assistant builds when you ask something. The computer sends a title and a few blocks (see
// assistant_web/shared/assistant_view.ts, which also drops anything that cannot be drawn); this reads them into plain objects.

enum Tone { neutral, good, warn, bad }

Tone _tone(Object? v) => Tone.values.firstWhere((t) => t.name == v, orElse: () => Tone.neutral);

class ViewTask {
  ViewTask({required this.id, required this.projectId, required this.projectName, required this.title, required this.state, required this.progress, this.dueAt});
  final String id;
  final String projectId;
  final String projectName;
  final String title;
  final TaskState state;
  final double progress;
  final String? dueAt;

  factory ViewTask.fromJson(Map<String, dynamic> j) => ViewTask(
        id: j['id'] as String,
        projectId: j['project_id'] as String? ?? '',
        projectName: j['project_name'] as String? ?? '',
        title: j['title'] as String? ?? '',
        state: TaskState.values.firstWhere((s) => s.name == j['state'], orElse: () => TaskState.todo),
        progress: (j['progress'] as num?)?.toDouble() ?? 0,
        dueAt: j['due_at'] as String?,
      );
}

sealed class ViewBlock {
  const ViewBlock();

  static ViewBlock? fromJson(Map<String, dynamic> j) {
    List<Map<String, dynamic>> items() => [for (final e in (j['items'] as List? ?? const [])) if (e is Map<String, dynamic>) e];
    switch (j['type']) {
      case 'text':
        return TextBlock(j['text'] as String? ?? '');
      case 'callout':
        return CalloutBlock(_tone(j['tone']), j['text'] as String? ?? '');
      case 'stats':
        return StatsBlock([for (final i in items()) (label: i['label'] as String? ?? '', value: i['value']?.toString() ?? '', tone: _tone(i['tone']))]);
      case 'progress':
        return ProgressBlock([for (final i in items()) (label: i['label'] as String? ?? '', value: ((i['value'] as num?)?.toDouble() ?? 0).clamp(0.0, 1.0), note: i['note'] as String? ?? '')]);
      case 'list':
        return ListBlock(j['title'] as String? ?? '', [for (final i in items()) (title: i['title'] as String? ?? '', subtitle: i['subtitle'] as String? ?? '', tone: _tone(i['tone']))]);
      case 'tasks':
        return TasksBlock(j['title'] as String? ?? '', [for (final id in (j['ids'] as List? ?? const [])) id.toString()]);
      case 'screenshot':
        final image = j['image'] as String?;
        return ScreenshotBlock(j['caption'] as String? ?? '', image == null || image.isEmpty ? null : base64Decode(image));
      case 'actions':
        return ActionsBlock([for (final i in items()) (label: i['label'] as String? ?? '', action: i['action'] as String? ?? '', taskId: i['task_id'] as String? ?? '')]);
    }
    return null;
  }
}

class TextBlock extends ViewBlock {
  const TextBlock(this.text);
  final String text;
}

class CalloutBlock extends ViewBlock {
  const CalloutBlock(this.tone, this.text);
  final Tone tone;
  final String text;
}

class StatsBlock extends ViewBlock {
  const StatsBlock(this.items);
  final List<({String label, String value, Tone tone})> items;
}

class ProgressBlock extends ViewBlock {
  const ProgressBlock(this.items);
  final List<({String label, double value, String note})> items;
}

class ListBlock extends ViewBlock {
  const ListBlock(this.title, this.items);
  final String title;
  final List<({String title, String subtitle, Tone tone})> items;
}

class TasksBlock extends ViewBlock {
  const TasksBlock(this.title, this.ids);
  final String title;
  final List<String> ids;
}

class ScreenshotBlock extends ViewBlock {
  const ScreenshotBlock(this.caption, this.image);
  final String caption;
  final Uint8List? image; // null: the picture could not be taken
}

class ActionsBlock extends ViewBlock {
  const ActionsBlock(this.items);
  final List<({String label, String action, String taskId})> items;
}

class AssistantView {
  AssistantView({required this.title, required this.blocks, required this.tasks});
  final String title;
  final List<ViewBlock> blocks;
  final Map<String, ViewTask> tasks;

  factory AssistantView.fromJson(Map<String, dynamic> j) => AssistantView(
        title: j['title'] as String? ?? 'Answer',
        blocks: [for (final b in (j['blocks'] as List? ?? const [])) if (b is Map<String, dynamic>) ?ViewBlock.fromJson(b)],
        tasks: {for (final e in ((j['tasks'] as Map?) ?? const {}).entries) e.key as String: ViewTask.fromJson((e.value as Map).cast<String, dynamic>())},
      );
}
