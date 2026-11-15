import 'package:flutter/material.dart';

import '../config.dart';
import '../store.dart';
import '../ui.dart';
import '../widgets.dart';

/// The few things that belong to the whole app: the link to your computer, Claude's sign-in, and updates.
class AppSettingsScreen extends StatelessWidget {
  const AppSettingsScreen({super.key, required this.store, this.onCheckUpdates});
  final AppStore store;
  final VoidCallback? onCheckUpdates;

  @override
  Widget build(BuildContext context) {
    return PageFrame(
      header: const AppHeader(back: true, pill: 'Settings'),
      body: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final claude = store.claude;
          final signedOut = claude?.fix == 'login';
          return ListView(children: [
            Rows(children: [
              PlainRow(top: false, icon: Icons.link, title: 'Connected to my computer', subtitle: store.disconnected ? 'Off: not looking, no notifications' : 'On', switchValue: !store.disconnected, onSwitch: (v) => store.setConnected(v)),
              PlainRow(
                icon: Icons.auto_awesome,
                title: 'Claude',
                subtitle: claude == null || claude.ok ? 'Connected' : (signedOut ? 'Signed out. Tap to sign in again' : 'Disconnected. Tap to reconnect'),
                chevron: claude != null && !claude.ok,
                onTap: claude == null || claude.ok
                    ? null
                    : () async {
                        final failure = await store.reconnectClaude(login: signedOut);
                        if (context.mounted && failure != null) toast(context, failure);
                      },
              ),
              if (onCheckUpdates != null) PlainRow(icon: Icons.system_update_alt, title: 'App updates', subtitle: 'Build $kBuildVersion${kBuildCommit.isEmpty ? '' : ' ($kBuildCommit)'}${store.webVersion == null ? '' : ' · Computer ${store.webVersion}'}', onTap: onCheckUpdates),
            ]),
          ]);
        },
      ),
    );
  }
}
