import 'dart:async';

import 'package:android_intent_plus/android_intent.dart';
import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import 'screen_screen.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../widgets.dart';

/// A short report of a finished pull request: the result and the test numbers first, the details folded away.
/// Actions: See build (runs it on the computer, opens it here), Email, Share, Download, Slack.
class ReportScreen extends StatefulWidget {
  const ReportScreen({super.key, required this.store, required this.projectId, required this.taskId});
  final AppStore store;
  final String projectId;
  final String taskId;

  @override
  State<ReportScreen> createState() => _ReportScreenState();
}

class _ReportScreenState extends State<ReportScreen> {
  PrReport? _r;
  String? _error;
  Timer? _timer;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 4), (_) {
      if (widget.store.foreground) _load();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final r = await widget.store.api.report(widget.projectId, widget.taskId);
      if (mounted) {
        setState(() {
          _r = r;
          _error = null;
        });
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  String _stamp(DateTime? d) {
    if (d == null) return 'Not recorded';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    final h = d.hour % 12 == 0 ? 12 : d.hour % 12;
    return '${d.day} ${months[d.month - 1]} ${d.year}, $h:${d.minute.toString().padLeft(2, '0')} ${d.hour < 12 ? 'am' : 'pm'}';
  }

  Future<void> _run(Future<void> Function() work, {String? done}) async {
    setState(() => _busy = true);
    try {
      await work();
      if (done != null && mounted) toast(context, done);
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    } catch (_) {
      if (mounted) toast(context, 'Could not do that on this phone.');
    }
    if (mounted) setState(() => _busy = false);
  }

  // The phone's own mail app, with the report as the body. Nothing is sent until you press Send there.
  Future<void> _email() => _run(() async {
        final t = await widget.store.api.reportText(widget.projectId, widget.taskId);
        await AndroidIntent(action: 'android.intent.action.SENDTO', data: 'mailto:', arguments: {'android.intent.extra.SUBJECT': t.subject, 'android.intent.extra.TEXT': t.body}).launch();
      });

  Future<void> _share() => _run(() async {
        final t = await widget.store.api.reportText(widget.projectId, widget.taskId);
        await AndroidIntent(action: 'action_send', type: 'text/plain', arguments: {'android.intent.extra.SUBJECT': t.subject, 'android.intent.extra.TEXT': t.body}).launchChooser('Share report');
      });

  Future<void> _download(String format) => _run(() async {
        final link = await widget.store.api.reportLink(widget.projectId, widget.taskId, format: format);
        await launchUrl(Uri.parse(link), mode: LaunchMode.externalApplication);
      });

  // Opens the build in the computer's browser, then shows the computer's screen here with control on.
  Future<void> _seeBuild() async {
    await _run(() => widget.store.api.showPreviewOnPc(widget.projectId, widget.taskId));
    if (!mounted) return;
    await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ScreenScreen(store: widget.store, startWithControl: true)));
  }

  Future<void> _slack() async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Post to Slack?'),
        content: const Text('The report is posted to the Slack channel set in this project\'s settings.'),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Post'))],
      ),
    );
    if (yes == true) await _run(() => widget.store.api.reportToSlack(widget.projectId, widget.taskId), done: 'Posted to Slack');
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final r = _r;
    return Scaffold(
      appBar: AppBar(title: Text('Report', style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600)), bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border))),
      body: r == null
          ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)) : const CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 32), children: [
              Text(r.title, style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600)),
              const SizedBox(height: 4),
              Text(r.headline, style: GoogleFonts.poppins(fontSize: 13, color: t.text3)),
              const SizedBox(height: 12),
              _tiles(t, r),
              const SizedBox(height: 16),
              _buildAction(context, r),
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 8, children: [
                OutlinedButton.icon(icon: const Icon(Icons.mail_outline, size: 16), label: const Text('Email'), onPressed: _busy ? null : _email),
                OutlinedButton.icon(icon: const Icon(Icons.ios_share, size: 16), label: const Text('Share'), onPressed: _busy ? null : _share),
                OutlinedButton.icon(icon: const Icon(Icons.download, size: 16), label: const Text('Download'), onPressed: _busy ? null : () => _download('html')),
                OutlinedButton.icon(icon: const Icon(Icons.tag, size: 16), label: const Text('Slack'), onPressed: _busy ? null : _slack),
              ]),
              const SizedBox(height: 12),
              Theme(
                data: Theme.of(context).copyWith(dividerColor: t.border),
                child: Column(children: [
                  _section(t, 'What is remaining', open: (r.remaining ?? '').isNotEmpty, child: r.remaining == null ? Text('Not recorded for this pull request.', style: GoogleFonts.poppins(fontSize: 13, color: t.text4)) : r.remaining!.isEmpty ? Text('Nothing. Claude reported nothing left to do.', style: GoogleFonts.poppins(fontSize: 13)) : Text(r.remaining!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
                  _section(t, 'How it was solved', child: r.solution.isEmpty ? Text('No explanation was recorded.', style: GoogleFonts.poppins(fontSize: 13, color: t.text4)) : MarkdownText(r.solution, fontSize: 13)),
                  _section(t, 'The issue', child: r.summary.isEmpty ? Text('No description on the task.', style: GoogleFonts.poppins(fontSize: 13, color: t.text4)) : MarkdownText(r.summary, fontSize: 13)),
                  _section(
                    t,
                    'Assigned to and timeline',
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${r.assignedTo}${r.assignedAt != null ? '  ·  ${_stamp(r.assignedAt)}' : ''}', style: GoogleFonts.poppins(fontSize: 13, fontWeight: FontWeight.w600)),
                      if ((r.why ?? '').isNotEmpty) Text(r.why!, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
                      const SizedBox(height: 6),
                      _line(t, 'Work started', _stamp(r.startedAt)),
                      _line(t, 'PR raised', _stamp(r.raisedAt) + (r.rounds > 1 ? '  (reworked ${r.rounds - 1}x)' : '')),
                      if (r.mergedAt != null) _line(t, 'Merged', _stamp(r.mergedAt)),
                    ]),
                  ),
                  if (r.tests.isNotEmpty || (r.stats?.createdFiles.isNotEmpty ?? false))
                    _section(
                      t,
                      'Tests by suite',
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        for (final x in r.tests) Text('${x.status == 'failed' ? '✗' : x.status == 'passed' ? '✓' : '–'} ${x.name}: ${x.summary}', style: GoogleFonts.poppins(fontSize: 12, color: x.status == 'failed' ? t.errorText : t.text2)),
                        if (r.stats != null && r.stats!.createdFiles.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6), child: Text('New test files (detected): ${r.stats!.createdFiles.join(', ')}', style: GoogleFonts.poppins(fontSize: 11, color: t.text4))),
                      ]),
                    ),
                  if (r.files.isNotEmpty) _section(t, 'Files changed (${r.files.length})', child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final f in r.files) Text(f, style: GoogleFonts.robotoMono(fontSize: 11, color: t.text3))])),
                ]),
              ),
            ]),
    );
  }

  Widget _tiles(Tok t, PrReport r) {
    final s = r.stats;
    final failed = s == null ? 0 : (s.counted ? s.failed : s.suitesFailed);
    Widget tile(String label, String value, {bool bad = false}) => Expanded(
          child: Container(
            margin: const EdgeInsets.only(right: 6),
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 10),
            decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(12), border: Border.all(color: t.border)),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(value, style: GoogleFonts.poppins(fontSize: 20, fontWeight: FontWeight.w600, color: bad ? t.errorText : t.text)),
              Text(label, style: GoogleFonts.poppins(fontSize: 11, color: t.text4)),
            ]),
          ),
        );
    return Row(children: [
      tile('Created', s == null ? '–' : '${s.created}'),
      tile('Passed', s == null ? '–' : (s.counted ? '${s.passed}' : '${s.suitesPassed} suites')),
      tile('Failed', s == null ? '–' : (s.counted ? '${s.failed}' : '${s.suitesFailed} suites'), bad: failed > 0),
      tile('Files', r.files.isEmpty ? '–' : '${r.files.length}'),
    ]);
  }

  Widget _buildAction(BuildContext context, PrReport r) {
    final t = Tok.of(context);
    final p = r.preview;
    final building = p?.status == 'building';
    final ready = p?.status == 'ready';
    Widget main;
    if (ready) {
      // The build runs on the computer. It is opened there and you watch and tap it through PC screen.
      main = FilledButton.icon(icon: const Icon(Icons.desktop_windows_outlined, size: 18), label: const Text('See build on PC screen'), onPressed: _busy ? null : _seeBuild);
    } else if (building) {
      main = FilledButton.icon(icon: const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)), label: Text(p?.message ?? 'Building on your computer'), onPressed: null);
    } else {
      main = FilledButton.icon(icon: const Icon(Icons.play_circle_outline, size: 18), label: Text(p?.status == 'failed' ? 'Try the build again' : 'See build'), onPressed: () async => toast(context, await widget.store.previewStart(widget.projectId, widget.taskId) ?? 'Building on your computer. It opens here when ready.'));
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      SizedBox(width: double.infinity, child: main),
      if (p?.status == 'failed') Padding(padding: const EdgeInsets.only(top: 6), child: Text('The build failed: ${p?.message ?? 'no reason recorded'}', style: GoogleFonts.poppins(fontSize: 12, color: t.errorText))),
      const SizedBox(height: 8),
      Wrap(spacing: 8, children: [
        if (r.prUrl != null) OutlinedButton.icon(icon: const Icon(Icons.call_merge, size: 16), label: const Text('Open pull request'), onPressed: () => launchUrl(Uri.parse(r.prUrl!), mode: LaunchMode.externalApplication)),
        if (ready && p?.url != null) OutlinedButton.icon(icon: const Icon(Icons.open_in_new, size: 16), label: const Text('Open link in phone browser'), onPressed: () => launchUrl(Uri.parse(p!.url!), mode: LaunchMode.externalApplication)),
        if (ready) OutlinedButton(onPressed: () async => toast(context, await widget.store.previewStop(widget.projectId, widget.taskId) ?? 'Build stopped'), child: const Text('Stop build')),
      ]),
    ]);
  }

  Widget _line(Tok t, String label, String value) => Padding(
        padding: const EdgeInsets.only(bottom: 3),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 110, child: Text(label, style: GoogleFonts.poppins(fontSize: 12, color: t.text4))),
          Expanded(child: Text(value, style: GoogleFonts.poppins(fontSize: 13))),
        ]),
      );

  Widget _section(Tok t, String title, {required Widget child, bool open = false}) => ExpansionTile(
        initiallyExpanded: open,
        tilePadding: EdgeInsets.zero,
        childrenPadding: const EdgeInsets.only(bottom: 12),
        expandedAlignment: Alignment.centerLeft,
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        title: Text(title, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
        children: [child],
      );
}
