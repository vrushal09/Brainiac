import 'dart:async';
import 'dart:ui';

import 'package:flutter_background_service/flutter_background_service.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'config.dart';
import 'notifier.dart';
import 'update.dart';

const _lastEventKey = 'last_event_id';
const disconnectedKey = 'disconnected';
const _watchChannel = 'assistant_watch';

/// Whether you chose Disconnect. The only thing that stops the app from looking for your computer.
Future<bool> isDisconnected() async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.reload();
  return prefs.getBool(disconnectedKey) ?? false;
}

Future<void> setDisconnected(bool value) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setBool(disconnectedKey, value);
  final service = FlutterBackgroundService();
  if (value) {
    service.invoke('stopService');
  } else {
    await startWatching();
  }
}

/// Starts the watcher that keeps running with the app closed (an Android foreground service). It asks the computer
/// for new events and turns each into a notification. It starts again after the phone restarts, and keeps trying
/// to reach the computer until you press Disconnect.
Future<void> startWatching() async {
  if (!isConfigured || await isDisconnected()) return;
  final service = FlutterBackgroundService();
  await service.configure(
    androidConfiguration: AndroidConfiguration(
      onStart: onServiceStart,
      autoStart: true,
      autoStartOnBoot: true,
      isForegroundMode: true,
      notificationChannelId: _watchChannel,
      initialNotificationTitle: 'Assistant',
      initialNotificationContent: 'Connected to your computer',
      foregroundServiceNotificationId: 4242,
      foregroundServiceTypes: [AndroidForegroundType.dataSync],
    ),
    iosConfiguration: IosConfiguration(),
  );
  if (!await service.isRunning()) await service.startService();
}

@pragma('vm:entry-point')
Future<void> onServiceStart(ServiceInstance service) async {
  DartPluginRegistrant.ensureInitialized();
  var stop = false;
  service.on('stopService').listen((_) {
    stop = true;
    service.stopSelf();
  });
  await Notifier.init();
  final prefs = await SharedPreferences.getInstance();
  final api = Api();
  var since = prefs.getInt(_lastEventKey) ?? -1;
  var backoff = const Duration(seconds: 2);
  var nextUpdateCheck = DateTime.now();

  // Old events from before the app was installed are not replayed: the first run starts from "now".
  while (!stop) {
    if (await isDisconnected()) {
      service.stopSelf();
      return;
    }
    try {
      if (since < 0) {
        since = (await api.events(0)).lastId;
        await prefs.setInt(_lastEventKey, since);
      }
      // With the app closed, a new build is downloaded here and announced once. Never lets a failed check disturb the events.
      if (DateTime.now().isAfter(nextUpdateCheck)) {
        nextUpdateCheck = DateTime.now().add(const Duration(minutes: 10));
        try {
          await UpdateService.backgroundCheck(api);
        } catch (_) {}
      }
      final batch = await api.events(since, wait: 25);
      for (final e in batch.events) {
        await Notifier.show(e);
        since = e.id;
        await prefs.setInt(_lastEventKey, since);
      }
      backoff = const Duration(seconds: 2);
    } catch (_) {
      // computer off, no signal or a new tunnel address: wait, then look again with a growing pause (never longer than a minute)
      await Future<void>.delayed(backoff);
      if (backoff < const Duration(minutes: 1)) backoff *= 2;
    }
  }
}
