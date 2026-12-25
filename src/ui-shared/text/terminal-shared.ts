// terminal-shared - hằng số và tiện ích dùng chung cho các module xử lý terminal text
export const ESC_CODE = 0x1b;
export const BEL_CODE = 0x07;
export const TAB_CODE = 0x09;
export const CR_CODE = 0x0d;
export const SPACE_CODE = 0x20;
export const TILDE_CODE = 0x7e;
export const TAB_WIDTH = 3;

export const ESC = "\x1b";
export const BEL = "\x07";
export const ST = "\x1b\\";
export const OSC8_PREFIX = "\x1b]8;";

export const graphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
