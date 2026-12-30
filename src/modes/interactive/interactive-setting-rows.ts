// Interactive setting rows — pure functions, không phụ thuộc instance state.
// Đọc từ SettingsManager (settings object) và trả về SettingRow[] cho bảng /settings.
import type { SettingRow } from './types.js';

const THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const DEFAULT_AUTOCOMPLETE_MAX_VISIBLE = 8;
const DEFAULT_IMAGE_WIDTH_CELLS = 60;

/** Các dòng cài đặt chung (theme, hide thinking block). */
export function buildGeneralSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'theme',
      label: 'Chủ đề',
      value: pickSetting(settings.getTheme, 'dark'),
      description: 'Màu của transcript và viền',
      values: ['dark', 'light'],
    },
    {
      id: 'hideThinkingBlock',
      label: 'Ẩn khối thinking',
      value: boolLabel(settings.getHideThinkingBlock, false),
      description: 'Thu gọn toàn bộ reasoning khi hiện',
      values: ['tắt', 'bật'],
    },
  ];
}

/** Các dòng cài đặt model (default thinking level, provider, model). */
export function buildModelSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'defaultThinkingLevel',
      label: 'Cấp độ suy nghĩ mặc định',
      value: pickSetting(settings.getDefaultThinkingLevel, 'off'),
      description: 'Mức suy luận cho mô hình mới',
      values: THINKING_LEVELS,
    },
    {
      id: 'defaultProvider',
      label: 'Provider mặc định',
      value: pickSetting(settings.getDefaultProvider, '(theo cấu hình)'),
    },
    {
      id: 'defaultModel',
      label: 'Model mặc định',
      value: pickSetting(settings.getDefaultModel, '(theo cấu hình)'),
    },
  ];
}

/** Các dòng cài đặt steer/follow-up. */
export function buildSteeringSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'steeringMode',
      label: 'Chế độ steer',
      value: pickSetting(settings.getSteeringMode, 'all'),
      description: 'Đưa tin nhắn vào giữa lượt',
      values: ['all', 'one-at-a-time'],
    },
    {
      id: 'followUpMode',
      label: 'Chế độ follow-up',
      value: pickSetting(settings.getFollowUpMode, 'all'),
      description: 'Tin nhắn xếp hàng sau lượt',
      values: ['all', 'one-at-a-time'],
    },
  ];
}

/** Các dòng cài đặt compaction. */
export function buildCompactionSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'compactionEnabled',
      label: 'Tự động nén ngữ cảnh',
      value: boolLabel(settings.getCompactionEnabled, true),
      values: ['tắt', 'bật'],
    },
    {
      id: 'compactionSummarize',
      label: 'Nén ngữ cảnh bằng LLM',
      value: boolLabel(settings.getCompactionSummarize, true),
      description: 'Gọi LLM thật để tóm tắt (tắt = dùng bản tóm tắt stub)',
      values: ['tắt', 'bật'],
    },
  ];
}

/** Các dòng cài đặt retry. */
export function buildRetrySettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'retryEnabled',
      label: 'Tự động thử lại',
      value: boolLabel(settings.getRetryEnabled, true),
      values: ['tắt', 'bật'],
    },
  ];
}

/** Các dòng cài đặt editor. */
export function buildEditorSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'showImages',
      label: 'Hiện ảnh trong kết quả tool',
      value: boolLabel(settings.getShowImages, true),
      values: ['tắt', 'bật'],
    },
    {
      id: 'editorPaddingX',
      label: 'Đệm ngang ô nhập',
      value: pickSetting(settings.getEditorPaddingX, 1),
    },
    {
      id: 'autocompleteMaxVisible',
      label: 'Số dòng gợi ý tối đa',
      value: pickSetting(
        settings.getAutocompleteMaxVisible,
        DEFAULT_AUTOCOMPLETE_MAX_VISIBLE,
      ),
    },
    {
      id: 'autocompleteProvider',
      label: 'Nguồn gợi ý đường dẫn',
      value: pickSetting(settings.getAutocompleteProvider, 'fd'),
    },
  ];
}

/** Các dòng cài đặt shell. */
export function buildShellSettingRows(settings: any): SettingRow[] {
  return [
    {
      id: 'shellPath',
      label: 'Đường dẫn shell',
      value: pickSetting(settings.getShellPath, '(mặc định)'),
    },
    {
      id: 'shellCommandPrefix',
      label: 'Tiền tố lệnh shell',
      value: pickSetting(settings.getShellCommandPrefix, '(không)'),
    },
  ];
}

/** Các dòng cài đặt misc (phần 1). */
export function buildMiscSettingRowsPart1(settings: any): SettingRow[] {
  return [
    {
      id: 'showTerminalProgress',
      label: 'Thanh tiến độ terminal',
      value: boolLabel(settings.getShowTerminalProgress, true),
      values: ['tắt', 'bật'],
    },
    {
      id: 'quietStartup',
      label: 'Khởi động im lặng',
      value: boolLabel(settings.getQuietStartup, false),
      values: ['tắt', 'bật'],
    },
    {
      id: 'doubleEscapeAction',
      label: 'Nhấn Esc 2 lần',
      value: pickSetting(settings.getDoubleEscapeAction, 'tree'),
      description: 'Ô nhập rỗng: mở cây phiên hoặc fork',
      values: ['tree', 'fork', 'none'],
    },
    {
      id: 'enableSkillCommands',
      label: 'Bật lệnh skill',
      value: boolLabel(settings.getEnableSkillCommands, true),
      values: ['tắt', 'bật'],
    },
  ];
}

/** Các dòng cài đặt misc (phần 2). */
export function buildMiscSettingRowsPart2(settings: any): SettingRow[] {
  return [
    {
      id: 'transport',
      label: 'Transport',
      value: pickSetting(settings.getTransport, 'sse'),
      values: ['sse', 'websocket', 'polling'],
    },
    {
      id: 'imageWidthCells',
      label: 'Chiều rộng ảnh (cells)',
      value: pickSetting(settings.getImageWidthCells, DEFAULT_IMAGE_WIDTH_CELLS),
    },
    {
      id: 'clearOnShrink',
      label: 'Xóa màn hình khi thu nhỏ',
      value: boolLabel(settings.getClearOnShrink, true),
      values: ['tắt', 'bật'],
    },
    {
      id: 'showHardwareCursor',
      label: 'Con trỏ phần cứng',
      value: boolLabel(settings.getShowHardwareCursor, false),
      values: ['tắt', 'bật'],
    },
  ];
}

/** Toàn bộ dòng cài đặt cho bảng /settings. */
export function buildAllSettingRows(settings: any): SettingRow[] {
  return [
    ...buildGeneralSettingRows(settings),
    ...buildModelSettingRows(settings),
    ...buildSteeringSettingRows(settings),
    ...buildCompactionSettingRows(settings),
    ...buildRetrySettingRows(settings),
    ...buildEditorSettingRows(settings),
    ...buildShellSettingRows(settings),
    ...buildMiscSettingRowsPart1(settings),
    ...buildMiscSettingRowsPart2(settings),
  ];
}

/** Đọc giá trị từ getter của settings, trả về fallback nếu không có. */
export function pickSetting(
  fn: (() => unknown) | undefined,
  fallback: string | boolean | number,
): string {
  try {
    const value = fn?.();
    if (value === undefined || value === null || value === '') return String(fallback);
    return typeof value === 'string' ? value : JSON.stringify(value);
  } catch {
    return String(fallback);
  }
}

/** Đọc giá trị boolean từ getter, trả về 'bật'/'tắt'. */
export function boolLabel(
  fn: (() => unknown) | undefined,
  fallback: boolean,
): string {
  return pickSetting(fn, fallback) === 'true' ? 'bật' : 'tắt';
}
