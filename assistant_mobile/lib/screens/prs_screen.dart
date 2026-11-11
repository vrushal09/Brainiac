import 'dart:async';

import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../widgets.dart';
import 'report_screen.dart';

/// Every pull request of the project's repository, whoever raised it and from whichever branch, with a Merge button on the
/// open ones. The list comes from GitHub through the computer, so the computer must be on.
class PrsScreen extends StatefulWidget {
  const PrsScreen({super.key, required this.store, required this.projectId, required this.projectName});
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

  // See build: starts it on the computer, then opens the report, which shows the progress and the button to open it.
  Future<void> _build(RepoPr pr) async {
    final id = pr.taskId;
    if (id == null) return;
    final failure = await widget.store.previewStart(widget.projectId, id);
    if (!mounted) return;
    if (failure != null) {
      toast(context, failure);
      return;
    }
    _report(pr);
  }

  Future<void> _merge(RepoPr pr) async {
    var method = 'merge';
    final failing = pr.checks == 'failing';
    final go = await showDialog<bool>(
      context: context,
      builder: (c) => StatefulBuilder(
        builder: (c, setLocal) => AlertDialog(
          title: Text('Merge #${pr.number}?'),
          content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(pr.title, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
            const SizedBox(height: 4),
            Text('${pr.branch} → ${pr.base}  ·  ${pr.author}', style: GoogleFonts.poppins(fontSize: 12)),
            if (failing) Padding(padding: const EdgeInsets.only(top: 8), child: Text('Some checks are failing on this pull request.', style: GoogleFonts.poppins(fontSize: 13, color: Tok.of(context).errorText))),
            if (!pr.mine) Padding(padding: const EdgeInsets.only(top: 8), child: Text('This was raised by ${pr.author}, not by the Assistant.', style: GoogleFonts.poppins(fontSize: 12))),
            const SizedBox(height: 8),
            for (final m in const [('merge', 'Merge commit'), ('squash', 'Squash and merge'), ('rebase', 'Rebase and merge')])
              RadioListTile<String>(contentPadding: EdgeInsets.zero, dense: true, value: m.$1, groupValue: method, title: Text(m.$2, style: GoogleFonts.poppins(fontSize: 13)), onChanged: (v) => setLocal(() => method = v ?? 'merge')),
          ]),
          actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(failing ? 'Merge anyway' : 'Merge'))],
        ),
      ),
    );
    if (go != true || !mounted) return;
    final failure = await widget.store.run(() => widget.store.api.mergeRepoPr(widget.projectId, pr.number, method: method, force: failing));
    if (!mounted) return;
    toast(context, failure ?? 'Merged #${pr.number}');
    _load(fresh: true);
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final prs = _prs;
    return Scaffold(
      appBar: AppBar(
        title: Text('Pull requests', style: GoogleFonts.poppins(fontSize: 17, fontWeight: FontWeight.w600)),
        bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border)),
        actions: [IconButton(icon: const Icon(Icons.refresh), tooltip: 'Refresh', onPressed: () => _load(fresh: true))],
      ),
      body: Column(children: [
        const SizedBox(height: 10),
        Align(alignment: Alignment.centerLeft, child: Pills<bool>(values: const [false, true], selected: _finished, label: (f) => f ? 'Merged and closed' : 'Open', onTap: _switch)),
        Expanded(
          child: prs == null
              ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center, style: GoogleFonts.poppins(color: t.errorText))) : const CircularProgressIndicator())
              : RefreshIndicator(
                  color: t.text,
                  onRefresh: () => _load(fresh: true),
                  child: ListView(children: [
                    if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
                    if (prs.isEmpty) Padding(padding: const EdgeInsets.all(40), child: Center(child: Text('No pull requests', style: GoogleFonts.poppins(color: t.text4)))),
                    for (final pr in prs) ...[_PrTile(pr: pr, onMerge: () => _merge(pr), onReport: () => _report(pr), onBuild: () => _build(pr)), Divider(color: t.border)],
                  ]),
                ),
        ),
      ]),
    );
  }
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
    final state = pr.state == 'open' ? 'Open' : pr.state == 'draft' ? 'Draft' : pr.state == 'merged' ? 'Merged' : 'Closed';
    final stateColor = pr.state == 'open' ? brandMint : pr.state == 'merged' ? brandViolet : t.bgTertiary;
    final checks = {'passing': 'Checks pass', 'failing': 'Checks failing', 'pending': 'Checks running', 'none': 'No checks'}[pr.checks] ?? '';
    return InkWell(
      onTap: () => launchUrl(Uri.parse(pr.url), mode: LaunchMode.externalApplication),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 8, 12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('#${pr.number} ${pr.title}', maxLines: 2, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
              const SizedBox(height: 4),
              Text('${pr.branch} → ${pr.base}  ·  ${pr.author}  ·  ${ago(pr.updatedAt)}', maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
              const SizedBox(height: 6),
              Wrap(spacing: 6, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                Tag(state, stateColor),
                if (pr.mine) const Tag('Raised by Assistant', brandSky),
                if (pr.isOpen) Text(checks, style: GoogleFonts.poppins(fontSize: 12, color: pr.checks == 'failing' ? t.errorText : t.text4)),
                if (pr.isOpen && pr.mergeable == 'no') Text('Has conflicts', style: GoogleFonts.poppins(fontSize: 12, color: t.errorText)),
                if (pr.isOpen && pr.files > 0) Text('${pr.files} files  +${pr.additions} -${pr.deletions}', style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
              ]),
            ]),
          ),
          Column(crossAxisAlignment: CrossAxisAlignment.end, children: [
            if (pr.mine && pr.taskId != null) TextButton.icon(onPressed: onReport, icon: const Icon(Icons.description_outlined, size: 16), label: const Text('Report')),
            if (pr.mine && pr.taskId != null && pr.isOpen) TextButton.icon(onPressed: onBuild, icon: const Icon(Icons.play_circle_outline, size: 16), label: const Text('See build')),
            if (pr.isOpen) TextButton.icon(onPressed: onMerge, icon: const Icon(Icons.call_merge, size: 16), label: const Text('Merge')),
          ]),
        ]),
      ),
    );
  }
}
