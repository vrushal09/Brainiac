import 'package:assistant_mobile/models.dart';
import 'package:assistant_mobile/theme.dart';
import 'package:assistant_mobile/ui.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

PrInfo job(String status, {String? waiting, String? url, bool merged = false}) => PrInfo(status: status, waitingFor: waiting, prUrl: url, merged: merged);

void main() {
  test('every task is one of the five plain states', () {
    expect(stateOf('todo', null), TaskState.todo);
    expect(stateOf('in_progress', null), TaskState.working);
    expect(stateOf('todo', job('running')), TaskState.working);
    expect(stateOf('todo', job('needs_input')), TaskState.needs);
    expect(stateOf('todo', job('needs_input', waiting: 'tests')), TaskState.stuck);
    expect(stateOf('todo', job('failed')), TaskState.stuck);
    expect(stateOf('blocked', null), TaskState.stuck);
    expect(stateOf('todo', job('done', url: 'https://x/pr/1')), TaskState.ready);
    expect(stateOf('done', job('done', url: 'https://x/pr/1', merged: true)), TaskState.done);
  });

  test('things that need you are the question, the ready work and the stuck work', () {
    expect([for (final s in TaskState.values) if (s.needsYou) s], [TaskState.needs, TaskState.ready, TaskState.stuck]);
  });

  testWidgets('a page with a row, a dock and the nav pill draws', (tester) async {
    await tester.pumpWidget(MaterialApp(
      theme: buildTheme(Brightness.light),
      home: PageFrame(
        header: const AppHeader(back: true, pill: 'Lumen App'),
        body: ListView(children: [
          const BigNumber(4),
          Rows(children: [TaskTile(title: 'Fix login redirect loop', state: TaskState.needs, project: 'Lumen App', onTap: () {}, trailing: RowButton('Answer', onTap: () {}))]),
        ]),
        dock: Column(mainAxisSize: MainAxisSize.min, children: [Dock(child: BigButton(label: 'Approve', onTap: () {})), NavPill(index: 0, onTap: (_) {}, badge: 1)]),
      ),
    ));
    expect(find.text('Fix login redirect loop'), findsOneWidget);
    expect(find.text('Claude has a question'), findsOneWidget);
    expect(find.text('Approve'), findsOneWidget);
    expect(find.text('Computer'), findsOneWidget);
  });
}
