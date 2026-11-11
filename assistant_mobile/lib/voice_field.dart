import 'package:flutter/material.dart';

import 'theme.dart';
import 'voice.dart';
import 'widgets.dart';

/// A text box with a mic button: speak and the words are added to the end of what is already written, so you can type
/// and talk in any order.
class VoiceTextField extends StatefulWidget {
  const VoiceTextField({super.key, required this.controller, required this.label, this.hint, this.minLines = 3, this.maxLines = 8});
  final TextEditingController controller;
  final String label;
  final String? hint;
  final int minLines;
  final int maxLines;

  @override
  State<VoiceTextField> createState() => _VoiceTextFieldState();
}

class _VoiceTextFieldState extends State<VoiceTextField> {
  final _voice = VoiceInput();
  bool _listening = false;
  String _before = '';

  @override
  void dispose() {
    _voice.stop();
    super.dispose();
  }

  Future<void> _toggle() async {
    if (_listening) {
      await _voice.stop();
      return;
    }
    final c = widget.controller;
    _before = c.text.trim().isEmpty ? '' : '${c.text.trimRight()} ';
    setState(() => _listening = true);
    final ok = await _voice.start(
      onText: (text, _) => c.value = TextEditingValue(text: '$_before$text', selection: TextSelection.collapsed(offset: '$_before$text'.length)),
      onDone: () => mounted ? setState(() => _listening = false) : null,
    );
    if (!ok && mounted) {
      setState(() => _listening = false);
      toast(context, 'Voice needs the microphone and speech recognition allowed for this app.');
    }
  }

  @override
  Widget build(BuildContext context) {
    return TextField(
      controller: widget.controller,
      minLines: widget.minLines,
      maxLines: widget.maxLines,
      textCapitalization: TextCapitalization.sentences,
      decoration: InputDecoration(
        labelText: widget.label,
        hintText: widget.hint,
        alignLabelWithHint: true,
        border: const OutlineInputBorder(),
        suffixIcon: IconButton(icon: Icon(_listening ? Icons.mic : Icons.mic_none, color: _listening ? brandOrange : null), tooltip: _listening ? 'Stop listening' : 'Speak instead of typing', onPressed: _toggle),
      ),
    );
  }
}
