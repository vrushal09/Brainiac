import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

import 'models.dart';
import 'theme.dart';

// The new look, in one place. Every screen is built from these, so every screen has the same header, the same rows, the
// same bottom button and the same words. Nothing here knows about the computer or the network.

TextStyle ts(double size, {FontWeight w = FontWeight.w500, Color? c, double ls = -0.02, double? h}) => GoogleFonts.interTight(fontSize: size, fontWeight: w, color: c, letterSpacing: size * ls, height: h);

/// The five plain states a task can be in. Everything the manager sees is one of these.
enum TaskState { todo, working, needs, ready, stuck, done }

extension TaskStateX on TaskState {
  String get label => const {TaskState.todo: 'Not started', TaskState.working: 'Assistant is working', TaskState.needs: 'Claude has a question', TaskState.ready: 'Ready to approve', TaskState.stuck: 'Needs your help', TaskState.done: 'Done'}[this]!;
  bool get needsYou => this == TaskState.needs || this == TaskState.ready || this == TaskState.stuck;

  Color dot(Tok t) => switch (this) {
        TaskState.working => brandYellow,
        TaskState.needs || TaskState.stuck => brandOrange,
        TaskState.ready => brandMint,
        _ => t.text4,
      };

  Color text(Tok t) => switch (this) {
        TaskState.needs || TaskState.stuck => brandOrange,
        TaskState.ready => brandMint,
        _ => t.text,
      };
}

/// Maps a task and its pull request job to one of the five states.
TaskState stateOf(String status, PrInfo? pr) {
  if (status == 'done') return TaskState.done;
  if (pr != null) {
    if (pr.needsYou) return pr.waitingFor == 'blocked' || pr.waitingFor == 'tests' ? TaskState.stuck : TaskState.needs;
    if (pr.failed) return TaskState.stuck;
    if (pr.active) return TaskState.working;
    if (pr.open) return TaskState.ready;
  }
  if (status == 'blocked') return TaskState.stuck;
  if (status == 'in_progress') return TaskState.working;
  return TaskState.todo;
}

/// How far Claude is, from the step it is on. Only meaningful while it is working.
double progressOf(PrInfo? pr) => switch (pr?.step) {
      'preparing' => 0.08,
      'analyzing' => 0.2,
      'coding' => 0.45,
      'testing' => 0.7,
      'committing' => 0.85,
      'pushing' => 0.92,
      'opening_pr' => 0.96,
      _ => pr == null ? 0 : 0.05,
    };

String phaseOf(TaskState s, PrInfo? pr) => switch (s) {
      TaskState.working => switch (pr?.step) {
          'preparing' => 'Getting ready',
          'analyzing' => 'Reading the project',
          'coding' => 'Writing the code',
          'testing' => 'Checking it works',
          'committing' || 'pushing' || 'opening_pr' => 'Almost done',
          _ => 'Working on it',
        },
      TaskState.needs => 'Waiting for your answer',
      TaskState.ready => 'Waiting for your OK',
      TaskState.stuck => pr?.waitingFor == 'tests' ? 'A check failed' : (pr?.message ?? 'Waiting for you'),
      TaskState.done => 'Finished',
      TaskState.todo => 'Waiting to start',
    };

// ---------------------------------------------------------------- header

/// The one header, on every page: a back button (when there is somewhere to go back to), a grey pill saying where you are,
/// and at most one action on the right. Root pages show a big title instead of the pill.
class AppHeader extends StatelessWidget {
  const AppHeader({super.key, this.pill, this.pillColor, this.pillLeading, this.title, this.titleGrey, this.leading, this.trailing = const [], this.back = false});
  final String? pill;
  final Color? pillColor;
  final Widget? pillLeading; // a project's logo, shown instead of the dot
  final String? title;
  final String? titleGrey;
  final Widget? leading;
  final List<Widget> trailing;
  final bool back;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return SafeArea(
      bottom: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
        child: SizedBox(
          height: 46,
          child: Row(children: [
            if (back) ...[SqButton(icon: Icons.arrow_back, onTap: () => Navigator.of(context).maybePop()), const SizedBox(width: 10)],
            if (leading != null) Expanded(child: Align(alignment: Alignment.centerLeft, child: leading!))
            else if (pill != null)
              Expanded(
                child: Align(
                  alignment: Alignment.centerLeft,
                  child: Container(
                    height: 42,
                    padding: const EdgeInsets.symmetric(horizontal: 16),
                    decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(14)),
                    child: Row(mainAxisSize: MainAxisSize.min, children: [
                      if (pillLeading != null) ...[pillLeading!, const SizedBox(width: 8)] else if (pillColor != null) ...[Container(width: 8, height: 8, decoration: BoxDecoration(color: pillColor, shape: BoxShape.circle)), const SizedBox(width: 8)],
                      Flexible(child: Text(pill!, maxLines: 1, overflow: TextOverflow.ellipsis, style: ts(15, w: FontWeight.w600, c: t.text))),
                    ]),
                  ),
                ),
              )
            else
              Expanded(
                child: Padding(
                  padding: const EdgeInsets.only(left: 4),
                  child: Text.rich(TextSpan(children: [TextSpan(text: title ?? '', style: ts(28, w: FontWeight.w600, c: t.text, ls: -0.04)), if (titleGrey != null) TextSpan(text: ' $titleGrey', style: ts(28, w: FontWeight.w600, c: t.text4, ls: -0.04))])),
                ),
              ),
            for (final w in trailing) Padding(padding: const EdgeInsets.only(left: 8), child: w),
          ]),
        ),
      ),
    );
  }
}

class SqButton extends StatelessWidget {
  const SqButton({super.key, required this.icon, required this.onTap, this.dark = false, this.dot = false, this.size = 42, this.tooltip});
  final IconData icon;
  final VoidCallback? onTap;
  final bool dark;
  final bool dot;
  final double size;
  final String? tooltip;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Tooltip(
      message: tooltip ?? '',
      child: GestureDetector(
        onTap: onTap,
        behavior: HitTestBehavior.opaque,
        child: Container(
          width: size,
          height: size,
          decoration: BoxDecoration(color: dark ? t.text : t.bgSecondary, borderRadius: BorderRadius.circular(size * 0.33)),
          child: Stack(alignment: Alignment.center, children: [
            Icon(icon, size: 20, color: dark ? t.bg : t.text),
            if (dot) Positioned(top: 9, right: 9, child: Container(width: 8, height: 8, decoration: BoxDecoration(color: brandOrange, shape: BoxShape.circle, border: Border.all(color: t.bgSecondary, width: 2)))),
          ]),
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------- page frame

/// A page: header on top, content, an optional bottom button (the "dock"), and the safe areas handled.
class PageFrame extends StatelessWidget {
  const PageFrame({super.key, required this.header, required this.body, this.dock, this.padBottom = true});
  final Widget header;
  final Widget body;
  final Widget? dock;
  final bool padBottom;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Scaffold(
      backgroundColor: t.bg,
      resizeToAvoidBottomInset: false,
      body: Column(children: [header, Expanded(child: body), if (dock != null) dock!]),
    );
  }
}

/// The bottom button area: one big button, same place on every page that has an action.
class Dock extends StatelessWidget {
  const Dock({super.key, required this.child, this.safe = false});
  final Widget child;
  final bool safe; // true when no nav bar sits below (full screen pages)

  @override
  Widget build(BuildContext context) => Padding(padding: EdgeInsets.fromLTRB(16, 8, 16, safe ? MediaQuery.paddingOf(context).bottom + 8 : 4), child: child);
}

class BigButton extends StatelessWidget {
  const BigButton({super.key, required this.label, required this.onTap, this.icon, this.color, this.foreground, this.busy = false, this.height = 64});
  final String label;
  final IconData? icon;
  final VoidCallback? onTap;
  final Color? color;
  final Color? foreground;
  final bool busy;
  final double height;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final disabled = onTap == null;
    final bg = disabled ? t.bgSecondary : (color ?? t.text);
    final fg = disabled ? t.text4 : (foreground ?? (color == null ? t.bg : (color!.computeLuminance() > 0.6 ? t.text : Colors.white)));
    return GestureDetector(
      onTap: busy ? null : onTap,
      behavior: HitTestBehavior.opaque,
      child: Container(
        height: height,
        width: double.infinity,
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(20)),
        alignment: Alignment.center,
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (busy) SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2, color: fg)) else if (icon != null) Icon(icon, size: 18, color: fg),
          if (busy || icon != null) const SizedBox(width: 10),
          Text(label, style: ts(17, w: FontWeight.w600, c: fg)),
        ]),
      ),
    );
  }
}

/// A small button that sits inside a row ("Answer", "Approve", "Look").
class RowButton extends StatelessWidget {
  const RowButton(this.label, {super.key, required this.onTap, this.color, this.icon});
  final String label;
  final VoidCallback onTap;
  final Color? color;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final bg = color ?? t.text;
    final fg = color == null ? t.bg : (color!.computeLuminance() > 0.6 ? t.text : Colors.white);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        height: 40,
        padding: const EdgeInsets.symmetric(horizontal: 16),
        decoration: BoxDecoration(color: bg, borderRadius: BorderRadius.circular(13)),
        alignment: Alignment.center,
        child: Row(mainAxisSize: MainAxisSize.min, children: [
          if (icon != null) ...[Icon(icon, size: 16, color: fg), const SizedBox(width: 5)],
          Text(label, style: ts(14, w: FontWeight.w600, c: fg)),
        ]),
      ),
    );
  }
}

// ---------------------------------------------------------------- text pieces

/// A giant number whose leading zero is grey, as in "04".
class BigNumber extends StatelessWidget {
  const BigNumber(this.value, {super.key, this.size = 132, this.unit});
  final int value;
  final double size;
  final String? unit;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final s = value.toString().padLeft(2, '0');
    final style = ts(size, w: FontWeight.w400, c: t.text, ls: -0.07, h: 0.95);
    return Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
      Text.rich(TextSpan(children: [TextSpan(text: s[0], style: s[0] == '0' ? style.copyWith(color: t.borderStrong) : style), TextSpan(text: s.substring(1), style: style)])),
      if (unit != null) Padding(padding: EdgeInsets.only(left: size * 0.04, bottom: size * 0.14), child: Text(unit!, style: ts(size * 0.3, c: t.text4))),
    ]);
  }
}

class Sec extends StatelessWidget {
  const Sec(this.title, {super.key, this.count, this.open, this.onTap});
  final String title;
  final int? count;
  final bool? open; // null: not collapsible
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return InkWell(
      onTap: onTap,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 26, 18, 6),
        child: Row(children: [
          Text(title, style: ts(21, w: FontWeight.w600, c: t.text, ls: -0.04)),
          if (count != null) Padding(padding: const EdgeInsets.only(left: 8), child: Text('$count', style: ts(15, c: t.text4))),
          const Spacer(),
          if (open != null) AnimatedRotation(turns: open! ? 0.5 : 0, duration: const Duration(milliseconds: 200), child: Icon(Icons.keyboard_arrow_down, color: t.text4)),
        ]),
      ),
    );
  }
}

class StateLine extends StatelessWidget {
  const StateLine(this.state, {super.key, this.label, this.extra = const [], this.size = 14});
  final TaskState state;
  final String? label;
  final List<Widget> extra;
  final double size;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Wrap(spacing: 7, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
      Container(width: size * 0.65, height: size * 0.65, decoration: BoxDecoration(color: state.dot(t), shape: BoxShape.circle, border: state == TaskState.working ? Border.all(color: Colors.black26, width: 1.2) : null)),
      Text(label ?? state.label, style: ts(size, w: FontWeight.w600, c: state.text(t))),
      for (final e in extra) ...[Text('·', style: ts(size, c: t.borderStrong)), e],
    ]);
  }
}

class ThinBar extends StatelessWidget {
  const ThinBar(this.value, {super.key, this.color, this.height = 6});
  final double value;
  final Color? color;
  final double height;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return ClipRRect(
      borderRadius: BorderRadius.circular(height / 2),
      child: Container(
        height: height,
        color: t.bgTertiary,
        alignment: Alignment.centerLeft,
        child: FractionallySizedBox(widthFactor: value.clamp(0.0, 1.0), child: Container(color: color ?? brandYellow)),
      ),
    );
  }
}

/// One task as a row. The same on Today, in a project, and anywhere else tasks are listed.
class TaskTile extends StatelessWidget {
  const TaskTile({super.key, required this.title, required this.state, required this.onTap, this.project, this.extra = const [], this.progress, this.trailing, this.stateLabel, this.done = false});
  final String title;
  final TaskState state;
  final VoidCallback onTap;
  final String? project;
  final List<Widget> extra;
  final double? progress;
  final Widget? trailing;
  final String? stateLabel;
  final bool done;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return InkWell(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.symmetric(vertical: 14),
        decoration: BoxDecoration(border: Border(top: BorderSide(color: t.border))),
        child: Row(children: [
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(17, c: done ? t.text4 : t.text, ls: -0.025, h: 1.2).copyWith(decoration: done ? TextDecoration.lineThrough : null, decorationColor: t.borderStrong)),
              const SizedBox(height: 7),
              StateLine(state, label: stateLabel, extra: [if (project != null) Text(project!, style: ts(14, c: t.text4)), ...extra]),
              if (progress != null && progress! > 0) ...[const SizedBox(height: 9), ThinBar(progress!, color: state == TaskState.stuck ? brandOrange : null)],
            ]),
          ),
          const SizedBox(width: 12),
          trailing ?? Icon(Icons.chevron_right, size: 20, color: t.text4),
        ]),
      ),
    );
  }
}

/// A list of rows inside the standard side padding.
class Rows extends StatelessWidget {
  const Rows({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.symmetric(horizontal: 18), child: Column(children: children));
}

/// A plain row: icon, a title with an optional small line under it, then a chevron or a switch.
class PlainRow extends StatelessWidget {
  const PlainRow({super.key, required this.title, this.subtitle, this.icon, this.onTap, this.switchValue, this.onSwitch, this.destructive = false, this.chevron = true, this.top = true});
  final String title;
  final String? subtitle;
  final IconData? icon;
  final VoidCallback? onTap;
  final bool? switchValue;
  final ValueChanged<bool>? onSwitch;
  final bool destructive;
  final bool chevron;
  final bool top;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    final color = destructive ? brandOrange : t.text;
    return InkWell(
      onTap: onTap ?? (onSwitch == null ? null : () => onSwitch!(!(switchValue ?? false))),
      child: Container(
        constraints: const BoxConstraints(minHeight: 64),
        padding: const EdgeInsets.symmetric(vertical: 12),
        decoration: BoxDecoration(border: top ? Border(top: BorderSide(color: t.border)) : null),
        child: Row(children: [
          if (icon != null) ...[Icon(icon, size: 22, color: color), const SizedBox(width: 14)],
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(title, style: ts(17, w: FontWeight.w600, c: color)),
              if (subtitle != null) Padding(padding: const EdgeInsets.only(top: 3), child: Text(subtitle!, maxLines: 2, overflow: TextOverflow.ellipsis, style: ts(13.5, c: t.text4, ls: 0))),
            ]),
          ),
          if (switchValue != null) Switch(value: switchValue!, onChanged: onSwitch) else if (onTap != null && chevron) Icon(Icons.chevron_right, size: 20, color: t.text4),
        ]),
      ),
    );
  }
}

/// A grey rounded card with a big action row, used for "Find finished work" style entries.
class CardRow extends StatelessWidget {
  const CardRow({super.key, required this.icon, required this.title, required this.subtitle, required this.onTap});
  final IconData icon;
  final String title;
  final String subtitle;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return GestureDetector(
      onTap: onTap,
      child: Container(
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: t.bgSecondary, borderRadius: BorderRadius.circular(22)),
        child: Row(children: [
          Icon(icon, size: 26, color: t.text),
          const SizedBox(width: 14),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(title, style: ts(17, w: FontWeight.w600, c: t.text)), const SizedBox(height: 2), Text(subtitle, style: ts(13.5, c: t.text4, ls: 0))])),
          Icon(Icons.chevron_right, size: 20, color: t.text4),
        ]),
      ),
    );
  }
}

class EmptyNote extends StatelessWidget {
  const EmptyNote(this.text, {super.key, this.icon = Icons.check});
  final String text;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return Padding(padding: const EdgeInsets.all(32), child: Center(child: Column(children: [Icon(icon, size: 26, color: t.text4), const SizedBox(height: 8), Text(text, textAlign: TextAlign.center, style: ts(15, c: t.text4))])));
  }
}

// ---------------------------------------------------------------- the bottom navigation

class NavPill extends StatelessWidget {
  const NavPill({super.key, required this.index, required this.onTap, this.badge = 0});
  final int index;
  final ValueChanged<int> onTap;
  final int badge; // things that need you, shown as a red dot on Today

  @override
  Widget build(BuildContext context) {
    final dark = Theme.of(context).brightness == Brightness.dark;
    final pill = dark ? const Color(0xFF2A2A28) : const Color(0xFF0D0D0D);
    final active = dark ? const Color(0xFFF4F3EF) : Colors.white;
    const items = [(Icons.grid_view_rounded, 'Today'), (Icons.folder_outlined, 'Projects'), (Icons.desktop_windows_outlined, 'Computer')];
    return Padding(
      padding: EdgeInsets.fromLTRB(16, 6, 16, MediaQuery.paddingOf(context).bottom + 12),
      child: Container(
        padding: const EdgeInsets.all(5),
        decoration: BoxDecoration(color: pill, borderRadius: BorderRadius.circular(30)),
        child: Row(children: [
          for (var i = 0; i < items.length; i++)
            Expanded(
              child: GestureDetector(
                onTap: () => onTap(i),
                behavior: HitTestBehavior.opaque,
                child: AnimatedContainer(
                  duration: const Duration(milliseconds: 200),
                  height: 48,
                  decoration: BoxDecoration(color: i == index ? active : Colors.transparent, borderRadius: BorderRadius.circular(24)),
                  alignment: Alignment.center,
                  child: Stack(clipBehavior: Clip.none, children: [
                    Row(mainAxisSize: MainAxisSize.min, children: [
                      Icon(items[i].$1, size: 20, color: i == index ? const Color(0xFF0D0D0D) : const Color(0xFFB4B3AE)),
                      const SizedBox(width: 6),
                      Text(items[i].$2, style: ts(13.5, w: FontWeight.w600, c: i == index ? const Color(0xFF0D0D0D) : const Color(0xFFB4B3AE))),
                    ]),
                    if (i == 0 && badge > 0) Positioned(top: -4, right: -9, child: Container(width: 9, height: 9, decoration: BoxDecoration(color: brandOrange, shape: BoxShape.circle, border: Border.all(color: i == index ? active : pill, width: 2)))),
                  ]),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

/// The brand mark: two tilted pills on black.
class BrandMark extends StatelessWidget {
  const BrandMark({super.key, this.size = 30});
  final double size;

  @override
  Widget build(BuildContext context) {
    return Container(
      width: size,
      height: size,
      decoration: BoxDecoration(color: const Color(0xFF0D0D0D), borderRadius: BorderRadius.circular(size * 0.28)),
      child: CustomPaint(painter: _EyesPainter()),
    );
  }
}

class _EyesPainter extends CustomPainter {
  @override
  void paint(Canvas canvas, Size s) {
    final p = Paint()..color = Colors.white;
    final u = s.width / 64;
    void eye(double cx, double cy) {
      canvas.save();
      canvas.translate(cx * u, cy * u);
      canvas.rotate(-0.244);
      canvas.drawRRect(RRect.fromRectAndRadius(Rect.fromCenter(center: Offset.zero, width: 10 * u, height: 21 * u), Radius.circular(5 * u)), p);
      canvas.restore();
    }

    eye(24, 31.5);
    eye(40, 33.5);
  }

  @override
  bool shouldRepaint(covariant CustomPainter oldDelegate) => false;
}
