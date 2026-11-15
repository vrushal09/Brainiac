import 'package:flutter/material.dart';
import 'package:flutter_markdown/flutter_markdown.dart';
import 'package:google_fonts/google_fonts.dart';
import 'package:url_launcher/url_launcher.dart';

import 'api.dart';
import 'models.dart';
import 'theme.dart';

// One colour per status, the same as the web app: In progress is always sky blue, Blocked orange, Completed mint.
Color statusColor(String status, Tok t) {
  switch (status) {
    case 'in_progress':
      return brandSky;
    case 'blocked':
      return brandOrange;
    case 'done':
      return brandMint;
    default:
      return t.bgSecondary;
  }
}

String dueText(String status, String? dueAt, String? completedAt) {
  if (status == 'done') return completedAt == null ? 'Completed' : 'Completed $completedAt';
  if (dueAt == null) return '';
  final today = localDay(DateTime.now());
  if (dueAt == today) return 'Due today';
  return dueAt.compareTo(today) < 0 ? 'Overdue $dueAt' : 'Due $dueAt';
}

class StatusChip extends StatelessWidget {
  const StatusChip(this.status, {super.key, this.label});
  final String status;
  final String? label;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final todo = status == 'todo';
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: statusColor(status, t), borderRadius: BorderRadius.circular(6), border: todo ? Border.all(color: t.border) : null),
      child: Text(label ?? statusLabels[status] ?? status, style: GoogleFonts.interTight(color: todo ? t.text2 : Colors.black, fontSize: 12, fontWeight: FontWeight.w500)),
    );
  }
}

/// A small solid coloured tag, like the web app's.
class Tag extends StatelessWidget {
  const Tag(this.text, this.color, {super.key, this.icon});
  final String text;
  final Color color;
  final IconData? icon;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
        decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(6)),
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (icon != null) ...[Icon(icon, size: 12, color: Colors.black), const SizedBox(width: 4)],
          Text(text, style: GoogleFonts.interTight(fontSize: 12, fontWeight: FontWeight.w500, color: Colors.black)),
        ]),
      );
}

/// The project's logo (loaded only when shown) or its first letter on a brand colour, like the dashboard's avatar.
class ProjectAvatar extends StatefulWidget {
  const ProjectAvatar({super.key, required this.api, required this.projectId, required this.name, required this.hasLogo, this.size = 40});
  final Api api;
  final String projectId;
  final String name;
  final bool hasLogo;
  final double size;

  @override
  State<ProjectAvatar> createState() => _ProjectAvatarState();
}

class _ProjectAvatarState extends State<ProjectAvatar> {
  ({String url, Map<String, String> headers})? _logo;

  @override
  void initState() {
    super.initState();
    if (widget.hasLogo) widget.api.logo(widget.projectId).then((l) => mounted ? setState(() => _logo = l) : null).catchError((_) {});
  }

  @override
  Widget build(BuildContext context) {
    const colors = [brandPink, brandViolet, brandOrange, brandMint, brandSky, brandYellow];
    final color = colors[widget.name.codeUnits.fold<int>(0, (a, b) => a + b) % colors.length];
    final letter = Container(
      width: widget.size,
      height: widget.size,
      alignment: Alignment.center,
      decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(widget.size * 0.28)),
      child: Text(widget.name.isEmpty ? '?' : widget.name.characters.first.toUpperCase(), style: GoogleFonts.interTight(fontSize: widget.size * 0.45, fontWeight: FontWeight.w600, color: Colors.black)),
    );
    final logo = _logo;
    if (logo == null) return letter;
    return ClipRRect(
      borderRadius: BorderRadius.circular(widget.size * 0.28),
      child: Image.network(logo.url, headers: logo.headers, width: widget.size, height: widget.size, fit: BoxFit.cover, errorBuilder: (_, __, ___) => letter),
    );
  }
}

/// Claude writes Markdown. This shows it rendered: headings, lists, code, tables and links, in the app's look.
class MarkdownText extends StatelessWidget {
  const MarkdownText(this.data, {super.key, this.color, this.fontSize = 14});
  final String data;
  final Color? color;
  final double fontSize;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final base = GoogleFonts.interTight(fontSize: fontSize, height: 1.45, color: color ?? t.text);
    final mono = GoogleFonts.robotoMono(fontSize: fontSize - 1.5, color: color ?? t.text);
    return MarkdownBody(
      data: data,
      selectable: true,
      softLineBreak: true,
      onTapLink: (_, href, __) {
        if (href != null) launchUrl(Uri.parse(href), mode: LaunchMode.externalApplication);
      },
      styleSheet: MarkdownStyleSheet(
        p: base,
        h1: base.copyWith(fontSize: fontSize + 5, fontWeight: FontWeight.w600),
        h2: base.copyWith(fontSize: fontSize + 3, fontWeight: FontWeight.w600),
        h3: base.copyWith(fontSize: fontSize + 1, fontWeight: FontWeight.w600),
        h4: base.copyWith(fontWeight: FontWeight.w600),
        strong: base.copyWith(fontWeight: FontWeight.w600),
        em: base.copyWith(fontStyle: FontStyle.italic),
        listBullet: base,
        a: base.copyWith(color: brandViolet, decoration: TextDecoration.underline),
        code: mono.copyWith(backgroundColor: t.bgTertiary),
        codeblockPadding: const EdgeInsets.all(10),
        codeblockDecoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(8), border: Border.all(color: t.border)),
        blockquote: base.copyWith(color: t.text3),
        blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: t.borderStrong, width: 3))),
        blockquotePadding: const EdgeInsets.only(left: 10),
        horizontalRuleDecoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
        tableHead: base.copyWith(fontWeight: FontWeight.w600),
        tableBody: base,
        tableBorder: TableBorder.all(color: t.border),
        tableCellsPadding: const EdgeInsets.all(6),
        blockSpacing: 8,
      ),
    );
  }
}

void toast(BuildContext context, String text, {SnackBarAction? action}) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(text), action: action, duration: const Duration(seconds: 6)));
}

String ago(DateTime? at) {
  if (at == null) return '';
  final d = DateTime.now().difference(at);
  if (d.inMinutes < 1) return 'now';
  if (d.inHours < 1) return '${d.inMinutes}m';
  if (d.inDays < 1) return '${at.hour.toString().padLeft(2, '0')}:${at.minute.toString().padLeft(2, '0')}';
  if (d.inDays < 2) return 'Yesterday';
  return '${at.day}/${at.month}';
}
