import 'package:flutter/material.dart';

import 'api.dart';
import 'models.dart';
import 'screens/screen_screen.dart';
import 'store.dart';
import 'widgets.dart';

/// See build, in one tap: starts the build on the computer if it is not running, waits for it, opens it in the computer's
/// browser, and shows the computer's screen here with control on. Nothing to start by hand first.
Future<void> seeBuildOnPc(BuildContext context, AppStore store, String projectId, String taskId) async {
  final nav = Navigator.of(context, rootNavigator: true);
  final messenger = ScaffoldMessenger.of(context);
  final status = ValueNotifier<String>('Starting the build on your computer');
  var cancelled = false;
  var dialogOpen = true;
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (c) => PopScope(
      canPop: false,
      child: AlertDialog(
        title: const Text('Getting the build ready'),
        content: Row(children: [
          const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 16),
          Expanded(child: ValueListenableBuilder<String>(valueListenable: status, builder: (_, text, __) => Text(text))),
        ]),
        actions: [
          TextButton(
            onPressed: () {
              cancelled = true;
              dialogOpen = false;
              Navigator.of(c).pop();
            },
            child: const Text('Cancel'),
          ),
        ],
      ),
    ),
  );

  void closeDialog() {
    if (dialogOpen) {
      dialogOpen = false;
      nav.pop();
    }
  }

  String? error;
  var started = false;
  DateTime? startedAt;
  final deadline = DateTime.now().add(const Duration(minutes: 12));

  // The server says "ready" from what it saw earlier. If it then finds the build gone, it is started again once.
  Future<bool> start(String why) async {
    started = true;
    startedAt = DateTime.now();
    status.value = why;
    final failure = await store.previewStart(projectId, taskId);
    if (failure != null) {
      error = failure;
      return false;
    }
    return true;
  }

  while (!cancelled && error == null && DateTime.now().isBefore(deadline)) {
    final TaskDetail d;
    try {
      d = await store.api.task(projectId, taskId);
    } on ApiError catch (e) {
      error = e.message;
      break;
    }
    final p = d.pr?.preview;
    if (p?.status == 'ready') {
      try {
        await store.api.showPreviewOnPc(projectId, taskId);
        if (cancelled) return;
        closeDialog();
        await nav.push(MaterialPageRoute<void>(builder: (_) => ScreenScreen(store: store, startWithControl: true)));
        return;
      } on ApiError catch (e) {
        if (started) {
          error = e.message;
          break;
        }
        if (!await start('The build stopped running. Starting it again')) break;
      }
    } else if (p?.status == 'building') {
      status.value = p?.message ?? 'Building on your computer';
    } else if (!started) {
      if (!await start('Starting the build on your computer')) break;
    } else if (p?.status == 'failed' && DateTime.now().difference(startedAt!) > const Duration(seconds: 8)) {
      error = 'The build failed: ${p?.message ?? 'no reason recorded'}';
      break;
    }
    await Future<void>.delayed(const Duration(seconds: 3));
  }

  if (cancelled) return;
  closeDialog();
  if (error == null && DateTime.now().isAfter(deadline)) error = 'The build is taking too long. Try again in a few minutes.';
  if (error != null) {
    messenger.hideCurrentSnackBar();
    messenger.showSnackBar(SnackBar(content: Text(error!), duration: const Duration(seconds: 8)));
  }
}
