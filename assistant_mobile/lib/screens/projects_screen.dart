import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../api.dart';
import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../ui.dart';
import '../widgets.dart';
import 'project_screen.dart';

/// Projects: one big name per project, with a plain line under it saying whether anything needs you.
class ProjectsScreen extends StatelessWidget {
  const ProjectsScreen({super.key, required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return PageFrame(
      header: AppHeader(title: 'My', titleGrey: 'projects', trailing: [SqButton(icon: Icons.add, dark: true, tooltip: 'Add a project', onTap: () => showProjectForm(context, store))]),
      body: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final projects = store.projects;
          if (projects == null) {
            return Center(child: store.error != null ? Padding(padding: const EdgeInsets.all(24), child: Text(store.error!, textAlign: TextAlign.center, style: ts(15, c: t.text4))) : const CircularProgressIndicator());
          }
          return RefreshIndicator(
            color: t.text,
            onRefresh: store.refreshProjects,
            child: ListView(padding: const EdgeInsets.only(bottom: 24), physics: const AlwaysScrollableScrollPhysics(), children: [
              if (projects.isEmpty) const EmptyNote('No projects yet', icon: Icons.folder_outlined),
              Rows(children: [for (final p in projects) _ProjectItem(store: store, project: p)]),
              Padding(padding: const EdgeInsets.symmetric(horizontal: 18), child: PlainRow(icon: Icons.add, title: 'Add a project', onTap: () => showProjectForm(context, store), chevron: false)),
            ]),
          );
        },
      ),
    );
  }
}

class _ProjectItem extends StatelessWidget {
  const _ProjectItem({required this.store, required this.project});
  final AppStore store;
  final ProjectBrief project;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final p = project;
    return InkWell(
      onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ProjectScreen(store: store, projectId: p.id))),
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.symmetric(vertical: 18),
        decoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
        child: Row(children: [
          ProjectAvatar(api: store.api, projectId: p.id, name: p.name, hasLogo: p.hasLogo, size: 48),
          const SizedBox(width: 14),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(28, w: FontWeight.w600, c: t.text, ls: -0.05, h: 1.05)),
              const SizedBox(height: 8),
              Wrap(spacing: 8, runSpacing: 4, crossAxisAlignment: WrapCrossAlignment.center, children: [
                if (p.needsYou > 0) StateLine(TaskState.needs, label: p.needsYou == 1 ? '1 needs you' : '${p.needsYou} need you') else StateLine(TaskState.ready, label: 'All good'),
                if (p.working > 0) Text('·  ${p.working} working', style: ts(14, c: t.text4)),
              ]),
            ]),
          ),
          Icon(Icons.chevron_right, color: t.text4),
        ]),
      ),
    );
  }
}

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
          Text(creating ? 'New project' : 'Edit project', style: GoogleFonts.interTight(fontSize: 18, fontWeight: FontWeight.w600)),
          const SizedBox(height: 4),
          Text(creating ? 'A project is one folder of code. The Assistant gathers its tasks in one place.' : 'Name and description.', style: GoogleFonts.interTight(fontSize: 13, color: t.text4)),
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
          if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: GoogleFonts.interTight(fontSize: 13, color: t.errorText))),
          const SizedBox(height: 16),
          SizedBox(width: double.infinity, child: FilledButton(onPressed: ok ? _save : null, child: Text(_saving ? 'Saving' : (creating ? 'Create project' : 'Save')))),
        ]),
      ),
    );
  }
}
