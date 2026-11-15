import 'package:flutter/material.dart';

import 'config.dart';
import 'theme.dart';
import 'ui.dart';
import 'update.dart';

String _megabytes(int bytes) => bytes <= 0 ? '' : '${(bytes / 1048576).toStringAsFixed(0)} MB';

/// A quiet line above the tab bar when a newer build is published: what it is, and one button.
class UpdateBanner extends StatelessWidget {
  const UpdateBanner({super.key, required this.controller});
  final UpdateController controller;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final release = controller.latest;
        if (release == null) return const SizedBox.shrink();
        final ready = controller.phase == UpdatePhase.ready;
        return Container(
          margin: const EdgeInsets.fromLTRB(16, 8, 16, 0),
          padding: const EdgeInsets.fromLTRB(16, 8, 8, 8),
          decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(18)),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(ready ? 'Update ready to install' : 'New update', style: ts(15, w: FontWeight.w600, c: t.text)),
                Text('Build ${release.build}', style: ts(13, c: t.text4, ls: 0)),
              ]),
            ),
            RowButton(ready ? 'Install' : 'Update', onTap: () => showUpdateSheet(context, controller)),
          ]),
        );
      },
    );
  }
}

Future<void> showUpdateSheet(BuildContext context, UpdateController controller) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _UpdateSheet(controller: controller),
    );

/// The update window: what is new, one bar while it downloads, one button.
class _UpdateSheet extends StatelessWidget {
  const _UpdateSheet({required this.controller});
  final UpdateController controller;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final release = controller.latest;
        if (release == null) {
          return Padding(padding: const EdgeInsets.all(32), child: Text('You are up to date.', textAlign: TextAlign.center, style: ts(17, c: t.text)));
        }
        final phase = controller.phase;
        final downloading = phase == UpdatePhase.downloading;
        final title = switch (phase) {
          UpdatePhase.downloading => 'Downloading ${(controller.progress * 100).round()}%',
          UpdatePhase.ready => 'Ready to install',
          UpdatePhase.failed => 'Update failed',
          _ => 'Build ${release.build} is ready',
        };
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(18, 0, 18, 0),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, style: ts(30, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1)),
                  const SizedBox(height: 6),
                  Text('You have build $kBuildNumber · new version ${release.version}${release.size > 0 ? ' · ${_megabytes(release.size)}' : ''}', style: ts(14, c: t.text4, ls: 0)),
                  if (downloading) ...[const SizedBox(height: 14), ThinBar(controller.progress, height: 8, color: t.text)],
                  if (controller.error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(controller.error!, style: ts(14, c: t.errorText, ls: 0))),
                ]),
              ),
              const SizedBox(height: 10),
              Flexible(child: _Changelog(releases: controller.pending)),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 8, 16, 12),
                child: BigButton(
                  label: downloading ? 'Downloading' : (phase == UpdatePhase.ready ? 'Install now' : (phase == UpdatePhase.failed ? 'Try again' : 'Update now')),
                  busy: downloading,
                  onTap: downloading ? null : controller.update,
                ),
              ),
            ]),
          ),
        );
      },
    );
  }
}

/// Each build with its number and its changes, as plain text.
class _Changelog extends StatelessWidget {
  const _Changelog({required this.releases});
  final List<AppRelease> releases;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListView(
      shrinkWrap: true,
      padding: const EdgeInsets.fromLTRB(18, 0, 18, 8),
      children: [
        for (final r in releases) ...[
          Padding(
            padding: const EdgeInsets.only(top: 14, bottom: 6),
            child: Text('Build ${r.build}${r.builtAt != null ? '  ·  ${r.builtAt!.day}/${r.builtAt!.month}/${r.builtAt!.year}' : ''}', style: ts(14, w: FontWeight.w600, c: t.text4, ls: 0)),
          ),
          for (final note in r.notes) Padding(padding: const EdgeInsets.only(bottom: 6), child: Text(note, style: ts(16, c: t.text, ls: -0.01, h: 1.3))),
        ],
      ],
    );
  }
}

/// Shown once, the first time the app opens after an update: what changed.
Future<void> showWhatsNew(BuildContext context, List<AppRelease> releases) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) {
        final t = Tok.of(context);
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Padding(padding: const EdgeInsets.symmetric(horizontal: 18), child: Text('Updated to build ${releases.first.build}', style: ts(30, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.1))),
              const SizedBox(height: 4),
              Flexible(child: _Changelog(releases: releases)),
              Padding(padding: const EdgeInsets.fromLTRB(16, 8, 16, 12), child: BigButton(label: 'Got it', onTap: () => Navigator.pop(context))),
            ]),
          ),
        );
      },
    );
