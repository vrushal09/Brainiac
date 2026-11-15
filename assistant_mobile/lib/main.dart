import 'package:android_intent_plus/android_intent.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'api.dart';
import 'background.dart';
import 'config.dart';
import 'menu.dart';
import 'notifier.dart';
import 'screens/activity_screen.dart';
import 'screens/chat_screen.dart';
import 'screens/projects_screen.dart';
import 'screens/screen_screen.dart';
import 'screens/working_screen.dart';
import 'store.dart';
import 'theme.dart';
import 'update.dart';
import 'update_ui.dart';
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
  int _tab = 0;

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
    super.dispose();
  }

  void _openChat(String payload) {
    if (payload == 'update') {
      if (mounted) showUpdateSheet(context, _update);
      return;
    }
    final parts = payload.split('|');
    if (parts.length != 2 || !mounted) return;
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ChatScreen(store: _store, projectId: parts[0], taskId: parts[1], title: 'Chat')));
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    const titles = ['Projects', 'Working', 'Activity'];
    return Scaffold(
      appBar: PreferredSize(
        preferredSize: const Size.fromHeight(56),
        child: Container(
          decoration: BoxDecoration(color: t.bg, border: Border(bottom: BorderSide(color: t.border))),
          child: SafeArea(
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: Row(children: [
                ClipRRect(borderRadius: BorderRadius.circular(6), child: Image.asset('assets/icon.png', width: 28, height: 28)),
                const SizedBox(width: 10),
                Text(titles[_tab], style: GoogleFonts.poppins(fontSize: 18, fontWeight: FontWeight.w600)),
                const Spacer(),
                if (_tab == 0 && !_store.disconnected) IconButton(icon: const Icon(Icons.add, size: 22), tooltip: 'New project', onPressed: () => showProjectForm(context, _store)),
                ListenableBuilder(
                  listenable: _store,
                  builder: (context, _) => AppMenu(
                    icon: _store.disconnected ? Icons.link_off : Icons.link,
                    tooltip: _store.disconnected ? 'Disconnected' : 'Connected',
                    header: 'App build $kBuildVersion${kBuildCommit.isEmpty ? '' : ' ($kBuildCommit)'}${_store.webVersion == null ? '' : '  ·  Computer ${_store.webVersion}'}',
                    items: [
                      MenuAction('PC screen', Icons.desktop_windows_outlined, () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScreenScreen(store: _store))), subtitle: 'See and control your computer'),
                      const MenuAction.divider(),
                      if (_store.disconnected) MenuAction('Connect', Icons.link, () => _store.setConnected(true)) else MenuAction('Disconnect', Icons.link_off, () => _store.setConnected(false), subtitle: 'Stop looking for the computer', destructive: true),
                    ],
                  ),
                ),
              ]),
            ),
          ),
        ),
      ),
      body: Column(children: [
        UpdateBanner(controller: _update),
        ListenableBuilder(listenable: _store, builder: (context, _) => _ClaudeBanner(store: _store)),
        Expanded(
          child: ListenableBuilder(
            listenable: _store,
            builder: (context, _) => _store.disconnected
                ? Center(
                    child: Column(mainAxisSize: MainAxisSize.min, children: [
                      Text('Disconnected', style: GoogleFonts.poppins(fontSize: 16, fontWeight: FontWeight.w600)),
                      const SizedBox(height: 4),
                      Text('Not looking for your computer. No notifications.', style: GoogleFonts.poppins(fontSize: 13, color: t.text4)),
                      const SizedBox(height: 16),
                      FilledButton(onPressed: () => _store.setConnected(true), child: const Text('Connect')),
                    ]),
                  )
                : IndexedStack(index: _tab, children: [ProjectsScreen(store: _store), WorkingScreen(store: _store), ActivityScreen(api: _api)]),
          ),
        ),
      ]),
      bottomNavigationBar: ListenableBuilder(
        listenable: _store,
        builder: (context, _) {
          final working = _store.working.length;
          final needsYou = _store.needsYouTotal;
          Widget bolt(IconData icon) => Badge(isLabelVisible: working > 0, backgroundColor: needsYou > 0 ? brandOrange : brandViolet, textColor: needsYou > 0 ? Colors.black : Colors.white, label: Text(needsYou > 0 ? '$needsYou' : '$working'), child: Icon(icon));
          return NavigationBar(
            selectedIndex: _tab,
            onDestinationSelected: (i) => setState(() => _tab = i),
            destinations: [
              const NavigationDestination(icon: Icon(Icons.folder_outlined), selectedIcon: Icon(Icons.folder), label: 'Projects'),
              NavigationDestination(icon: bolt(Icons.bolt_outlined), selectedIcon: bolt(Icons.bolt), label: 'Working'),
              const NavigationDestination(icon: Icon(Icons.notifications_none), selectedIcon: Icon(Icons.notifications), label: 'Activity'),
            ],
          );
        },
      ),
    );
  }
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
      margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
      decoration: BoxDecoration(color: t.errorBg, borderRadius: BorderRadius.circular(10), border: Border.all(color: t.errorBorder)),
      child: Row(children: [
        Icon(Icons.link_off, size: 16, color: t.errorText),
        const SizedBox(width: 8),
        Expanded(child: Text(signedOut ? 'Claude is signed out' : 'Claude disconnected', style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
        OutlinedButton(
          onPressed: () async {
            final failure = await store.reconnectClaude(login: signedOut);
            if (context.mounted && failure != null) toast(context, failure);
          },
          child: Text(signedOut ? 'Sign in again' : 'Reconnect'),
        ),
      ]),
    );
  }
}
