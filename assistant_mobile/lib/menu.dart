import 'package:flutter/material.dart';
import 'package:pull_down_button/pull_down_button.dart';

/// One row of a menu. Use [MenuAction.divider] for a gap between groups.
class MenuAction {
  const MenuAction(this.title, this.icon, this.onTap, {this.subtitle, this.destructive = false}) : _divider = false;
  const MenuAction.divider()
      : title = '',
        icon = null,
        onTap = null,
        subtitle = null,
        destructive = false,
        _divider = true;

  final String title;
  final String? subtitle;
  final IconData? icon;
  final VoidCallback? onTap;
  final bool destructive;
  final bool _divider;
}

/// The app's menu: a rounded pop-over with an icon, a title and a short explanation on each row (the pull_down_button
/// package). Used instead of the plain Android list menu everywhere.
class AppMenu extends StatelessWidget {
  const AppMenu({super.key, required this.items, this.header, this.icon = Icons.more_vert, this.tooltip = 'Menu'});
  final List<MenuAction> items;
  final String? header; // a quiet line on top, e.g. the build number
  final IconData icon;
  final String tooltip;

  @override
  Widget build(BuildContext context) {
    return PullDownButton(
      itemBuilder: (context) => [
        if (header != null) PullDownMenuTitle(title: Text(header!, textAlign: TextAlign.start)),
        for (final a in items)
          if (a._divider)
            const PullDownMenuDivider.large()
          else
            PullDownMenuItem(title: a.title, subtitle: a.subtitle, icon: a.icon, isDestructive: a.destructive, onTap: a.onTap),
      ],
      buttonBuilder: (context, showMenu) => IconButton(icon: Icon(icon, size: 22), tooltip: tooltip, onPressed: showMenu),
    );
  }
}
