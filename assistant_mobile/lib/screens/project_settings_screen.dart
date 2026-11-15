import 'package:flutter/material.dart';

import '../store.dart';
import '../ui.dart';
import '../widgets.dart';
import 'projects_screen.dart';
import 'prs_screen.dart';
import 'settings_screen.dart';

/// A project's settings, in plain words. Anything technical is behind "Advanced setup".
class ProjectSettingsScreen extends StatelessWidget {
  const ProjectSettingsScreen({super.key, required this.store, required this.projectId, required this.projectName});
  final AppStore store;
  final String projectId;
  final String projectName;

  Future<void> _delete(BuildContext context) async {
    final yes = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Delete this project?'),
        content: Text('"$projectName" is removed from the app. Your files and tasks in Plane are not touched.'),
        actions: [TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')), FilledButton(onPressed: () => Navigator.pop(c, true), child: const Text('Delete'))],
      ),
    );
    if (yes != true || !context.mounted) return;
    final failure = await store.deleteProject(projectId);
    if (!context.mounted) return;
    if (failure != null) {
      toast(context, failure);
    } else {
      Navigator.of(context).popUntil((r) => r.isFirst);
    }
  }

  @override
  Widget build(BuildContext context) {
    return PageFrame(
      header: AppHeader(back: true, pill: 'Settings · $projectName'),
      body: ListenableBuilder(
        listenable: store,
        builder: (context, _) {
          final brief = store.projectById(projectId);
          return ListView(children: [
            Rows(children: [
              PlainRow(top: false, icon: Icons.bolt, title: 'Let Claude start by itself', subtitle: 'New tasks begin without you tapping Start', switchValue: brief?.autoPr ?? false, onSwitch: (v) async => toast(context, await store.setAutoPr(projectId, v) ?? (v ? 'Claude will start new tasks by itself' : 'Claude waits for you to start tasks'))),
              PlainRow(icon: Icons.sync, title: 'Refresh tasks', subtitle: 'Get the latest from Plane and Slack', chevron: false, onTap: () async => toast(context, await store.refreshSources(projectId) ?? 'Fetching new tasks. This takes a minute.')),
              PlainRow(icon: Icons.edit_outlined, title: 'Edit project', chevron: false, onTap: () async {
                if (brief != null) await showProjectForm(context, store, existing: brief);
              }),
              PlainRow(icon: Icons.call_merge, title: 'All pull requests', subtitle: 'Every one in the repository, for your developer', onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => PrsScreen(store: store, projectId: projectId, projectName: projectName)))),
              PlainRow(icon: Icons.tune, title: 'Advanced setup', subtitle: 'Build, tests and Slack. For your developer', onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => SettingsScreen(store: store, projectId: projectId, projectName: projectName)))),
              PlainRow(icon: Icons.delete_outline, title: 'Delete this project', destructive: true, chevron: false, onTap: () => _delete(context)),
            ]),
          ]);
        },
      ),
    );
  }
}
