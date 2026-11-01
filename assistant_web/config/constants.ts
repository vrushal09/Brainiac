export const DATA_DIR_NAME = "assistant_db";
export const LOCAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1)(:\d+)?$/;

export const CLAUDE_TIMEOUT_MS = 240_000;
export const PROCESS_TIMEOUT_MS = 15_000;
export const FOLDER_DIALOG_TIMEOUT_MS = 300_000;

export const MAX_SESSIONS = 20;
export const MAX_MESSAGE_CHARS = 700;
export const MAX_SESSION_CHARS = 6_000;
export const MIN_SESSION_MESSAGES = 2;

export const SLACK_API_URL = "https://slack.com/api";
export const SLACK_PAGE_SIZE = 50;
export const SLACK_AUTHORIZE_URL = "https://slack.com/oauth/v2/authorize";
export const SLACK_USER_SCOPE = "search:read";
export const MAX_SLACK_CANDIDATES = 80;

export const PLANE_API_URL = "https://api.plane.so/api/v1";
export const PLANE_WEB_URL = "https://app.plane.so";
export const PLANE_AUTH_URL = "https://api.plane.so/auth/o";
export const PLANE_PAGE_SIZE = 100;
export const MAX_PLANE_PAGES = 3;
export const MAX_PLANE_PROJECTS = 20;

export const PROJECT_NAME_MAX = 60;
export const PROJECT_DESCRIPTION_MAX = 300;
export const PROJECT_LOGO_MAX_CHARS = 150_000;
export const LOGO_PIXELS = 128;
export const OAUTH_STATE_TTL_MS = 600_000;
export const OAUTH_CALLBACK_PATH = "/api/oauth_callback";
export const OAUTH_ERROR_MAX = 200;
export const TOKEN_REFRESH_MARGIN_MS = 60_000;
export const MS_PER_SECOND = 1000;
export const SECRET_KEY_BYTES = 32;

export const ANALYZE_TIMEOUT_MS = 300_000;
export const CODE_TIMEOUT_MS = 1_200_000;
export const GIT_TIMEOUT_MS = 120_000;
export const COMMAND_BUFFER_BYTES = 10_000_000;
export const PR_BRANCH_PREFIX = "assistant/";
export const BRANCH_SLUG_MAX = 40;
export const COMMIT_TITLE_MAX = 72;
export const PR_POLL_MS = 2000;
export const PR_READ_TOOLS = "Read,Glob,Grep";
export const PR_CODE_TOOLS = "Read,Glob,Grep,Edit,Write";

export const SESSION_TURN_TIMEOUT_MS = 3_600_000;
export const SESSION_WAIT_MS = 86_400_000;
export const INBOX_POLL_MS = 1_000;
export const CHAT_POLL_MS = 1_500;
export const CHAT_TEXT_MAX = 8_000;
export const TOOL_LINE_MAX = 160;
export const TEST_TIMEOUT_MS = 900_000;
export const INSTALL_TIMEOUT_MS = 900_000;
export const TEST_OUTPUT_TAIL = 3_000;
export const TEST_FIX_ROUNDS = 2;
export const PREVIEW_BUILD_TIMEOUT_MS = 900_000;
export const PREVIEW_START_MS = 120_000;
export const PREVIEW_PROBE_MS = 500;
export const PREVIEW_TAIL = 1_200;
export const WEB_URL = "http://localhost:3210";
export const AGENT_TOOLS = "Read,Glob,Grep,Edit,Write,Bash,WebFetch";
export const AGENT_BLOCKED = [
  "Bash(git push:*)", "Bash(git remote:*)", "Bash(gh pr merge:*)", "Bash(gh auth:*)",
  // Claude may use the whole PC, but never the places that hold keys, tokens and passwords.
  "Read(**/secrets.json)", "Edit(**/secrets.json)", "Read(**/.ssh/**)", "Edit(**/.ssh/**)", "Read(**/.env)", "Read(**/.env.*)",
];
