/**
 * Shared UI Constants
 * Centralized constants to avoid magic numbers across the codebase.
 * Per AGENTS.md: No magic constants - use named constants.
 */

// Terminal default dimensions
export const DEFAULT_TERMINAL_WIDTH = 80;
export const DEFAULT_TERMINAL_HEIGHT = 24;

// Viewport defaults
export const DEFAULT_VIEWPORT_HEIGHT = 20;
export const DEFAULT_VIEWPORT_WIDTH = 80;

// Padding and spacing
export const DEFAULT_PADDING_X = 2;
export const DEFAULT_PADDING_Y = 1;
export const DEFAULT_MARGIN = 4;

// Truncation and display
export const TRUNCATE_ELLIPSIS = '...';
export const MIN_TRUNCATE_WIDTH = 10;
export const MAX_LINE_PREVIEW = 80;
export const MAX_TOOL_PREVIEW_CHARS = 20;

// Timeouts (ms)
export const DEFAULT_TIMEOUT_MS = 30_000;
export const SESSION_SELECTOR_REFRESH_MS = 60_000;
export const DEBOUNCE_MS = 300;

// Animation and UI
export const LOADER_FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
export const FLASH_DURATION_MS = 100;
export const MAX_NESTED_DEPTH = 3;

// Armin animation
export const ARMIN_WIDTH = 31;
export const ARMIN_HEIGHT = 36;
export const BIT_WIDTH = 8;
export const ARMIN_BYTES_PER_ROW = 4; // Math.ceil(ARMIN_WIDTH / BIT_WIDTH)
export const ARMIN_DISPLAY_HEIGHT = 18; // Math.ceil(ARMIN_HEIGHT / 2)
export const ARMIN_TYPEWRITER_CHARS_PER_FRAME = 3;
export const ARMIN_FADE_CHARS_PER_FRAME = 15;
export const ARMIN_DISSOLVE_CHARS_PER_FRAME = 20;
export const ARMIN_CRT_GLITCH_FRAMES = 8;
export const ARMIN_GLITCH_FPS = 60;
export const ARMIN_NORMAL_FPS = 30;
export const ARMIN_GLITCH_SHIFT_RANGE = 3;
export const ARMIN_GLITCH_SWAP_PROBABILITY = 0.3;
export const ARMIN_GLITCH_ROW_SWAP_PROBABILITY = 0.2;
export const ARMIN_RAIN_DROP_START_RANGE = 2; // multiplier for DISPLAY_HEIGHT
export const ARMIN_RAIN_DROP_RESET_OFFSET = 5;
export const ARMIN_MESSAGE = "ARMIN SAYS HI";

// File and content limits
export const MAX_FILE_LINES = 300;
export const MAX_FUNCTION_LINES = 50;
export const MAX_COMPLEXITY = 10;
export const MAX_STATEMENTS = 50;
export const MAX_NESTED_CALLBACKS = 3;

// Retry and circuit breaker
export const DEFAULT_MAX_RETRIES = 5;
export const DEFAULT_BASE_DELAY_MS = 2000;
export const DEFAULT_MAX_DELAY_MS = 30_000;
export const CIRCUIT_BREAKER_THRESHOLD = 5;
export const CIRCUIT_BREAKER_TIMEOUT_MS = 60_000;
export const CIRCUIT_BREAKER_HALF_OPEN_MAX = 3;

// Content truncation
export const BYTES_PER_KIB = 1024;
export const DEFAULT_MAX_BYTES = BYTES_PER_KIB * BYTES_PER_KIB; // 1MB
export const DEFAULT_MAX_LINES = 10000;

// PR limits
export const MAX_PR_LINES = 500;

// Scroll and virtual list
export const SCROLL_OFFSET_DEFAULT = 0;

// TreeSelector
/** Half-block character width multiplier for tree indent */
export const TREE_INDENT_MULTIPLIER = 3;
/** Gutter width for tree connectors */
export const TREE_GUTTER_WIDTH = 2;
/** Minimum visible rows in TreeSelector */
export const TREE_MIN_VISIBLE_ROWS = 5;
/** Tree connector position offsets */
export const TREE_CONNECTOR_OFFSET = 1;
/** Tree fold/unfold icons */
export const TREE_FOLD_ICON_CLOSED = "⊞";
export const TREE_FOLD_ICON_OPEN = "⊟";
/** Tree search highlight */
export const TREE_SEARCH_CURSOR = "› ";
/** Tree path marker */
export const TREE_PATH_MARKER = "• ";
/** Tree copy offset for negative indices */
export const TREE_COPY_OFFSET = -2;
/** Tree max label timestamp threshold */
export const TREE_LABEL_TIME_THRESHOLD = 3;

// SessionSelector
/** SessionSelector default width */
export const SESSION_SELECTOR_DEFAULT_WIDTH = 80;
/** SessionSelector max visible rows */
export const SESSION_SELECTOR_MAX_VISIBLE = 10;
/** SessionSelector min truncate width */
export const SESSION_SELECTOR_MIN_TRUNCATE_WIDTH = 10;
/** SessionSelector max age thresholds */
export const SESSION_SELECTOR_AGE_MINUTES = 60;
export const SESSION_SELECTOR_AGE_HOURS = 24;
export const SESSION_SELECTOR_AGE_DAYS = 7;
export const SESSION_SELECTOR_AGE_WEEKS = 30;
export const SESSION_SELECTOR_AGE_YEARS = 365;
/** SessionSelector path truncate thresholds */
export const SESSION_SELECTOR_PATH_TRUNCATE_24 = 24;
export const SESSION_SELECTOR_PATH_TRUNCATE_30 = 30;
export const SESSION_SELECTOR_PATH_TRUNCATE_7 = 7;
export const SESSION_SELECTOR_PATH_TRUNCATE_365 = 365;

// Transcript
/** Transcript default line limit */
export const TRANSCRIPT_DEFAULT_LINE_LIMIT = 20;
/** Transcript max line length */
export const TRANSCRIPT_MAX_LINE_LENGTH = 80;

// MarkdownRenderer
/** MarkdownRenderer code fence delimiter length */
export const MARKDOWN_CODE_FENCE_LENGTH = 3;
/** MarkdownRenderer default indent */
export const MARKDOWN_DEFAULT_INDENT = 4;
/** MarkdownRenderer list indent */
export const MARKDOWN_LIST_INDENT = 2;
/** MarkdownRenderer max table cell width */
export const MARKDOWN_MAX_TABLE_CELL_WIDTH = 40;
/** MarkdownRenderer default wrap width */
export const MARKDOWN_DEFAULT_WRAP_WIDTH = 80;
/** MarkdownRenderer blockquote indent */
export const MARKDOWN_BLOCKQUOTE_INDENT = 20;

// Memory Retrieval
/** Memory retrieval recency threshold: 6 hours */
export const MEMORY_RECENCY_6_HOURS = 6;
/** Memory retrieval recency threshold: 24 hours */
export const MEMORY_RECENCY_24_HOURS = 24;
/** Memory retrieval recency threshold: 72 hours (3 days) */
export const MEMORY_RECENCY_72_HOURS = 72;
/** Memory retrieval recency threshold: 168 hours (1 week) */
export const MEMORY_RECENCY_168_HOURS = 168;

/** Maximum visible items in ScopedModelsSelector */
export const SCOPED_MODELS_MAX_VISIBLE = 8;

// Selectors and menus
export const MENU_ITEM_HEIGHT = 1;
export const SELECTOR_TIMEOUT_DEFAULT = 30_000;
export const SELECTOR_VISIBLE_COUNT = 10;
export const SETTINGS_VISIBLE_COUNT = 12;
export const SETTINGS_MAX_LABEL_WIDTH = 36;
export const SETTINGS_VALUE_MIN_WIDTH = 4;
export const SETTINGS_VALUE_PADDING = 6;
export const CONFIG_MAX_VISIBLE = 12;
export const CONFIG_FLASH_DURATION_MS = 1500;
export const CONFIG_PAGE_JUMP = 10;
export const CONFIG_PATH_TRUNCATE_THRESHOLD = 30;
export const CONFIG_PATH_TRUNCATE_KEEP = 29;
export const PRINTABLE_CHAR_MIN = 32;

// Diff and patch
export const DIFF_CONTEXT_LINES = 3;
export const MAX_DIFF_LINES = 1500;

// Theme and styling
export const STATUS_INDICATOR_WIDTH = 40;

// Thinking and streaming
export const THINKING_BLOCK_MAX_LINES = 20;
export const COLLAPSED_ARGS_CHARS = 50;

/** AssistantMessage defaults */
export const ASSISTANT_MESSAGE_DEFAULT_WIDTH = 80;
export const ASSISTANT_MESSAGE_MIN_CONTENT_WIDTH = 20;

/** ToolExecution defaults */
export const TOOL_EXECUTION_DEFAULT_WIDTH = 80;
export const TOOL_EXECUTION_FALLBACK_PREVIEW_LINES = 10;

/** CMDInappExecution (!cmd / !!cmd in-app) defaults */
export const CMD_INAPP_EXECUTION_DEFAULT_WIDTH = 80;
export const CMD_INAPP_EXECUTION_PREVIEW_LINES = 20;
export const CMD_INAPP_EXECUTION_MAX_LINES = 2000;
export const CMD_INAPP_EXECUTION_MAX_BYTES = 51200;

/** ModelSelector defaults */
export const MODEL_SELECTOR_DEFAULT_WIDTH = 80;
export const MODEL_SELECTOR_MAX_VISIBLE = 10;
export const MODEL_SELECTOR_TITLE_PADDING = 20;
export const MODEL_SELECTOR_PAGINATION_THRESHOLD = 20;

/** InteractiveMode defaults */
export const INTERACTIVE_MODE_SIGINT_DEBOUNCE_MS = 500;
export const INTERACTIVE_MODE_SHUTDOWN_TIMEOUT_MS = 30_000;
export const INTERACTIVE_MODE_SIGTERM_CODE = 129;

/** Provider brand defaults */
export const PROVIDER_BRAND_ICON_WIDTH = 3;

/** TreeSelector defaults */
export const TREE_LABEL_TIMESTAMP_THRESHOLD = -2;

/** Common UI defaults */
export const DEFAULT_TERMINAL_WIDTH_80 = 80;
export const DEFAULT_TERMINAL_WIDTH_20 = 20;
export const DEFAULT_ANIMATION_FRAME_MS_50 = 50;
export const STATUS_INDICATOR_WIDTH_40 = 40;
export const FLASH_DURATION_MS_3 = 3;
export const ALERT_OVERLAY_WIDTH = 80;
export const PROMPT_WIDTH_80 = 80;
export const EDITOR_WIDTH_80 = 80;
export const PROMPT_PADDING_20 = 20;
export const FLASH_DURATION_MS_500 = 500;
export const SHUTDOWN_TIMEOUT_MS_30 = 30_000;
export const MERMAID_FUNCTION_MAX_LINES = 51;