import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

// The web app's design, ported: flat and rounded, black and white surfaces, solid colour blocks, Poppins, no shadows.

const brandPink = Color(0xFFE9E8E4); // soft grey (old name kept so older screens still compile)
const brandViolet = Color(0xFF3B6CF0); // links
const brandOrange = Color(0xFFF0382B); // "needs you" red
const brandMint = Color(0xFF2FA66A); // ready, ok, online
const brandSky = Color(0xFFFFD54F); // progress yellow
const brandYellow = Color(0xFFFFD54F);

/// Colour tokens for one brightness: white, black and warm grey. Red means you are needed, yellow only fills progress bars, green means ready.
class Tok {
  const Tok._(this.bg, this.bgSecondary, this.bgTertiary, this.hover, this.border, this.borderStrong, this.text, this.text2, this.text3, this.text4, this.errorBg, this.errorText, this.errorBorder);
  final Color bg, bgSecondary, bgTertiary, hover, border, borderStrong, text, text2, text3, text4, errorBg, errorText, errorBorder;

  static const light = Tok._(Color(0xFFFFFFFF), Color(0xFFF3F2EF), Color(0xFFE9E8E4), Color(0xFFF8F7F5), Color(0xFFE4E3DE), Color(0xFFC9C8C2), Color(0xFF0D0D0D), Color(0xFF2C2C2A), Color(0xFF5F5E5A), Color(0xFF9B9A95), Color(0xFFFDECEA), Color(0xFFD42A1E), Color(0xFFF7C2BD));
  static const dark = Tok._(Color(0xFF0E0E0E), Color(0xFF1A1A19), Color(0xFF262624), Color(0xFF141413), Color(0xFF2C2C2A), Color(0xFF4A4946), Color(0xFFF4F3EF), Color(0xFFD9D8D3), Color(0xFFA9A8A3), Color(0xFF8D8C87), Color(0xFF3A1311), Color(0xFFFF7B70), Color(0xFF7A271A));

  static Tok of(BuildContext c) => Theme.of(c).brightness == Brightness.dark ? dark : light;
}

ThemeData buildTheme(Brightness brightness) {
  final t = brightness == Brightness.dark ? Tok.dark : Tok.light;
  final base = ThemeData(brightness: brightness, useMaterial3: true);
  final text = GoogleFonts.interTightTextTheme(base.textTheme).apply(bodyColor: t.text, displayColor: t.text);
  final radius = BorderRadius.circular(10);
  return base.copyWith(
    scaffoldBackgroundColor: t.bg,
    textTheme: text,
    colorScheme: ColorScheme.fromSeed(seedColor: brandViolet, brightness: brightness).copyWith(
      primary: t.text,
      onPrimary: t.bg,
      surface: t.bg,
      onSurface: t.text,
      surfaceTint: Colors.transparent,
      outline: t.borderStrong,
      outlineVariant: t.border,
      error: brightness == Brightness.dark ? const Color(0xFFF04438) : const Color(0xFFD92D20),
    ),
    dividerTheme: DividerThemeData(color: t.border, thickness: 1, space: 1),
    appBarTheme: AppBarTheme(backgroundColor: t.bg, surfaceTintColor: Colors.transparent, elevation: 0, scrolledUnderElevation: 0, foregroundColor: t.text),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(backgroundColor: t.text, foregroundColor: t.bg, shape: RoundedRectangleBorder(borderRadius: radius), textStyle: GoogleFonts.interTight(fontSize: 14, fontWeight: FontWeight.w500))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(foregroundColor: t.text2, side: BorderSide(color: t.borderStrong), shape: RoundedRectangleBorder(borderRadius: radius), textStyle: GoogleFonts.interTight(fontSize: 14, fontWeight: FontWeight.w500))),
    textButtonTheme: TextButtonThemeData(style: TextButton.styleFrom(foregroundColor: t.text2, textStyle: GoogleFonts.interTight(fontSize: 14, fontWeight: FontWeight.w500))),
    navigationBarTheme: NavigationBarThemeData(
      backgroundColor: t.bg,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      height: 64,
      indicatorColor: t.text,
      iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? t.bg : t.text4)),
      labelTextStyle: WidgetStateProperty.resolveWith((s) => GoogleFonts.interTight(fontSize: 12, fontWeight: FontWeight.w500, color: s.contains(WidgetState.selected) ? t.text : t.text4)),
    ),
    bottomSheetTheme: BottomSheetThemeData(backgroundColor: t.bg, surfaceTintColor: Colors.transparent, shape: RoundedRectangleBorder(borderRadius: const BorderRadius.vertical(top: Radius.circular(16)), side: BorderSide(color: t.border)), showDragHandle: true),
    dialogTheme: DialogThemeData(backgroundColor: t.bg, surfaceTintColor: Colors.transparent, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: BorderSide(color: t.border))),
    snackBarTheme: SnackBarThemeData(backgroundColor: t.text, contentTextStyle: GoogleFonts.interTight(fontSize: 14, color: t.bg), actionTextColor: t.bg, behavior: SnackBarBehavior.floating, shape: RoundedRectangleBorder(borderRadius: radius)),
    switchTheme: SwitchThemeData(
      thumbColor: WidgetStateProperty.all(Colors.white),
      trackColor: WidgetStateProperty.resolveWith((s) => s.contains(WidgetState.selected) ? brandViolet : t.borderStrong),
      trackOutlineColor: WidgetStateProperty.all(Colors.transparent),
    ),
    progressIndicatorTheme: ProgressIndicatorThemeData(color: t.text),
  );
}

/// The web app's segmented pills: a grey rounded track, the selected one solid black (white in dark mode), with a count.
class Pills<T> extends StatelessWidget {
  const Pills({super.key, required this.values, required this.selected, required this.label, required this.onTap, this.count});
  final List<T> values;
  final T selected;
  final String Function(T) label;
  final void Function(T) onTap;
  final int Function(T)? count;

  @override
  Widget build(BuildContext context) {
    final t = Tok.of(context);
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      padding: const EdgeInsets.symmetric(horizontal: 16),
      child: Container(
        padding: const EdgeInsets.all(2),
        decoration: BoxDecoration(color: t.bgTertiary, borderRadius: BorderRadius.circular(10)),
        child: Row(children: [
          for (final v in values)
            GestureDetector(
              onTap: () => onTap(v),
              behavior: HitTestBehavior.opaque,
              child: Container(
                padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                decoration: BoxDecoration(color: v == selected ? t.text : Colors.transparent, borderRadius: BorderRadius.circular(6)),
                child: Row(children: [
                  Text(label(v), style: GoogleFonts.interTight(fontSize: 13, fontWeight: FontWeight.w500, color: v == selected ? t.bg : t.text3)),
                  if (count != null) ...[
                    const SizedBox(width: 6),
                    Text('${count!(v)}', style: GoogleFonts.interTight(fontSize: 12, color: v == selected ? t.bg : t.text4)),
                  ],
                ]),
              ),
            ),
        ]),
      ),
    );
  }
}

/// A solid colour block with a label and a big number, like the web app's metric strip.
class Metric extends StatelessWidget {
  const Metric(this.title, this.value, this.color, {super.key});
  final String title;
  final int value;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(12)),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          Text(title, style: GoogleFonts.interTight(fontSize: 12, color: Colors.black.withValues(alpha: 0.7))),
          Text('$value', style: GoogleFonts.interTight(fontSize: 26, fontWeight: FontWeight.w600, color: Colors.black, letterSpacing: -0.5)),
        ]),
      );
}
