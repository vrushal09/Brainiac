import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../widgets.dart';
import '../see_build.dart';
import 'report_screen.dart';

/// Every pull request of the project's repository, whoever raised it and from whichever branch, with a Merge button on the
/// open ones. The list comes from GitHub through the computer, so the computer must be on.
class PrsScreen extends StatefulWidget {
  const PrsScreen({super.key, required this.store, required this.projectId, required this.projectName, this.embedded = false});
  final bool embedded; // true: it is the Pull requests tab of a project, so no page header of its own
  final AppStore store;
  final String projectId;
  final String projectName;

  @override
  State<PrsScreen> createState() => _PrsScreenState();
}

class _PrsScreenState extends State<PrsScreen> {
  bool _finished = false;
  List<RepoPr>? _prs;
  String? _error;
  Timer? _timer;

  @override
  void initState() {
    super.initState();
    _load();
    _timer = Timer.periodic(const Duration(seconds: 30), (_) {
      if (widget.store.foreground) _load();
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _load({bool fresh = false}) async {
    try {
      final prs = await widget.store.api.repoPrs(widget.projectId, finished: _finished, fresh: fresh);
      if (mounted) {
        setState(() {
          _prs = prs;
          _error = null;
        });
      }
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  void _switch(bool finished) {
    if (_finished == finished) return;
    setState(() {
      _finished = finished;
      _prs = null;
    });
    _load();
  }

  // The report of a pull request the Assistant raised (open or merged), with its build and preview.
  void _report(RepoPr pr) {
    final id = pr.taskId;
    if (id == null) return;
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ReportScreen(store: widget.store, projectId: widget.projectId, taskId: id)));
  }

  // See build: starts it on the computer if needed, waits, opens it there, and shows the computer's screen.
  Future<void> _build(RepoPr pr) async {
    final id = pr.taskId;
    if (id == null) return;
    await seeBuildOnPc(context, widget.store, widget.projectId, id);
  }

  Future<void> _merge(RepoPr pr) async {
    var method = 'merge';
    final failing = pr.checks == 'failing';
    final go = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, setLocal) => AlertDialog(
          title: Text('Approve #${pr.number}?'),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(pr.title, style: GoogleFonts.interTight(fontSize: 14, fontWeight: FontWeight.w500)),
            const SizedBox(height: 4),
            Text('${pr.branch} → ${pr.base}  ·  ${pr.author}', style: GoogleFonts.interTight(fontSize: 12)),
            if (failing) Padding(padding: const EdgeInsets.only(top: 8), child: Text('Some checks are failing on this pull request.', style: GoogleFonts.interTight(fontSize: 13, color: Tok.of(context).errorText))),
            if (!pr.mine) Padding(padding: const EdgeInsets.only(top: 8), child: Text('This was raised by ${pr.author}, not by the Assistant.', style: GoogleFonts.interTight(fontSize: 12))),
            const SizedBox(height: 8),
            for (final m in const [('merge', 'Merge commit'), ('squash', 'Squash and merge'), ('rebase', 'Rebase and merge')])
              RadioListTile<String>(contentPadding: EdgeInsets.zero, dense: true, value: m.$1, groupValue: method, title: Text(m.$2, style: GoogleFonts.interTight(fontSize: 13)), onChanged: (v) => setLocal(() => method = v ?? 'merge')),
          ]),
          actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(failing ? 'Approve anyway' : 'Approve'))],
        ),
      ),
    );
    if (go != true || !mounted) return;
    final failure = await widget.store.run(() => widget.store.api.mergeRepoPr(widget.projectId, pr.number, method: method, force: failing));
    if (!mounted) return;
    toast(context, failure ?? 'Approved #${pr.number}');
    _load(fresh: true);
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final prs = _prs;
    final content = Column(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(18, 4, 18, 8),
        child: Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(16)),
          child: Row(children: [
            for (final o in const [(false, 'Open'), (true, 'Merged')])
              Expanded(
                child: GestureDetector(
                  onTap: () => _switch(o.$1),
                  behavior: HitTestBehavior.opaque,
                  child: Container(
                    height: 40,
                    decoration: BoxDecoration(color: _finished == o.$1 ? t.text : Colors.transparent, borderRadius: BorderRadius.circular(12)),
                    alignment: Alignment.center,
                    child: Text(o.$2, textAlign: TextAlign.center, style: ts(14, w: FontWeight.w600, c: _finished == o.$1 ? t.bg : t.text4)),
                  ),
                ),
              ),
          ]),
        ),
      ),
      Expanded(
        child: prs == null
            ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: ts(15, c: t.errorText))) : const CircularProgressIndicator())
            : RefreshIndicator(
                color: t.text,
                onRefresh: () => _load(fresh: true),
                child: ListView(padding: const EdgeInsets.only(bottom: 24), physics: const AlwaysScrollableScrollPhysics(), children: [
                  if (_error != null) Padding(padding: const EdgeInsets.all(18), child: Text(_error!, style: ts(14, c: t.errorText))),
                  if (prs.isEmpty) EmptyNote(_finished ? 'Nothing merged yet' : 'No open pull requests', icon: Icons.call_merge),
                  Rows(children: [for (final pr in prs) _PrTile(pr: pr, onMerge: () => _merge(pr), onReport: () => _report(pr), onBuild: () => _build(pr))]),
                ]),
              ),
      ),
    ]);
    if (widget.embedded) return content;
    return PageFrame(
      header: AppHeader(back: true, pill: 'Pull requests', trailing: [SqButton(icon: Icons.refresh, tooltip: 'Refresh', onTap: () => _load(fresh: true))]),
      body: content,
    );
  }
}

/// A small centred label: the text sits in the middle of its chip, in a colour that is readable on it.
class _Chip extends StatelessWidget {
  const _Chip(this.text, {required this.background, required this.foreground});
  final String text;
  final Color background;
  final Color foreground;

  @override
  Widget build(BuildContext context) => Container(
        height: 26,
        padding: const EdgeInsets.symmetric(horizontal: 11),
        decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(9)),
        alignment: Alignment.center,
        child: Text(text, textAlign: TextAlign.center, style: ts(12.5, w: FontWeight.w600, c: foreground, ls: 0)),
      );
}

class _PrTile extends StatelessWidget {
  const _PrTile({required this.pr, required this.onMerge, required this.onReport, required this.onBuild});
  final RepoPr pr;
  final VoidCallback onMerge;
  final VoidCallback onReport;
  final VoidCallback onBuild;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    // One plain status, in words and colour: what you can do about it.
    final (String label, Color bg, Color fg) status = switch (pr.state) {
      'merged' => ('Merged', t.text, t.bg),
      'closed' => ('Closed', t.bgTertiary, t.text),
      'draft' => ('Draft', t.bgTertiary, t.text),
      _ when pr.mergeable == 'no' => ('Has conflicts', brandOrange, Colors.white),
      _ when pr.checks == 'failing' => ('A check failed', brandOrange, Colors.white),
      _ when pr.checks == 'pending' => ('Checks running', brandYellow, Colors.black),
      _ => ('Ready to approve', brandMint, Colors.white),
    };
    final canTask = pr.mine && pr.taskId != null;
    return InkWell(
      onTap: () => launchUrl(Uri.parse(pr.url), mode: LaunchMode.externalApplication),
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 14),
        decoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(pr.title, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(17, c: t.text, ls: -0.025, h: 1.2)),
          const SizedBox(height: 8),
          Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
            _Chip(status.$1, background: status.$2, foreground: status.$3),
            if (pr.mine) _Chip('By Assistant', background: t.bgSecondary, foreground: t.text),
            Text('#${pr.number}  ·  ${ago(pr.updatedAt)}', style: ts(13, c: t.text4, ls: 0)),
          ]),
          if (pr.isOpen && pr.files > 0) Padding(padding: const EdgeInsets.only(top: 6), child: Text('${pr.files} ${pr.files == 1 ? 'file' : 'files'}  +${pr.additions}  -${pr.deletions}', style: ts(13, c: t.text4, ls: 0))),
          if (canTask || pr.isOpen)
            Padding(
              padding: const EdgeInsets.only(top: 12),
              child: Wrap(spacing: 8, runSpacing: 8, children: [
                if (canTask) RowButton('Report', icon: Icons.description_outlined, color: t.bgTertiary, onTap: onReport),
                if (canTask && pr.isOpen) RowButton('See build', icon: Icons.play_arrow, color: t.bgTertiary, onTap: onBuild),
                if (pr.isOpen) RowButton('Approve', icon: Icons.check, color: brandMint, onTap: onMerge),
              ]),
            ),
        ]),
      ),
    );
  }
}
