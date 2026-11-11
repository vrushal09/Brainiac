import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api.dart';
import '../models.dart';
import '../theme.dart';

IconData _iconFor(String kind) {
  switch (kind) {
    case 'task_assigned':
      return Icons.assignment_ind;
    case 'pr_new':
      return Icons.fork_right;
    case 'working':
      return Icons.engineering;
    case 'pr_raised':
      return Icons.upload;
    case 'blocked':
      return Icons.block;
    case 'needs_input':
      return Icons.help_outline;
    case 'done':
      return Icons.check_circle;
    case 'merged':
      return Icons.call_merge;
    case 'failed':
      return Icons.error_outline;
    case 'claude_down':
      return Icons.link_off;
    case 'claude_up':
      return Icons.link;
    default:
      return Icons.notifications;
  }
}

/// The recent events, newest first: the same things the phone notifies you about.
class ActivityScreen extends StatefulWidget {
  const ActivityScreen({super.key, required this.api});
  final Api api;

  @override
  State<ActivityScreen> createState() => _ActivityScreenState();
}

class _ActivityScreenState extends State<ActivityScreen> {
  List<AppEvent> _events = const [];
  String? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    try {
      final batch = await widget.api.events(0);
      if (!mounted) return;
      setState(() {
        _events = batch.events.reversed.toList();
        _error = null;
        _loading = false;
      });
    } on ApiError catch (e) {
      if (!mounted) return;
      setState(() {
        _error = e.message;
        _loading = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) return const Center(child: CircularProgressIndicator());
    return RefreshIndicator(
      onRefresh: _load,
      child: ListView(
        children: [
          if (_error != null) Padding(padding: const EdgeInsets.all(16), child: Text(_error!)),
          if (_error == null && _events.isEmpty) const Padding(padding: EdgeInsets.all(32), child: Center(child: Text('Nothing has happened yet.'))),
          for (final e in _events)
            ListTile(
              leading: Icon(_iconFor(e.kind), color: e.urgent ? Theme.of(context).colorScheme.error : null),
              title: Text(e.title, style: GoogleFonts.poppins(fontSize: 14, fontWeight: FontWeight.w500)),
              subtitle: Text('${e.body}${e.body.isEmpty ? '' : '\n'}${_ago(e.at)}', style: GoogleFonts.poppins(fontSize: 12, color: Tok.of(context).text4)),
              isThreeLine: e.body.isNotEmpty,
              onTap: e.url == null ? null : () => launchUrl(Uri.parse(e.url!), mode: LaunchMode.externalApplication),
            ),
        ],
      ),
    );
  }

  String _ago(DateTime at) {
    final d = DateTime.now().difference(at);
    if (d.inMinutes < 1) return 'just now';
    if (d.inHours < 1) return '${d.inMinutes} min ago';
    if (d.inDays < 1) return '${d.inHours} h ago';
    return '${d.inDays} d ago';
  }
}
