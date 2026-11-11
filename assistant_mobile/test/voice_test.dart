import 'package:assistant_mobile/voice.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('sessions are joined in order', () {
    expect(joinSegments(['open the project', 'and start a pull request']), 'open the project and start a pull request');
  });

  test('a session that repeats the end of the last one is not pasted twice', () {
    expect(joinSegments(['check the build on', 'build on my phone']), 'check the build on my phone');
  });

  test('a phrase said twice in a row by the recogniser is kept once', () {
    expect(collapseRepeats('send the report send the report to slack'), 'send the report to slack');
    expect(collapseRepeats('very very good'), 'very very good');
  });

  test('empty sessions are skipped', () {
    expect(joinSegments(['', 'hello there', '  ']), 'hello there');
  });
}
