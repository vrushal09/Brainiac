import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../menu.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../widgets.dart';
import 'project_screen.dart';

/// Home: the same list as the dashboard. One row per project, nothing to configure here. Tap one to open its tasks.
class ProjectsScreen extends StatelessWidget {
  const ProjectsScreen({super.key, required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final projects = store.projects;
        if (projects == null) {
          return Center(child: store.error != null ? _Message(store.error!, onRetry: store.refreshProjects) : const CircularProgressIndicator());
        }
        if (projects.isEmpty) {
          return _Message('No projects yet.\nCreate one to see every task you own in one place.', action: 'Create project', onRetry: () async => showProjectForm(context, store));
        }
        return RefreshIndicator(
          color: t.text,
          onRefresh: store.refreshProjects,
          child: ListView.separated(
            padding: const EdgeInsets.only(bottom: 24),
            itemCount: projects.length + (store.error != null ? 1 : 0),
            separatorBuilder: (_, __) => Divider(color: t.border),
            itemBuilder: (context, i) {
              if (store.error != null && i == 0) return _Banner(store.error!, store.refreshProjects);
              final p = projects[i - (store.error != null ? 1 : 0)];
              return _ProjectRow(store: store, project: p);
            },
          ),
        );
      },
    );
  }
}

class _ProjectRow extends StatelessWidget {
  const _ProjectRow({required this.store, required this.project});
  final AppStore store;
  final ProjectBrief project;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return InkWell(
      onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ProjectScreen(store: store, projectId: project.id))),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 4, 12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          ProjectAvatar(api: store.api, projectId: project.id, name: project.name, hasLogo: project.hasLogo, size: 44),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(project.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 15, fontWeight: FontWeight.w600)),
              if (project.description.isNotEmpty) Text(project.description, maxLines: 2, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 12, color: t.text4)),
              const SizedBox(height: 8),
              Wrap(spacing: 6, runSpacing: 6, children: [
                if (project.needsYou > 0) Tag('${project.needsYou} need${project.needsYou == 1 ? 's' : ''} you', brandOrange, icon: Icons.priority_high),
                if (project.working > 0) Tag('${project.working} working', brandSky, icon: Icons.bolt),
                if (!project.setupDone) Tag('Finish setup on your computer', t.bgTertiary),
                Text('${project.mine} to do', style: GoogleFonts.poppins(fontSize: 12, color: t.text4, height: 1.6)),
              ]),
            ]),
          ),
          AppMenu(
            tooltip: 'Project options',
            items: [
              MenuAction('Edit', Icons.edit_outlined, () => showProjectForm(context, store, existing: project)),
              MenuAction('Delete', Icons.delete_outline, () => _confirmDelete(context), destructive: true),
            ],
          ),
        ]),
      ),
    );
  }

  Future<void> _confirmDelete(BuildContext context) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text('Delete ${project.name}?'),
        content: const Text('This removes the project from the Assistant, and its saved tasks and chats. Your code folder is not touched.'),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete'))],
      ),
    );
    if (yes == true && context.mounted) toast(context, await store.deleteProject(project.id) ?? 'Project deleted');
  }
}

/// New project or edit: name and description. The folder is chosen on the computer (its own folder dialog opens there).
Future<void> showProjectForm(BuildContext context, AppStore store, {ProjectBrief? existing}) {
  return showModalBottomSheet<void>(context: context, isScrollControlled: true, builder: (_) => _ProjectForm(store: store, existing: existing));
}

class _ProjectForm extends StatefulWidget {
  const _ProjectForm({required this.store, this.existing});
  final AppStore store;
  final ProjectBrief? existing;

  @override
  State<_ProjectForm> createState() => _ProjectFormState();
}

class _ProjectFormState extends State<_ProjectForm> {
  late final TextEditingController _name = TextEditingController(text: widget.existing?.name ?? '');
  late final TextEditingController _description = TextEditingController(text: widget.existing?.description ?? '');
  String? _folder;
  bool _picking = false;
  bool _saving = false;
  String? _error;

  Future<void> _pick() async {
    setState(() {
      _picking = true;
      _error = null;
    });
    try {
      final path = await widget.store.api.pickFolderOnComputer();
      if (path != null) {
        _folder = path;
        if (_name.text.trim().isEmpty) _name.text = path.split(RegExp(r'[\\/]')).where((p) => p.isNotEmpty).last;
      }
    } on ApiError catch (e) {
      _error = e.message;
    }
    if (mounted) setState(() => _picking = false);
  }

  Future<void> _save() async {
    setState(() {
      _saving = true;
      _error = null;
    });
    try {
      final existing = widget.existing;
      if (existing == null) {
        final made = await widget.store.api.createProject(_name.text.trim(), _description.text.trim(), _folder!);
        await widget.store.refreshProjects();
        if (mounted) {
          Navigator.pop(context);
          toast(context, made.setupDone ? 'Project created' : 'Project created. Connect Slack and Plane on your computer to see tasks.');
        }
      } else {
        await widget.store.api.updateProject(existing.id, _name.text.trim(), _description.text.trim());
        await widget.store.refreshProjects();
        if (mounted) Navigator.pop(context);
      }
    } on ApiError catch (e) {
      if (mounted) {
        setState(() {
          _error = e.message;
          _saving = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final creating = widget.existing == null;
    final ok = _name.text.trim().isNotEmpty && (!creating || _folder != null) && !_saving;
    return Padding(
      padding: EdgeInsets.fromLTRB(20, 0, 20, 20 + MediaQuery.of(context).viewInsets.bottom),
      child: SingleChildScrollView(
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Text(creating ? 'New project' : 'Edit project', style: GoogleFonts.poppins(fontSize: 18, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text(creating ? 'A project is one folder of code. The Assistant gathers its tasks in one place.' : 'Name and description.', style: GoogleFonts.poppins(fontSize: 13, color: t.text4)),
          const SizedBox(height: 16),
          TextField(controller: _name, maxLength: 60, textCapitalization: TextCapitalization.words, onChanged: (_) => setState(() {}), decoration: const InputDecoration(labelText: 'Name', border: OutlineInputBorder())),
          const SizedBox(height: 8),
          TextField(controller: _description, maxLength: 200, maxLines: 2, decoration: const InputDecoration(labelText: 'Description', border: OutlineInputBorder())),
          if (creating) ...[
            const SizedBox(height: 8),
            OutlinedButton.icon(
              icon: _picking ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.folder_open, size: 18),
              label: Text(_picking ? 'Choose it in the window on your computer' : (_folder ?? 'Choose folder on your computer'), maxLines: 1, overflow: TextOverflow.ellipsis),
              onPressed: _picking ? null : _pick,
            ),
          ],
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
          const SizedBox(height: 16),
          SizedBox(width: double.infinity, child: FilledButton(onPressed: ok ? _save : null, child: Text(_saving ? 'Saving' : (creating ? 'Create project' : 'Save')))),
        ]),
      ),
    );
  }
}

class _Message extends StatelessWidget {
  const _Message(this.text, {this.onRetry, this.action = 'Try again'});
  final String text;
  final Future<void> Function()? onRetry;
  final String action;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(text, textAlign: TextAlign.center, style: GoogleFonts.poppins(fontSize: 14, color: Tok.of(context).text3)),
            if (onRetry != null) Padding(padding: const EdgeInsets.only(top: 12), child: FilledButton(onPressed: onRetry, child: Text(action))),
          ]),
        ),
      );
}

class _Banner extends StatelessWidget {
  const _Banner(this.text, this.onRetry);
  final String text;
  final Future<void> Function() onRetry;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Container(
      margin: const EdgeInsets.fromLTRB(16, 8, 16, 8),
      padding: const EdgeInsets.fromLTRB(12, 8, 4, 8),
      decoration: BoxDecoration(color: t.errorBg, borderRadius: BorderRadius.circular(10), border: Border.all(color: t.errorBorder)),
      child: Row(children: [
        Icon(Icons.error_outline, size: 16, color: t.errorText),
        const SizedBox(width: 8),
        Expanded(child: Text(text, style: GoogleFonts.poppins(fontSize: 13, color: t.errorText))),
        TextButton(onPressed: onRetry, child: const Text('Retry')),
      ]),
    );
  }
}
