import 'dart:async';

import 'package:flutter_tts/flutter_tts.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'package:speech_to_text/speech_to_text.dart';

/// Talk instead of type: the phone's own speech recognition turns your voice into text, live, in the chat box and in search.
///
/// Android ends a recognition session by itself after a short pause, and a session's last result can arrive after it has
/// already stopped. So one dictation here is several sessions in a row: each one's words are kept, the next session
/// starts by itself until you press stop (or stay quiet for a while), and a result from an older session is ignored.
/// That is what stops the text from being cut off halfway or pasted in twice.
class VoiceInput {
  // The plugin is one object for the whole app, and it keeps the status handlers of its first initialize. So the
  // handlers are set once here and passed on to whichever field is listening right now.
  static final SpeechToText _speech = SpeechToText();
  static bool _ready = false;
  static VoiceInput? _active;

  static const _quietSessionsToStop = 2; // two sessions in a row with no words: you have stopped talking
  static const _maxDictation = Duration(minutes: 5);

  void Function(String text, bool finalResult)? _onText;
  void Function()? _onDone;
  final List<String> _kept = []; // finished sessions, in order
  String _current = ''; // the session that is listening now
  int _session = 0;
  int _quiet = 0;
  bool _wanted = false; // true from start until you stop
  bool _open = false; // a session is listening; Android reports its end more than once
  DateTime _startedAt = DateTime.now();

  bool get listening => _wanted;

  String get _text => joinSegments([..._kept, _current]);

  /// Starts listening. [onText] gets everything said since start, again whenever it changes ([finalResult] once you
  /// stop). Returns false if the microphone or speech recognition is not allowed or not available on this phone.
  Future<bool> start({required void Function(String text, bool finalResult) onText, void Function()? onDone}) async {
    if (_active != null && _active != this) await _active!.stop();
    if (!_ready) {
      _ready = await _speech.initialize(onStatus: (status) => _active?._status(status), onError: (error) => _active?._error(error.permanent));
    }
    if (!_ready) return false;
    _active = this;
    _onText = onText;
    _onDone = onDone;
    _kept.clear();
    _current = '';
    _quiet = 0;
    _wanted = true;
    _startedAt = DateTime.now();
    await _listen();
    return true;
  }

  Future<void> _listen() async {
    final session = ++_session;
    _current = '';
    _open = true;
    try {
      await _speech.listen(
        onResult: (r) {
          if (session != _session || !_wanted) return; // late words from a session that already ended
          _current = r.recognizedWords;
          _onText?.call(_text, false);
        },
        listenOptions: SpeechListenOptions(partialResults: true, listenMode: ListenMode.dictation, cancelOnError: false, pauseFor: const Duration(seconds: 6), listenFor: const Duration(minutes: 1)),
      );
    } catch (_) {
      _finish();
    }
  }

  // A session ended. Keep its words, then start the next one unless you stopped or have gone quiet.
  void _sessionEnded() {
    if (!_wanted || !_open) return;
    _open = false;
    final words = _current.trim();
    _session++; // anything still coming from the old session is ignored from here
    if (words.isEmpty) {
      _quiet++;
    } else {
      _kept.add(words);
      _quiet = 0;
    }
    _current = '';
    if (_quiet >= _quietSessionsToStop || DateTime.now().difference(_startedAt) > _maxDictation) {
      _finish();
      return;
    }
    // The plugin needs a moment between sessions on some phones.
    Future<void>.delayed(const Duration(milliseconds: 250), () {
      if (_wanted && _active == this && !_speech.isListening) _listen();
    });
  }

  void _status(String status) {
    if (status == 'done' || status == 'notListening') _sessionEnded();
  }

  void _error(bool permanent) {
    if (permanent) {
      _finish(); // the microphone was taken away or recognition is not there
    } else {
      _sessionEnded(); // "no match" or a timeout: just go on with the next session
    }
  }

  void _finish() {
    if (!_wanted) return;
    final words = _current.trim();
    if (words.isNotEmpty) _kept.add(words);
    _current = '';
    _wanted = false;
    _open = false;
    _session++;
    _onText?.call(_text, true);
    final done = _onDone;
    _onText = null;
    _onDone = null;
    if (_active == this) _active = null;
    done?.call();
  }

  /// Stops listening and keeps what was heard.
  Future<void> stop() async {
    if (!_wanted) return;
    _finish();
    await _speech.stop();
  }
}

/// The sessions of one dictation as one text. Some phones repeat the end of the last session at the start of the next
/// one, or say a whole phrase twice in a row; both are taken out.
String joinSegments(List<String> segments) {
  final words = <String>[];
  for (final segment in segments) {
    final next = segment.trim().split(RegExp(r'\s+')).where((w) => w.isNotEmpty).toList();
    if (next.isEmpty) continue;
    // The longest run of words the new session starts with that the text already ends with.
    var overlap = 0;
    for (var n = next.length < words.length ? next.length : words.length; n >= 2; n--) {
      if (_sameWords(words.sublist(words.length - n), next.sublist(0, n))) {
        overlap = n;
        break;
      }
    }
    words.addAll(next.sublist(overlap));
  }
  return collapseRepeats(words.join(' '));
}

/// "send the build send the build" -> "send the build": a phrase of three or more words said twice in a row.
String collapseRepeats(String text) {
  final words = text.split(' ').where((w) => w.isNotEmpty).toList();
  var changed = true;
  while (changed) {
    changed = false;
    for (var n = words.length ~/ 2; n >= 3 && !changed; n--) {
      for (var i = 0; i + 2 * n <= words.length; i++) {
        if (_sameWords(words.sublist(i, i + n), words.sublist(i + n, i + 2 * n))) {
          words.removeRange(i + n, i + 2 * n);
          changed = true;
          break;
        }
      }
    }
  }
  return words.join(' ');
}

bool _sameWords(List<String> a, List<String> b) {
  if (a.length != b.length) return false;
  for (var i = 0; i < a.length; i++) {
    if (a[i].toLowerCase().replaceAll(RegExp(r'[^\w]'), '') != b[i].toLowerCase().replaceAll(RegExp(r'[^\w]'), '')) return false;
  }
  return true;
}

/// Reads Claude's messages aloud. A message is cleaned of Markdown first, so it does not say "asterisk asterisk".
class Speaker {
  Speaker._();
  static final Speaker instance = Speaker._();

  static const _prefKey = 'read_aloud';
  final FlutterTts _tts = FlutterTts();
  bool _ready = false;
  bool autoRead = false;
  String? speakingId;
  final _changes = StreamController<void>.broadcast();
  Stream<void> get changes => _changes.stream;

  Future<void> _init() async {
    if (_ready) return;
    _ready = true;
    await _tts.setSpeechRate(0.5);
    _tts.setCompletionHandler(() {
      speakingId = null;
      _changes.add(null);
    });
    _tts.setCancelHandler(() {
      speakingId = null;
      _changes.add(null);
    });
    final prefs = await SharedPreferences.getInstance();
    autoRead = prefs.getBool(_prefKey) ?? false;
  }

  Future<void> load() => _init();

  Future<void> setAutoRead(bool value) async {
    await _init();
    autoRead = value;
    final prefs = await SharedPreferences.getInstance();
    await prefs.setBool(_prefKey, value);
    if (!value) await stop();
    _changes.add(null);
  }

  Future<void> speak(String id, String markdown) async {
    await _init();
    await _tts.stop();
    speakingId = id;
    _changes.add(null);
    await _tts.speak(plainText(markdown));
  }

  Future<void> stop() async {
    await _tts.stop();
    speakingId = null;
    _changes.add(null);
  }

  /// Markdown to what a person would say: no code blocks, no symbols, links by their words.
  static String plainText(String markdown) {
    var s = markdown;
    s = s.replaceAll(RegExp(r'```[\s\S]*?```'), ' code block. ');
    s = s.replaceAllMapped(RegExp(r'!?\[([^\]]*)\]\([^)]*\)'), (m) => m[1] ?? '');
    s = s.replaceAllMapped(RegExp(r'`([^`]*)`'), (m) => m[1] ?? '');
    s = s.replaceAll(RegExp(r'^\s{0,3}#{1,6}\s*', multiLine: true), '');
    s = s.replaceAll(RegExp(r'^\s*>\s?', multiLine: true), '');
    s = s.replaceAll(RegExp(r'^\s*[-*+]\s+', multiLine: true), '');
    s = s.replaceAll(RegExp(r'[*_~|]{1,3}'), '');
    s = s.replaceAll(RegExp(r'https?://\S+'), 'a link');
    s = s.replaceAll(RegExp(r'\n{2,}'), '. ').replaceAll('\n', ' ');
    return s.replaceAll(RegExp(r'\.\s*\.'), '.').replaceAll(RegExp(r'\s{2,}'), ' ').trim();
  }
}
