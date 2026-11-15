import 'dart:async';
import 'dart:io';

import 'package:android_intent_plus/android_intent.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/widgets.dart';
import 'package:open_filex/open_filex.dart';
import 'package:path_provider/path_provider.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'api.dart';
import 'config.dart';
import 'notifier.dart';

/// One published build of the app, as the computer lists it (assistant_web/features/mobile/app_updates.ts).
class AppRelease {
  AppRelease({required this.build, required this.version, required this.commit, required this.builtAt, required this.notes, required this.size, required this.sha256});
  final int build;
  final String version;
  final String commit;
  final DateTime? builtAt;
  final List<String> notes;
  final int size;
  final String sha256;

  factory AppRelease.fromJson(Map<String, dynamic> j) => AppRelease(
        build: (j['build'] as num).toInt(),
        version: j['version'] as String? ?? '',
        commit: j['commit'] as String? ?? '',
        builtAt: DateTime.tryParse(j['built_at'] as String? ?? '')?.toLocal(),
        notes: [for (final n in (j['notes'] as List? ?? const [])) n.toString()],
        size: (j['size'] as num?)?.toInt() ?? 0,
        sha256: j['sha256'] as String? ?? '',
      );
}

const _readyKey = 'update_ready_build';
const _notifiedKey = 'update_notified_build';
const _seenKey = 'update_last_seen_build';
const _dismissedKey = 'update_dismissed_build';

/// The parts of updating that also run in the background service: look for a newer build, download it while the app is
/// closed, and tell you it is ready. Android always asks you to confirm the install itself, so that last tap is yours.
class UpdateService {
  static Future<File> _file() async => File('${(await getTemporaryDirectory()).path}/assistant_update.apk');

  /// The published builds, newest first. Empty when none is published yet.
  static Future<List<AppRelease>> releases(Api api) => api.appReleases();

  static AppRelease? newer(List<AppRelease> all) => all.isNotEmpty && all.first.build > kBuildNumber ? all.first : null;

  /// Downloads and checks the APK. Returns the file, or throws. [onProgress] gets 0..1.
  static Future<File> download(Api api, AppRelease release, {void Function(double)? onProgress}) async {
    final file = await _file();
    final temp = File('${file.path}.part');
    // The tunnel to the computer can drop in the middle of a big file (or the computer's address can change). Keep what has
    // arrived and ask for the rest, a few times, before giving up.
    final total = release.size;
    if (await temp.exists() && total > 0 && await temp.length() > total) await temp.delete();
    Object? lastError;
    for (var attempt = 0; attempt < 12; attempt++) {
      var got = await temp.exists() ? await temp.length() : 0;
      if (total > 0 && got >= total) break;
      IOSink? sink;
      try {
        final response = await api.openApk(from: got);
        if (response.statusCode == 200 && got > 0) got = 0; // the computer sent the whole file again
        sink = temp.openWrite(mode: got == 0 ? FileMode.write : FileMode.append);
        await for (final chunk in response.stream) {
          sink.add(chunk);
          got += chunk.length;
          if (total > 0) onProgress?.call((got / total).clamp(0, 1).toDouble());
        }
        await sink.close();
        sink = null;
        if (total <= 0 || got >= total) break;
      } catch (e) {
        lastError = e;
        try {
          await sink?.close();
        } catch (_) {}
        await Future<void>.delayed(const Duration(seconds: 2));
      }
    }
    if (total > 0 && (!await temp.exists() || await temp.length() < total)) throw lastError is ApiError ? lastError : ApiError('The download keeps stopping. Check the connection and try again.');
    if (release.sha256.isNotEmpty) {
      final digest = await sha256.bind(temp.openRead()).first;
      if (digest.toString() != release.sha256) {
        await temp.delete();
        throw ApiError('The download was damaged. Try again.');
      }
    }
    if (await file.exists()) await file.delete();
    await temp.rename(file.path);
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_readyKey, release.build);
    return file;
  }

  /// The downloaded APK for [release], when it is already on the phone.
  static Future<File?> ready(AppRelease release) async {
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    final file = await _file();
    return prefs.getInt(_readyKey) == release.build && await file.exists() ? file : null;
  }

  /// Opens Android's installer. The first time, Android asks you to allow installs from this app.
  static Future<String?> install(File file) async {
    final result = await OpenFilex.open(file.path, type: 'application/vnd.android.package-archive');
    if (result.type == ResultType.done) return null;
    await const AndroidIntent(action: 'android.settings.MANAGE_UNKNOWN_APP_SOURCES', data: 'package:com.assistant.assistant_mobile').launch().catchError((_) {});
    return 'Allow installs from Assistant in the settings that opened, then press Update again.';
  }

  /// Called every few minutes by the background service. Downloads a new build once and posts one notification.
  static Future<void> backgroundCheck(Api api) async {
    final release = newer(await releases(api));
    if (release == null) return;
    final prefs = await SharedPreferences.getInstance();
    await prefs.reload();
    if (prefs.getInt(_notifiedKey) == release.build) return;
    if (await ready(release) == null) await download(api, release);
    await prefs.setInt(_notifiedKey, release.build);
    await Notifier.showUpdate(release);
  }

  /// The builds you have just been updated across, newest first, the first time the app opens on a new build.
  /// Null on a first install or when nothing changed.
  static Future<List<AppRelease>?> whatsNew(Api api) async {
    if (kBuildNumber <= 0) return null;
    final prefs = await SharedPreferences.getInstance();
    final seen = prefs.getInt(_seenKey);
    await prefs.setInt(_seenKey, kBuildNumber);
    final file = await _file();
    if (await file.exists() && (prefs.getInt(_readyKey) ?? 0) <= kBuildNumber) {
      try {
        await file.delete(); // installed: free the space
      } catch (_) {}
    }
    if (seen == null || seen >= kBuildNumber) return null;
    try {
      final done = (await releases(api)).where((r) => r.build > seen && r.build <= kBuildNumber).toList();
      return done.isEmpty ? null : done;
    } catch (_) {
      return null;
    }
  }
}

enum UpdatePhase { none, available, downloading, ready, failed }

/// What the open app shows about updates: a banner when a newer build exists, and the progress while it downloads.
class UpdateController extends ChangeNotifier with WidgetsBindingObserver {
  UpdateController(this.api);
  final Api api;

  UpdatePhase phase = UpdatePhase.none;
  List<AppRelease> pending = const []; // newer than this build, newest first
  AppRelease? newest; // the newest published build, whether or not it is already installed
  bool checking = false;
  bool checked = false; // a check has finished at least once
  int dismissedBuild = 0; // the banner was closed for this build
  double progress = 0;
  String? error;
  Timer? _timer;
  bool _busy = false;

  AppRelease? get latest => pending.isEmpty ? null : pending.first;

  /// The banner shows for a newer build you have not closed it for.
  bool get bannerVisible => latest != null && latest!.build != dismissedBuild;

  Future<void> dismiss() async {
    final release = latest;
    if (release == null) return;
    dismissedBuild = release.build;
    notifyListeners();
    final prefs = await SharedPreferences.getInstance();
    await prefs.setInt(_dismissedKey, release.build);
  }

  void start() {
    WidgetsBinding.instance.addObserver(this);
    SharedPreferences.getInstance().then((prefs) {
      dismissedBuild = prefs.getInt(_dismissedKey) ?? 0;
      notifyListeners();
    });
    check();
    _timer = Timer.periodic(const Duration(minutes: 2), (_) => check());
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) check();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _timer?.cancel();
    super.dispose();
  }

  Future<void> check() async {
    if (_busy || phase == UpdatePhase.downloading) return;
    checking = true;
    notifyListeners();
    try {
      final all = await UpdateService.releases(api);
      final newer = UpdateService.newer(all);
      newest = all.isEmpty ? null : all.first;
      pending = newer == null ? const [] : all.where((r) => r.build > kBuildNumber).toList();
      phase = newer == null ? UpdatePhase.none : (await UpdateService.ready(newer) != null ? UpdatePhase.ready : UpdatePhase.available);
      checked = true;
    } catch (_) {
      // not reachable right now: the connection banner already says so
    }
    checking = false;
    notifyListeners();
  }

  /// Downloads when needed, then opens the installer.
  Future<void> update() async {
    final release = latest;
    if (release == null || _busy) return;
    _busy = true;
    error = null;
    try {
      var file = await UpdateService.ready(release);
      if (file == null) {
        phase = UpdatePhase.downloading;
        progress = 0;
        notifyListeners();
        file = await UpdateService.download(api, release, onProgress: (p) {
          progress = p;
          notifyListeners();
        });
      }
      phase = UpdatePhase.ready;
      progress = 1;
      notifyListeners();
      final problem = await UpdateService.install(file);
      if (problem != null) error = problem;
    } on ApiError catch (e) {
      phase = UpdatePhase.failed;
      error = e.message;
    } catch (_) {
      phase = UpdatePhase.failed;
      error = 'Could not download the update. Is the computer on?';
    } finally {
      _busy = false;
      notifyListeners();
    }
  }
}
