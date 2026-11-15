import 'package:flutter/material.dart';

import 'config.dart';
import 'theme.dart';
import 'ui.dart';
import 'update.dart';

String _megabytes(int bytes) => bytes <= 0 ? '' : '${(bytes / 1048576).toStringAsFixed(0)} MB';

/// The update page covers the whole screen, from the banner or from Settings.
Future<void> openUpdatePage(BuildContext context, UpdateController controller) => Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(builder: (_) => UpdateScreen(controller: controller)));

/// A quiet line above the tab bar when a newer build is published. It opens the update page, and the X closes it for that build.
class UpdateBanner extends StatelessWidget {
  const UpdateBanner({super.key, required this.controller});
  final UpdateController controller;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        if (!controller.bannerVisible) return const SizedBox.shrink();
        final release = controller.latest!;
        final ready = controller.phase == UpdatePhase.ready;
        return Container(
          margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          padding: const EdgeInsets.fromLTRB(16, 6, 4, 6),
          decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(18)),
          child: Row(children: [
            Expanded(
              child: GestureDetector(
                onTap: () => openUpdatePage(context, controller),
                behavior: HitTestBehavior.opaque,
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(ready ? 'Update downloaded' : 'New update', style: ts(15, w: FontWeight.w600, c: t.text)),
                  Text('Build ${release.build}', style: ts(13, c: t.text4, ls: 0)),
                ]),
              ),
            ),
            RowButton(ready ? 'Install' : 'Update', onTap: () => openUpdatePage(context, controller)),
            IconButton(icon: Icon(Icons.close, size: 20, color: t.text4), tooltip: 'Not now', onPressed: controller.dismiss),
          ]),
        );
      },
    );
  }
}

/// The update page: where this build stands, and what the latest update changed. Nothing else.
class UpdateScreen extends StatelessWidget {
  const UpdateScreen({super.key, required this.controller});
  final UpdateController controller;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final newer = controller.latest; // a build newer than this one, if any
        final shown = newer ?? controller.newest; // else the newest one, which is the one you have
        final phase = controller.phase;
        final downloading = phase == UpdatePhase.downloading;

        // One word for where things stand.
        final (String title, String line) = switch (phase) {
          _ when controller.checking && !controller.checked => ('Checking', 'Looking for updates'),
          UpdatePhase.downloading => ('Downloading ${(controller.progress * 100).round()}%', 'Build ${newer?.build}${newer != null && newer.size > 0 ? ' · ${_megabytes(newer.size)}' : ''}'),
          UpdatePhase.ready => ('Downloaded, not installed', 'Build ${newer?.build} is ready to install'),
          UpdatePhase.failed => ('Update failed', controller.error ?? 'Could not download the update'),
          UpdatePhase.available => ('Update available', 'You have build $kBuildNumber · new build ${newer?.build}${newer != null && newer.size > 0 ? ' · ${_megabytes(newer.size)}' : ''}'),
          _ => controller.checked ? ('You are up to date', 'Installed: build $kBuildNumber') : ('Not checked yet', 'The computer could not be reached'),
        };

        Widget? dock;
        if (downloading) {
          dock = const BigButton(label: 'Downloading', busy: true, onTap: null);
        } else if (phase == UpdatePhase.ready) {
          dock = BigButton(label: 'Install now', icon: Icons.system_update, onTap: controller.update);
        } else if (phase == UpdatePhase.failed) {
          dock = BigButton(label: 'Try again', icon: Icons.refresh, onTap: controller.update);
        } else if (phase == UpdatePhase.available) {
          dock = BigButton(label: 'Update now', icon: Icons.download, onTap: controller.update);
        } else {
          dock = BigButton(label: controller.checking ? 'Checking' : 'Check again', icon: Icons.refresh, busy: controller.checking, onTap: controller.checking ? null : controller.check);
        }

        return PageFrame(
          header: const AppHeader(back: true, pill: 'App updates'),
          dock: Dock(safe: true, child: dock),
          body: ListView(padding: const EdgeInsets.fromLTRB(18, 8, 18, 24), children: [
            Text(title, style: ts(32, w: FontWeight.w600, c: phase == UpdatePhase.failed ? t.errorText : t.text, ls: -0.05, h: 1.1)),
            const SizedBox(height: 8),
            Text(line, style: ts(16, c: t.text4, ls: 0)),
            if (downloading) ...[const SizedBox(height: 16), ThinBar(controller.progress, height: 10, color: t.text)],
            if (shown != null) ...[
              const SizedBox(height: 28),
              Text(newer != null ? 'What is new in build ${shown.build}' : 'Latest update, build ${shown.build}', style: ts(14, w: FontWeight.w600, c: t.text4, ls: 0)),
              if (shown.builtAt != null) Padding(padding: const EdgeInsets.only(top: 2), child: Text('${shown.builtAt!.day}/${shown.builtAt!.month}/${shown.builtAt!.year}', style: ts(13, c: t.text4, ls: 0))),
              const SizedBox(height: 10),
              for (final note in shown.notes) Padding(padding: const EdgeInsets.only(bottom: 10), child: Text(note, style: ts(17, c: t.text, ls: -0.015, h: 1.3))),
            ],
          ]),
        );
      },
    );
  }
}

/// Shown once, the first time the app opens after an update: what the latest update changed.
Future<void> showWhatsNew(BuildContext context, List<AppRelease> releases) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) {
        final t = Tok.of(context);
        final latest = releases.first;
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.7),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.symmetric(horizontal: 18), child: Text('Updated to build ${latest.build}', style: ts(30, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1))),
              const SizedBox(height: 12),
              Flexible(
                child: ListView(shrinkWrap: true, padding: const EdgeInsets.symmetric(horizontal: 18), children: [
                  for (final note in latest.notes) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(note, style: ts(16, c: t.text, ls: -0.01, h: 1.3))),
                ]),
              ),
              Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 12), child: BigButton(label: 'Got it', onTap: () => Navigator.pop(context))),
            ]),
          ),
        );
      },
    );
