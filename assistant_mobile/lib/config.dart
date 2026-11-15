// Set when the app is built, never typed on the phone. assistant_extra/build_phone_app.ps1 does this from the computer's .env.local:
//   flutter build apk --dart-define=ASSISTANT_TOKEN=... [--dart-define=ASSISTANT_URL=...]
// The token is the only thing needed: the phone finds the computer's current address by itself (see api.dart).
// ASSISTANT_URL is an optional fixed address, used only when the automatic lookup finds nothing.
const String kBaseUrl = String.fromEnvironment('ASSISTANT_URL');
const String kToken = String.fromEnvironment('ASSISTANT_TOKEN');

// The build number, set by build_phone_app.ps1 (version 0.1.N, counted per app build, and the commit it was built from).
const String kBuildVersion = String.fromEnvironment('BUILD_VERSION', defaultValue: 'dev');
const String kBuildCommit = String.fromEnvironment('BUILD_COMMIT');
const int kBuildNumber = int.fromEnvironment('BUILD_NUMBER');

bool get isConfigured => kToken.isNotEmpty;
