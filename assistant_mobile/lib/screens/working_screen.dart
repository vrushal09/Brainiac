import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import '../models.dart';
import '../store.dart';
import '../theme.dart';
import '../voice.dart';
import '../widgets.dart';
import 'chat_screen.dart';

/// Every conversation Claude is in right now, as a chat list: who, the latest message, when. Waiting-for-you ones sit on top.
class WorkingScreen extends StatelessWidget {
  const WorkingScreen({super.key, required this.store});
  final AppStore store;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ListenableBuilder(
      listenable: store,
      builder: (context, _) {
        final items = store.working;
        return RefreshIndicator(
          color: t.text,
          onRefresh: store.refreshWorking,
          child: items.isEmpty
              ? ListView(children: [Padding(padding: const EdgeInsets.all(48), child: Center(child: Text('Claude is not working on anything right now.\nWhen it is, the chats show up here.', textAlign: TextAlign.center, style: GoogleFonts.poppins(fontSize: 14, color: t.text4))))])
              : ListView.separated(
                  itemCount: items.length,
                  separatorBuilder: (_, __) => Divider(color: t.border, indent: 72),
                  itemBuilder: (context, i) => _ChatRow(store: store, item: items[i]),
                ),
        );
      },
    );
  }
}

class _ChatRow extends StatelessWidget {
  const _ChatRow({required this.store, required this.item});
  final AppStore store;
  final WorkItem item;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final hot = item.pr.needsYou;
    // The latest line, WhatsApp style: what Claude said, or "You: ..." for your own message; or what it is doing right now.
    final typing = item.pr.status == 'running' || item.pr.status == 'queued';
    final preview = item.lastText != null ? Speaker.plainText(item.lastText!) : (item.activity ?? item.pr.label);
    final prefix = item.lastRole == 'user' ? 'You: ' : '';
    return InkWell(
      onTap: () => Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => ChatScreen(store: store, projectId: item.projectId, taskId: item.taskId, title: item.title))),
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 12, 16, 12),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Stack(clipBehavior: Clip.none, children: [
            ProjectAvatar(api: store.api, projectId: item.projectId, name: item.projectName, hasLogo: item.hasLogo, size: 48),
            Positioned(right: -2, bottom: -2, child: Container(width: 16, height: 16, decoration: BoxDecoration(color: hot ? brandOrange : brandMint, shape: BoxShape.circle, border: Border.all(color: t.bg, width: 2)))),
          ]),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Row(children: [
                Expanded(child: Text(item.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 15, fontWeight: FontWeight.w600))),
                const SizedBox(width: 8),
                Text(ago(item.updatedAt), style: GoogleFonts.poppins(fontSize: 11, color: hot ? t.errorText : t.text4)),
              ]),
              const SizedBox(height: 2),
              if (typing) Text('typing…', style: GoogleFonts.poppins(fontSize: 13, fontWeight: FontWeight.w500, color: brandMint)) else Text('$prefix$preview', maxLines: 2, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 13, color: hot ? t.text : t.text3, height: 1.35)),
              const SizedBox(height: 6),
              Row(children: [
                Tag(item.pr.label, hot ? brandOrange : brandSky),
                const SizedBox(width: 8),
                Expanded(child: Text(item.projectName, maxLines: 1, overflow: TextOverflow.ellipsis, style: GoogleFonts.poppins(fontSize: 11, color: t.text4))),
              ]),
            ]),
          ),
        ]),
      ),
    );
  }
}
