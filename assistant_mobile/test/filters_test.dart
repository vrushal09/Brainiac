import 'package:assistant_mobile/api.dart';
import 'package:assistant_mobile/models.dart';
import 'package:assistant_mobile/voice.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a page of tasks parses, with the cursor, counts and choices the computer sent', () {
    final page = TaskPage.fromJson({
      'project': {'id': 'p1', 'name': 'Web'},
      'rows': [
        {'id': 'plane:1', 'title': 'A', 'status': 'blocked', 'owner': 'me', 'source': 'plane', 'origin': 'APP-1 · Web', 'pr': {'status': 'needs_input', 'waiting_for': 'input'}},
        {'id': 'plane:2', 'title': 'B', 'status': 'todo', 'pr': {'status': 'done', 'pr_url': 'https://x/pull/1', 'merged': false}},
      ],
      'total': 90,
      'next': 30,
      'counts': {'mine': 70, 'working': 2, 'soon': 5, 'done': 20},
      'subs': ['API', 'Web'],
      'sources': ['plane'],
      'needs_you': 1,
      'unassigned': 3,
      'v': 'abc',
    });
    expect(page.rows.length, 2);
    expect(page.next, 30);
    expect(page.counts['working'], 2);
    expect(page.rows.first.pr?.needsYou, true);
    expect(page.rows.first.pr?.label, 'Needs you');
    expect(page.rows.last.pr?.open, true);
    expect(page.version, 'abc');
  });

  test('the last page has no cursor', () {
    expect(TaskPage.fromJson({'project': {'id': 'p', 'name': 'x'}, 'rows': [], 'total': 0}).next, null);
  });

  test('the phone derives the same topic as the server', () {
    expect(phoneTopic('t' * 32), 'assistant-e7693a39245e86a51fbf131ab78f6121');
  });

  test('speech drops Markdown symbols and says links by their words', () {
    expect(Speaker.plainText('## Done\n**Merged** the [PR](https://x.y/z). See `foo.ts`.\n\n```\ncode\n```'), 'Done Merged the PR. See foo.ts. code block.');
  });
}
