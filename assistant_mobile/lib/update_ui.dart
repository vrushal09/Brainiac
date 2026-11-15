import 'dart:math' as math;

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'config.dart';
import 'theme.dart';
import 'update.dart';

String _megabytes(int bytes) => bytes <= 0 ? '' : '${(bytes / 1048576).toStringAsFixed(0)} MB';

/// "New update detected. Please update your app." under the top bar, sliding in when a newer build is published.
class UpdateBanner extends StatelessWidget {
  const UpdateBanner({super.key, required this.controller});
  final UpdateController controller;

  @override
  Widget build(BuildContext context) {
    return ListenableBuilder(
      listenable: controller,
      builder: (context, _) {
        final release = controller.latest;
        final show = release != null;
        final ready = controller.phase == UpdatePhase.ready;
        return AnimatedSize(
          duration: const Duration(milliseconds: 350),
          curve: Curves.easeOutCubic,
          alignment: Alignment.topCenter,
          child: !show
              ? const SizedBox(width: double.infinity)
              : TweenAnimationBuilder<double>(
                  key: ValueKey(release.build),
                  tween: Tween(begin: 0, end: 1),
                  duration: const Duration(milliseconds: 500),
                  curve: Curves.easeOutBack,
                  builder: (context, v, child) => Opacity(opacity: v.clamp(0, 1), child: Transform.translate(offset: Offset(0, (1 - v) * -16), child: child)),
                  child: Container(
                    margin: const EdgeInsets.fromLTRB(16, 12, 16, 0),
                    padding: const EdgeInsets.fromLTRB(12, 10, 8, 10),
                    decoration: BoxDecoration(
                      gradient: const LinearGradient(colors: [brandViolet, Color(0xFF8B5CF6)]),
                      borderRadius: BorderRadius.circular(12),
                    ),
                    child: Row(children: [
                      const _PulseIcon(size: 34),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(ready ? 'Update ready to install' : 'New update detected', style: GoogleFonts.interTight(fontSize: 13, fontWeight: FontWeight.w600, color: Colors.white)),
                          Text('Please update your app · build ${release.build}', style: GoogleFonts.interTight(fontSize: 12, color: Colors.white70)),
                        ]),
                      ),
                      FilledButton(
                        style: FilledButton.styleFrom(backgroundColor: Colors.white, foregroundColor: brandViolet),
                        onPressed: () => showUpdateSheet(context, controller),
                        child: Text(ready ? 'Install' : 'Update'),
                      ),
                    ]),
                  ),
                ),
        );
      },
    );
  }
}

class _PulseIcon extends StatefulWidget {
  const _PulseIcon({required this.size});
  final double size;

  @override
  State<_PulseIcon> createState() => _PulseIconState();
}

class _PulseIconState extends State<_PulseIcon> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(milliseconds: 1400))..repeat();

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return AnimatedBuilder(
      animation: _c,
      builder: (context, _) => SizedBox(
        width: widget.size,
        height: widget.size,
        child: Stack(alignment: Alignment.center, children: [
          Container(
            width: widget.size * (0.6 + 0.4 * _c.value),
            height: widget.size * (0.6 + 0.4 * _c.value),
            decoration: BoxDecoration(shape: BoxShape.circle, color: Colors.white.withValues(alpha: 0.35 * (1 - _c.value))),
          ),
          Container(
            width: widget.size * 0.62,
            height: widget.size * 0.62,
            decoration: const BoxDecoration(shape: BoxShape.circle, color: Colors.white24),
            child: Transform.translate(offset: Offset(0, -2 * math.sin(_c.value * 2 * math.pi)), child: Icon(Icons.arrow_upward_rounded, size: widget.size * 0.4, color: Colors.white)),
          ),
        ]),
      ),
    );
  }
}

Future<void> showUpdateSheet(BuildContext context, UpdateController controller) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (_) => _UpdateSheet(controller: controller),
    );

/// The update window: a progress ring with the percentage, then the list of what changed in each build.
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
          return Padding(padding: const EdgeInsets.all(32), child: Text('You are up to date.', textAlign: TextAlign.center, style: GoogleFonts.interTight(fontSize: 15)));
        }
        final phase = controller.phase;
        final downloading = phase == UpdatePhase.downloading;
        final label = switch (phase) {
          UpdatePhase.downloading => 'Downloading ${(controller.progress * 100).round()}%',
          UpdatePhase.ready => 'Ready to install',
          UpdatePhase.failed => 'Update failed',
          _ => 'Build ${release.build} is ready',
        };
        return SafeArea(
          child: ConstrainedBox(
            constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.85),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              _Ring(progress: downloading ? controller.progress : (phase == UpdatePhase.ready ? 1 : null), failed: phase == UpdatePhase.failed),
              const SizedBox(height: 12),
              Text(label, style: GoogleFonts.interTight(fontSize: 18, fontWeight: FontWeight.w600)),
              const SizedBox(height: 2),
              Text('You have build $kBuildNumber · new version ${release.version}${release.size > 0 ? ' · ${_megabytes(release.size)}' : ''}', style: GoogleFonts.interTight(fontSize: 12, color: t.text4)),
              if (controller.error != null)
                Padding(padding: const EdgeInsets.fromLTRB(24, 10, 24, 0), child: Text(controller.error!, textAlign: TextAlign.center, style: GoogleFonts.interTight(fontSize: 12, color: t.errorText))),
              const SizedBox(height: 14),
              Flexible(child: _Changelog(releases: controller.pending)),
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 8, 20, 12),
                child: SizedBox(
                  width: double.infinity,
                  child: FilledButton.icon(
                    icon: Icon(phase == UpdatePhase.ready ? Icons.system_update : Icons.download_rounded),
                    label: Text(downloading ? 'Downloading...' : (phase == UpdatePhase.ready ? 'Install now' : (phase == UpdatePhase.failed ? 'Try again' : 'Update now'))),
                    onPressed: downloading ? null : controller.update,
                  ),
                ),
              ),
            ]),
          ),
        );
      },
    );
  }
}

class _Ring extends StatelessWidget {
  const _Ring({required this.progress, required this.failed});
  final double? progress; // null: not started
  final bool failed;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return SizedBox(
      width: 96,
      height: 96,
      child: Stack(alignment: Alignment.center, children: [
        const Positioned.fill(child: _Glow()),
        SizedBox(
          width: 84,
          height: 84,
          child: TweenAnimationBuilder<double>(
            tween: Tween(begin: 0, end: progress ?? 0),
            duration: const Duration(milliseconds: 300),
            builder: (context, v, _) => CircularProgressIndicator(value: failed ? 0 : v, strokeWidth: 6, strokeCap: StrokeCap.round, backgroundColor: t.bgTertiary, color: failed ? t.errorText : brandViolet),
          ),
        ),
        Icon(failed ? Icons.error_outline : (progress == 1 ? Icons.check_rounded : Icons.rocket_launch_outlined), size: 34, color: failed ? t.errorText : brandViolet),
      ]),
    );
  }
}

class _Glow extends StatefulWidget {
  const _Glow();

  @override
  State<_Glow> createState() => _GlowState();
}

class _GlowState extends State<_Glow> with SingleTickerProviderStateMixin {
  late final AnimationController _c = AnimationController(vsync: this, duration: const Duration(seconds: 2))..repeat(reverse: true);

  @override
  void dispose() {
    _c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AnimatedBuilder(
        animation: _c,
        builder: (context, _) => Container(decoration: BoxDecoration(shape: BoxShape.circle, boxShadow: [BoxShadow(color: brandViolet.withValues(alpha: 0.10 + 0.18 * _c.value), blurRadius: 18 + 14 * _c.value, spreadRadius: 2 + 4 * _c.value)])),
      );
}

/// Each build with its own number and its changes. The lines slide in one after another.
class _Changelog extends StatelessWidget {
  const _Changelog({required this.releases});
  final List<AppRelease> releases;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    var line = 0;
    return ListView(
      shrinkWrap: true,
      padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
      children: [
        for (final r in releases) ...[
          Padding(
            padding: const EdgeInsets.only(top: 6, bottom: 6),
            child: Row(children: [
              Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2), decoration: BoxDecoration(color: brandViolet.withValues(alpha: 0.14), borderRadius: BorderRadius.circular(20)), child: Text('Build ${r.build}', style: GoogleFonts.interTight(fontSize: 12, fontWeight: FontWeight.w600, color: brandViolet))),
              const SizedBox(width: 8),
              Text(r.version, style: GoogleFonts.interTight(fontSize: 12, color: t.text4)),
              if (r.builtAt != null) Text('  ·  ${r.builtAt!.day}/${r.builtAt!.month}/${r.builtAt!.year}', style: GoogleFonts.interTight(fontSize: 12, color: t.text4)),
            ]),
          ),
          for (final note in r.notes)
            TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: 1),
              duration: Duration(milliseconds: 350 + 60 * (line++).clamp(0, 12)),
              curve: Curves.easeOutCubic,
              builder: (context, v, child) => Opacity(opacity: v, child: Transform.translate(offset: Offset(24 * (1 - v), 0), child: child)),
              child: Padding(
                padding: const EdgeInsets.only(bottom: 4),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Padding(padding: const EdgeInsets.only(top: 7, right: 8), child: Container(width: 5, height: 5, decoration: const BoxDecoration(shape: BoxShape.circle, color: brandMint))),
                  Expanded(child: Text(note, style: GoogleFonts.interTight(fontSize: 13, color: t.text2))),
                ]),
              ),
            ),
        ],
      ],
    );
  }
}

/// Shown once, the first time the app opens after an update: what changed, with the build numbers.
Future<void> showWhatsNew(BuildContext context, List<AppRelease> releases) => showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.8),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            TweenAnimationBuilder<double>(
              tween: Tween(begin: 0, end: 1),
              duration: const Duration(milliseconds: 700),
              curve: Curves.elasticOut,
              builder: (context, v, child) => Transform.scale(scale: v, child: child),
              child: Container(width: 72, height: 72, decoration: const BoxDecoration(shape: BoxShape.circle, color: brandMint), child: const Icon(Icons.check_rounded, size: 44, color: Colors.black)),
            ),
            const SizedBox(height: 12),
            Text('Updated to build ${releases.first.build}', style: GoogleFonts.interTight(fontSize: 18, fontWeight: FontWeight.w600)),
            const SizedBox(height: 2),
            Text("Here is what's new", style: GoogleFonts.interTight(fontSize: 12, color: Tok.of(context).text4)),
            const SizedBox(height: 14),
            Flexible(child: _Changelog(releases: releases)),
            Padding(padding: const EdgeInsets.fromLTRB(20, 8, 20, 12), child: SizedBox(width: double.infinity, child: FilledButton(onPressed: () => Navigator.pop(context), child: const Text('Got it')))),
          ]),
        ),
      ),
    );
