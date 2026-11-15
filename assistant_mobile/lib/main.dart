import 'package:android_intent_plus/android_intent.dart';
import 'package:flutter/material.dart';

import 'api.dart';
import 'background.dart';
import 'config.dart';
import 'notifier.dart';
import 'screens/app_settings_screen.dart';
import 'screens/projects_screen.dart';
import 'screens/screen_screen.dart';
import 'screens/task_screen.dart';
import 'screens/today_screen.dart';
import 'store.dart';
import 'theme.dart';
import 'update.dart';
import 'update_ui.dart';
import 'ui.dart';
import 'widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (isConfigured) {
    await Notifier.init();
    await Notifier.askPermission();
    // Asks Android not to put the connection to sleep (one system prompt, only if not already allowed).
    await const AndroidIntent(action: 'android.settings.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS', data: 'package:com.assistant.assistant_mobile').launch().catchError((_) {});
    await startWatching();
  }
  runApp(const AssistantApp());
}

class AssistantApp extends StatelessWidget {
  const AssistantApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Assistant',
      theme: buildTheme(Brightness.light),
      darkTheme: buildTheme(Brightness.dark),
      themeMode: ThemeMode.system,
      home: isConfigured ? const Home() : const _NotConfigured(),
    );
  }
}

class _NotConfigured extends StatelessWidget {
  const _NotConfigured();

  @override
  Widget build(BuildContext context) => const Scaffold(
        body: Center(
          child: Padding(
            padding: EdgeInsets.all(32),
            child: Text('This build has no token for the Assistant. Build it with assistant_extra\\build_phone_app.ps1 on the computer.', textAlign: TextAlign.center),
          ),
        ),
      );
}

class Home extends StatefulWidget {
  const Home({super.key});

  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  final Api _api = Api();
  late final AppStore _store = AppStore(_api)..start();
  late final UpdateController _update = UpdateController(_api)..start();
  final ValueNotifier<int> _tab = ValueNotifier(0);
  // One navigator per tab: switching tabs never closes the pages you opened in another one.
  final List<GlobalKey<NavigatorState>> _navs = List.generate(3, (_) => GlobalKey<NavigatorState>());
  final ValueNotifier<bool> _backInside = ValueNotifier(false); // the back button has something to go back to in the app

  @override
  void initState() {
    super.initState();
    // Tapping a notification opens that task's chat (where Claude may be waiting for your answer).
    Notifier.onTap = _openChat;
    Notifier.launchPayload().then((payload) {
      if (payload != null) _openChat(payload);
    });
    // The first time the app opens after an update: what changed, with the build numbers.
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      final news = await UpdateService.whatsNew(_api);
      if (news != null && mounted) await showWhatsNew(context, news);
    });
  }

  @override
  void dispose() {
    _store.dispose();
    _update.dispose();
    _tab.dispose();
    _backInside.dispose();
    super.dispose();
  }

  void _openChat(String payload) {
    if (payload == 'update') {
      if (mounted) showUpdateSheet(context, _update);
      return;
    }
    final parts = payload.split('|');
    if (parts.length != 2 || !mounted) return;
    openChat(context, _store, parts[0], parts[1], 'Chat');
  }

  void _syncBack() {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _backInside.value = _tab.value != 0 || (_navs[_tab.value].currentState?.canPop() ?? false);
    });
  }

  void _openSettings() {
    _navs[0].currentState?.push(MaterialPageRoute<void>(builder: (_) => AppSettingsScreen(store: _store, onCheckUpdates: () => showUpdateSheet(context, _update))));
  }

  // Tapping another tab just shows it. Tapping the tab you are already on takes it back to its first page.
  void _goTo(int i) {
    if (i == _tab.value) {
      _navs[i].currentState?.popUntil((r) => r.isFirst);
    } else {
      _tab.value = i;
    }
    _syncBack();
  }

  Widget _tabNavigator(int i, Widget root) => Navigator(
        key: _navs[i],
        observers: [_BackObserver(_syncBack)],
        onGenerateRoute: (_) => MaterialPageRoute<void>(builder: (_) => root),
      );

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final keyboard = MediaQuery.viewInsetsOf(context).bottom > 0;
    return Scaffold(
      backgroundColor: t.bg,
      resizeToAvoidBottomInset: false,
      body: Column(children: [
        Expanded(
          child: ListenableBuilder(
            listenable: _store,
            builder: (context, _) => _store.disconnected
                ? Center(
                    child: Padding(
                      padding: const EdgeInsets.all(32),
                      child: Column(mainAxisSize: MainAxisSize.min, children: [
                        Text('Disconnected', style: ts(32, w: FontWeight.w600, c: t.text, ls: -0.05)),
                        const SizedBox(height: 8),
                        Text('Not looking for your computer. No notifications.', textAlign: TextAlign.center, style: ts(16, c: t.text4, ls: 0)),
                        const SizedBox(height: 24),
                        BigButton(label: 'Connect', icon: Icons.link, onTap: () => _store.setConnected(true)),
                      ]),
                    ),
                  )
                : ValueListenableBuilder<bool>(
                    valueListenable: _backInside,
                    builder: (context, inside, _) => NavigatorPopHandler(
                      enabled: inside,
                      onPopWithResult: (_) {
                        final nav = _navs[_tab.value].currentState;
                        if (nav != null && nav.canPop()) {
                          nav.pop();
                        } else if (_tab.value != 0) {
                          _tab.value = 0;
                        }
                        _syncBack();
                      },
                      child: ValueListenableBuilder<int>(
                        valueListenable: _tab,
                        builder: (context, tab, _) => IndexedStack(index: tab, children: [
                          _tabNavigator(0, TodayScreen(store: _store, onSettings: _openSettings)),
                          _tabNavigator(1, ProjectsScreen(store: _store)),
                          _tabNavigator(2, ScreenScreen(store: _store, embedded: true)),
                        ]),
                      ),
                    ),
                  ),
          ),
        ),
        UpdateBanner(controller: _update),
        ListenableBuilder(listenable: _store, builder: (context, _) => _ClaudeBanner(store: _store)),
        if (!keyboard && !_store.disconnected)
          ListenableBuilder(
            listenable: Listenable.merge([_store, _tab]),
            builder: (context, _) => NavPill(index: _tab.value, onTap: _goTo, badge: _store.needsYouTotal),
          ),
      ]),
    );
  }
}

/// Tells the shell when a tab's pages change, so the back button knows whether to go back or leave the app.
class _BackObserver extends NavigatorObserver {
  _BackObserver(this.changed);
  final VoidCallback changed;

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) => changed();
  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) => changed();
  @override
  void didRemove(Route<dynamic> route, Route<dynamic>? previousRoute) => changed();
}

class _ClaudeBanner extends StatelessWidget {
  const _ClaudeBanner({required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final claude = store.claude;
    if (claude == null || claude.ok) return const SizedBox.shrink();
    final signedOut = claude.fix == 'login';
    final t = Tok.of(context);
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
      padding: const EdgeInsets.fromLTRB(14, 8, 8, 8),
      decoration: BoxDecoration(color: t.errorBg, borderRadius: BorderRadius.circular(16), border: Border.all(color: t.errorBorder)),
      child: Row(children: [
        Icon(Icons.link_off, size: 18, color: t.errorText),
        const SizedBox(width: 10),
        Expanded(child: Text(signedOut ? 'Claude is signed out' : 'Claude disconnected', style: ts(14, w: FontWeight.w600, c: t.errorText, ls: 0))),
        RowButton(signedOut ? 'Sign in again' : 'Reconnect', color: brandOrange, onTap: () async {
          final failure = await store.reconnectClaude(login: signedOut);
          if (context.mounted && failure != null) toast(context, failure);
        }),
      ]),
    );
  }
}
