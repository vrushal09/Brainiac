import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../voice_field.dart';
import '../widgets.dart';

/// A project's build settings, test rules and Slack webhook: the same things as the dashboard, with a mic on the text boxes.
class SettingsScreen extends StatefulWidget {
  const SettingsScreen({super.key, required this.store, required this.projectId, required this.projectName});
  final AppStore store;
  final String projectId;
  final String projectName;

  @override
  State<SettingsScreen> createState() => _SettingsScreenState();
}

class _SettingsScreenState extends State<SettingsScreen> {
  final _guide = TextEditingController();
  final _setup = TextEditingController();
  final _services = TextEditingController();
  final _port = TextEditingController();
  final _rules = TextEditingController();
  final _checks = TextEditingController();
  final _webhook = TextEditingController();
  String _gate = 'block';
  bool _requireTests = true;
  ProjectSettings? _s;
  String? _error;
  String _busy = '';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    for (final c in [_guide, _setup, _services, _port, _rules, _checks, _webhook]) {
      c.dispose();
    }
    super.dispose();
  }

  List<String> _lines(TextEditingController c) => c.text.split('\n').map((l) => l.trim()).where((l) => l.isNotEmpty).toList();

  void _fill(ProjectSettings s, {bool build = true, bool tests = true}) {
    if (build) {
      _guide.text = s.guide;
      _setup.text = s.setup.join('\n');
      _services.text = s.services.join('\n');
      _port.text = s.port?.toString() ?? '';
    }
    if (tests) {
      _rules.text = s.rules;
      _checks.text = s.checks.join('\n');
      _gate = s.gate;
      _requireTests = s.requireNewTests;
    }
  }

  Future<void> _load() async {
    try {
      final s = await widget.store.api.settings(widget.projectId);
      if (!mounted) return;
      setState(() {
        _s = s;
        _fill(s);
      });
    } on ApiError catch (e) {
      if (mounted) setState(() => _error = e.message);
    }
  }

  Future<void> _run(String kind, Future<void> Function() work, String done) async {
    setState(() => _busy = kind);
    try {
      await work();
      if (mounted) toast(context, done);
    } on ApiError catch (e) {
      if (mounted) toast(context, e.message);
    }
    if (mounted) setState(() => _busy = '');
  }

  Future<void> _saveBuild() => _run('build', () async {
        final s = await widget.store.api.saveSettings(widget.projectId, build: {'guide': _guide.text, 'setup': _lines(_setup), 'services': _lines(_services), 'port': _port.text.trim().isEmpty ? null : int.tryParse(_port.text.trim())});
        if (mounted) setState(() => _s = s);
      }, 'Saved. The next preview uses these.');

  Future<void> _suggest() => _run('suggest', () async {
        final s = await widget.store.api.suggestBuild(widget.projectId, _guide.text);
        if (mounted) setState(() => _fill(s, tests: false));
      }, 'Claude filled in the commands. Read them, then press Save.');

  Future<void> _saveTests() => _run('tests', () async {
        final s = await widget.store.api.saveSettings(widget.projectId, tests: {'rules': _rules.text, 'commands': _lines(_checks), 'gate': _gate, 'require_new_tests': _requireTests});
        if (mounted) setState(() => _s = s);
      }, 'Saved. The next pull request and rework follow these.');

  Future<void> _saveWebhook({bool remove = false}) => _run('slack', () async {
        final s = await widget.store.api.saveSettings(widget.projectId, slackWebhook: remove ? null : _webhook.text.trim(), removeSlack: remove);
        _webhook.clear();
        if (mounted) setState(() => _s = s);
      }, remove ? 'Slack webhook removed' : 'Slack webhook saved');

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final s = _s;
    Widget h(String text, String sub) => Padding(
          padding: const EdgeInsets.only(top: 24, bottom: 12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(text, style: GoogleFonts.interTight(fontSize: 16, fontWeight: FontWeight.w600)),
            const SizedBox(height: 2),
            Text(sub, style: GoogleFonts.interTight(fontSize: 12, color: t.text4)),
          ]),
        );
    return Scaffold(
      appBar: AppBar(title: Text('Settings', style: GoogleFonts.interTight(fontSize: 17, fontWeight: FontWeight.w600)), bottom: PreferredSize(preferredSize: const Size.fromHeight(1), child: Divider(color: t.border))),
      body: s == null
          ? Center(child: _error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(_error!, textAlign: TextAlign.center)) : const CircularProgressIndicator())
          : ListView(padding: const EdgeInsets.fromLTRB(16, 0, 16, 40), children: [
              h('Build settings', 'How See build runs this project. Leave empty to let the Assistant detect a Node web app.'),
              VoiceTextField(controller: _guide, label: 'Guide for Claude (optional)', hint: 'Say how this project runs, in your own words', minLines: 3),
              const SizedBox(height: 8),
              Align(alignment: Alignment.centerLeft, child: OutlinedButton.icon(icon: _busy == 'suggest' ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.auto_awesome, size: 16), label: Text(_busy == 'suggest' ? 'Claude is reading the project' : 'Fill in commands with Claude'), onPressed: _busy.isEmpty ? _suggest : null)),
              const SizedBox(height: 12),
              TextField(controller: _setup, minLines: 2, maxLines: 6, decoration: const InputDecoration(labelText: 'Install and build', hintText: 'npm ci\nnpm run build', alignLabelWithHint: true, border: OutlineInputBorder(), helperText: 'One command per line, from the repository root')),
              const SizedBox(height: 12),
              TextField(controller: _services, minLines: 2, maxLines: 6, decoration: const InputDecoration(labelText: 'Services to keep running', hintText: 'npx next start -p {port}', alignLabelWithHint: true, border: OutlineInputBorder(), helperText: 'The first is the app you open. {port} gives it a free port')),
              const SizedBox(height: 12),
              TextField(controller: _port, keyboardType: TextInputType.number, decoration: const InputDecoration(labelText: 'Fixed app port (optional)', border: OutlineInputBorder())),
              const SizedBox(height: 12),
              Align(alignment: Alignment.centerLeft, child: FilledButton(onPressed: _busy.isEmpty ? _saveBuild : null, child: Text(_busy == 'build' ? 'Saving' : 'Save build settings'))),
              const Divider(height: 40),
              h('Tests', 'What must pass before anything is committed, pushed or raised, and what Claude must test.'),
              VoiceTextField(controller: _rules, label: 'Test rules, in your own words', hint: 'Say or write: always test the login flow, every new function gets a unit test…', minLines: 4),
              const SizedBox(height: 12),
              TextField(controller: _checks, minLines: 2, maxLines: 6, decoration: const InputDecoration(labelText: 'Checks that must pass (optional)', hintText: 'npm run lint', alignLabelWithHint: true, border: OutlineInputBorder(), helperText: 'One command per line, run together with the project\'s tests')),
              const SizedBox(height: 12),
              Text('When a check fails', style: GoogleFonts.interTight(fontSize: 12, fontWeight: FontWeight.w500, color: t.text4)),
              const SizedBox(height: 6),
              SegmentedButton<String>(
                segments: const [ButtonSegment(value: 'block', label: Text('Block')), ButtonSegment(value: 'warn', label: Text('Warn'))],
                selected: {_gate},
                onSelectionChanged: (v) => setState(() => _gate = v.first),
              ),
              Padding(padding: const EdgeInsets.only(top: 4), child: Text(_gate == 'block' ? 'Nothing is committed, pushed or raised until every check passes.' : 'Failures are shown and you may open the pull request anyway.', style: GoogleFonts.interTight(fontSize: 12, color: t.text4))),
              SwitchListTile(contentPadding: EdgeInsets.zero, title: Text('Claude writes tests for what it builds', style: GoogleFonts.interTight(fontSize: 14, fontWeight: FontWeight.w500)), value: _requireTests, onChanged: (v) => setState(() => _requireTests = v)),
              Align(alignment: Alignment.centerLeft, child: FilledButton(onPressed: _busy.isEmpty ? _saveTests : null, child: Text(_busy == 'tests' ? 'Saving' : 'Save test settings'))),
              const Divider(height: 40),
              h('Reports to Slack', 'Paste a Slack incoming webhook address. The Report screen then posts to that channel when you tap Slack.'),
              TextField(controller: _webhook, obscureText: true, autocorrect: false, onChanged: (_) => setState(() {}), decoration: InputDecoration(labelText: s.slackSet ? 'Saved (ends ${s.slackHint}). Paste a new one to replace' : 'Slack webhook address', hintText: 'https://hooks.slack.com/services/…', border: const OutlineInputBorder())),
              const SizedBox(height: 8),
              Row(children: [
                FilledButton(onPressed: _busy.isEmpty && _webhook.text.trim().isNotEmpty ? _saveWebhook : null, child: Text(_busy == 'slack' ? 'Saving' : 'Save webhook')),
                const SizedBox(width: 8),
                if (s.slackSet) OutlinedButton(onPressed: _busy.isEmpty ? () => _saveWebhook(remove: true) : null, child: const Text('Remove')),
              ]),
            ]),
    );
  }
}
