import 'package:flutter_local_notifications/flutter_local_notifications.dart';

import 'models.dart';
import 'update.dart';

/// Shows an event as a phone notification. Used by the background service, so it works with the app closed.
class Notifier {
  static final FlutterLocalNotificationsPlugin _plugin = FlutterLocalNotificationsPlugin();
  static bool _ready = false;

  /// Called with "projectId|taskId" when you tap a notification, in the app (not the background service).
  static void Function(String payload)? onTap;

  /// The notification that opened the app from closed, if any.
  static Future<String?> launchPayload() async {
    final details = await _plugin.getNotificationAppLaunchDetails();
    return details?.didNotificationLaunchApp == true ? details?.notificationResponse?.payload : null;
  }

  static const _updates = AndroidNotificationChannel('assistant_updates', 'Task updates', description: 'New tasks, work started, pull requests, merges', importance: Importance.defaultImportance);
  static const _alerts = AndroidNotificationChannel('assistant_alerts', 'Needs attention', description: 'Blocked, failed, Claude disconnected', importance: Importance.high);

  // The always-on "watching" notice of the background service. It must exist before the service starts, or Android kills the app.
  static const _watch = AndroidNotificationChannel('assistant_watch', 'Watching', description: 'Keeps the app listening for updates', importance: Importance.low);

  static Future<void> init() async {
    if (_ready) return;
    await _plugin.initialize(
      settings: const InitializationSettings(android: AndroidInitializationSettings('@mipmap/ic_launcher')),
      onDidReceiveNotificationResponse: (r) {
        final payload = r.payload;
        if (payload != null) onTap?.call(payload);
      },
    );
    final android = _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>();
    await android?.createNotificationChannel(_updates);
    await android?.createNotificationChannel(_alerts);
    await android?.createNotificationChannel(_watch);
    _ready = true;
  }

  static Future<void> askPermission() async {
    await _plugin.resolvePlatformSpecificImplementation<AndroidFlutterLocalNotificationsPlugin>()?.requestNotificationsPermission();
  }

  /// "Update ready": the new build is already downloaded. Tapping opens the app, which offers the install.
  static Future<void> showUpdate(AppRelease release) async {
    await init();
    await _plugin.show(
      id: 900000 + release.build,
      title: 'Assistant update ready',
      body: 'Build ${release.build} is downloaded. Tap to install.${release.notes.isEmpty ? '' : ' ${release.notes.first}'}',
      payload: 'update',
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(_alerts.id, _alerts.name, channelDescription: _alerts.description, importance: _alerts.importance, priority: Priority.high, styleInformation: const BigTextStyleInformation('')),
      ),
    );
  }

  static Future<void> show(AppEvent e) async {
    await init();
    final channel = e.urgent ? _alerts : _updates;
    await _plugin.show(
      id: e.id,
      title: e.title,
      body: e.body.isEmpty ? null : e.body,
      payload: e.projectId != null && e.taskId != null ? '${e.projectId}|${e.taskId}' : null,
      notificationDetails: NotificationDetails(
        android: AndroidNotificationDetails(
          channel.id,
          channel.name,
          channelDescription: channel.description,
          importance: channel.importance,
          priority: e.urgent ? Priority.high : Priority.defaultPriority,
          styleInformation: BigTextStyleInformation(e.body),
        ),
      ),
    );
  }
}
