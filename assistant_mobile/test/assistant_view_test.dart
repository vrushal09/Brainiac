import 'package:assistant_mobile/assistant_view.dart';
import 'package:assistant_mobile/ui.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a custom screen is read into blocks and the tasks they use', () {
    final view = AssistantView.fromJson({
      'title': 'Today',
      'blocks': [
        {'type': 'text', 'text': 'Two things need you.'},
        {'type': 'stats', 'items': [{'label': 'Done', 'value': 3, 'tone': 'good'}]},
        {'type': 'progress', 'items': [{'label': 'Fix login', 'value': 1.7, 'note': 'Writing the code'}]},
        {'type': 'tasks', 'title': 'Needs you', 'ids': ['a']},
        {'type': 'screenshot', 'caption': 'Your screen'},
        {'type': 'mystery', 'x': 1},
      ],
      'tasks': {'a': {'id': 'a', 'project_id': 'p', 'project_name': 'Lumen', 'title': 'Fix login', 'state': 'ready', 'progress': 0, 'due_at': null}},
    });
    expect(view.title, 'Today');
    expect(view.blocks.length, 5); // the block type nobody knows is dropped
    expect((view.blocks[1] as StatsBlock).items.first.value, '3');
    expect((view.blocks[2] as ProgressBlock).items.first.value, 1.0); // kept between 0 and 1
    expect((view.blocks[4] as ScreenshotBlock).image, isNull);
    expect(view.tasks['a']!.state, TaskState.ready);
  });

  test('an empty answer still has a title', () {
    final view = AssistantView.fromJson({});
    expect(view.title, 'Answer');
    expect(view.blocks, isEmpty);
  });
}
