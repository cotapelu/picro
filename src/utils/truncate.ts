
/**
 * Shared truncation utilities for tool outputs.
 *
 * Truncation is based on two independent limits - whichever is hit first wins:
 * - Line limit (default: 2000 lines)
 * - Byte limit (default: 50KB)
 *
 * Never returns partial lines (except bash tail truncation edge case).
 */
/* eslint-disable complexity */

// Named constants replacing magic numbers
const KILOBYTE = 1024;

/** Số byte UTF-8 của từng độ dài mã hóa. */
const UTF8_1BYTE_LEN = 1;
const UTF8_2BYTE_LEN = 2;
const UTF8_3BYTE_LEN = 3;
const UTF8_4BYTE_LEN = 4;

/** Mã điểm dừng vùng UTF-16 surrogate và giới hạn đó dài mã hóa. */
const UTF16_1BYTE_MAX = 0x7f;
const UTF16_2BYTE_MAX = 0x7ff;
const HIGH_SURROGATE_START = 0xd800;
const HIGH_SURROGATE_END = 0xdbff;
const LOW_SURROGATE_START = 0xdc00;
const LOW_SURROGATE_END = 0xdfff;

/** Số KB cho giới hạn byte mặc định. */
const DEFAULT_MAX_BYTES_KB = 50;

export const DEFAULT_MAX_LINES = 2000;
export const DEFAULT_MAX_BYTES = DEFAULT_MAX_BYTES_KB * KILOBYTE; // 50KB
export const GREP_MAX_LINE_LENGTH = 500; // Max chars per grep match line

export interface TruncationResult {
	/** The truncated content */
	content: string;
	/** Whether truncation occurred */
	truncated: boolean;
	/** Which limit was hit: "lines", "bytes", or null if not truncated */
	truncatedBy: "lines" | "bytes" | null;
	/** Total number of lines in the original content */
	totalLines: number;
	/** Total number of bytes in the original content */
	totalBytes: number;
	/** Number of complete lines in the truncated output */
	outputLines: number;
	/** Number of bytes in the truncated output */
	outputBytes: number;
	/** Whether the last line was partially truncated (only for tail truncation edge case) */
	lastLinePartial: boolean;
	/** Whether the first line exceeded the byte limit (for head truncation) */
	firstLineExceedsLimit: boolean;
	/** The max lines limit that was applied */
	maxLines: number;
	/** The max bytes limit that was applied */
	maxBytes: number;
}

export interface TruncationOptions {
	/** Maximum number of lines (default: 2000) */
	maxLines?: number;
	/** Maximum number of bytes (default: 50KB) */
	maxBytes?: number;
}

interface RuntimeBuffer {
	byteLength(content: string, encoding: "utf8"): number;
}

const runtimeBuffer = (globalThis as { Buffer?: RuntimeBuffer }).Buffer;
const nonAsciiPattern = /[^\x00-\x7f]/;

function utf8ByteLength(content: string): number {
	if (runtimeBuffer) return runtimeBuffer.byteLength(content, "utf8");

	const firstNonAscii = content.search(nonAsciiPattern);
	if (firstNonAscii === -1) return content.length;

	let bytes = firstNonAscii;
	for (let i = firstNonAscii; i < content.length; i++) {
		const code = content.charCodeAt(i);
		if (code <= UTF16_1BYTE_MAX) {
			bytes += UTF8_1BYTE_LEN;
		} else if (code <= UTF16_2BYTE_MAX) {
			bytes += UTF8_2BYTE_LEN;
		} else if (code >= HIGH_SURROGATE_START && code <= HIGH_SURROGATE_END && i + 1 < content.length) {
			const next = content.charCodeAt(i + 1);
			if (next >= LOW_SURROGATE_START && next <= LOW_SURROGATE_END) {
				bytes += UTF8_4BYTE_LEN;
				i++;
			} else {
				bytes += UTF8_3BYTE_LEN;
			}
		} else {
			bytes += UTF8_3BYTE_LEN;
		}
	}
	return bytes;
}

function replaceUnpairedSurrogates(content: string): string {
	let output = "";
	for (let i = 0; i < content.length; i++) {
		const code = content.charCodeAt(i);
		if (code >= HIGH_SURROGATE_START && code <= HIGH_SURROGATE_END) {
			if (i + 1 < content.length) {
				const next = content.charCodeAt(i + 1);
				if (next >= LOW_SURROGATE_START && next <= LOW_SURROGATE_END) {
					const first = content[i];
					const second = content[i + 1];
					if (first !== undefined && second !== undefined) output += first + second;
					i++;
					continue;
				}
			}
			output += "�";
		} else if (code >= LOW_SURROGATE_START && code <= LOW_SURROGATE_END) {
			output += "�";
		} else {
			output += content[i];
		}
	}
	return output;
}

/**
 * Format bytes as human-readable size.
 */
export function formatSize(bytes: number): string {
	if (bytes < KILOBYTE) {
		return `${bytes}B`;
	} else if (bytes < KILOBYTE * KILOBYTE) {
		return `${(bytes / KILOBYTE).toFixed(1)}KB`;
	} else {
		return `${(bytes / (KILOBYTE * KILOBYTE)).toFixed(1)}MB`;
	}
}

/**
 * Truncate content from the head (keep first N lines/bytes).
 * Suitable for file reads where you want to see the beginning.
 *
 * Never returns partial lines. If first line exceeds byte limit,
 * returns empty content with firstLineExceedsLimit=true.
 */
export function truncateHead(content: string, options: TruncationOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = utf8ByteLength(content);
	const lines = content.split("\n");
	const totalLines = lines.length;

	// Check if no truncation needed
	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return buildUnchangedResult({ content, totalLines, totalBytes, maxLines, maxBytes });
	}

	// Check if first line alone exceeds byte limit
	const firstLine = lines[0];
	if (firstLine !== undefined && utf8ByteLength(firstLine) > maxBytes) {
		return buildResult({
			content: "",
			truncated: true,
			truncatedBy: "bytes",
			totalLines,
			totalBytes,
			outputLines: 0,
			outputBytes: 0,
			firstLineExceedsLimit: true,
			maxLines,
			maxBytes,
		});
	}

	const { outputLinesArr, truncatedBy } = collectHeadLines(lines, maxLines, maxBytes);
	const outputContent = outputLinesArr.join("\n");

	return buildResult({
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: outputLinesArr.length,
		outputBytes: utf8ByteLength(outputContent),
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	});
}

/** Kết quả không cắt (đủ lines/bytes) cho truncateHead. */
function buildUnchangedResult(input: {
	content: string;
	totalLines: number;
	totalBytes: number;
	maxLines: number;
	maxBytes: number;
}): TruncationResult {
	return buildResult({
		content: input.content,
		truncated: false,
		truncatedBy: null,
		totalLines: input.totalLines,
		totalBytes: input.totalBytes,
		outputLines: input.totalLines,
		outputBytes: input.totalBytes,
		firstLineExceedsLimit: false,
		maxLines: input.maxLines,
		maxBytes: input.maxBytes,
	});
}

/** Dựng TruncationResult từ các trường bắt buộc và mặc định phần còn lại. */
function buildResult(
	partial: Pick<TruncationResult, "content" | "truncated" | "truncatedBy" | "totalLines" | "totalBytes" | "outputLines" | "outputBytes" | "firstLineExceedsLimit" | "maxLines" | "maxBytes">,
): TruncationResult {
	return { ...partial, lastLinePartial: false };
}

/** Thu thập các dòng đầu tiên vừa với giới hạn lines/bytes. */
function collectHeadLines(
	lines: string[],
	maxLines: number,
	maxBytes: number,
): { outputLinesArr: string[]; truncatedBy: "lines" | "bytes" } {
	const outputLinesArr: string[] = [];
	let outputBytesCount = 0;
	let truncatedBy: "lines" | "bytes" = "lines";

	for (let i = 0; i < lines.length && i < maxLines; i++) {
		const line = lines[i];
		if (line === undefined) continue;
		const lineBytes = utf8ByteLength(line) + (i > 0 ? 1 : 0); // +1 for newline

		if (outputBytesCount + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			break;
		}

		outputLinesArr.push(line);
		outputBytesCount += lineBytes;
	}

	// If we exited due to line limit
	if (outputLinesArr.length >= maxLines && outputBytesCount <= maxBytes) {
		truncatedBy = "lines";
	}

	return { outputLinesArr, truncatedBy };
}

/**
 * Truncate content from the tail (keep last N lines/bytes).
 * Suitable for bash output where you want to see the end (errors, final results).
 *
 * May return partial first line if the last line of original content exceeds byte limit.
 */
export function truncateTail(content: string, options: TruncationOptions = {}): TruncationResult {
	const maxLines = options.maxLines ?? DEFAULT_MAX_LINES;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

	const totalBytes = utf8ByteLength(content);
	const lines = content.split("\n");
	if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
	const totalLines = lines.length;

	// Check if no truncation needed
	if (totalLines <= maxLines && totalBytes <= maxBytes) {
		return {
			content,
			truncated: false,
			truncatedBy: null,
			totalLines,
			totalBytes,
			outputLines: totalLines,
			outputBytes: totalBytes,
			lastLinePartial: false,
			firstLineExceedsLimit: false,
			maxLines,
			maxBytes,
		};
	}

	const { outputLinesArr, truncatedBy, lastLinePartial } = collectTailLines(lines, maxLines, maxBytes);
	const outputContent = outputLinesArr.join("\n");

	return {
		content: outputContent,
		truncated: true,
		truncatedBy,
		totalLines,
		totalBytes,
		outputLines: outputLinesArr.length,
		outputBytes: utf8ByteLength(outputContent),
		lastLinePartial,
		firstLineExceedsLimit: false,
		maxLines,
		maxBytes,
	};
}

/** Thu thập các dòng cuối cùng vừa với giới hạn lines/bytes. */
function collectTailLines(
	lines: string[],
	maxLines: number,
	maxBytes: number,
): {
	outputLinesArr: string[];
	truncatedBy: "lines" | "bytes";
	lastLinePartial: boolean;
} {
	const outputLinesArr: string[] = [];
	let outputBytesCount = 0;
	let truncatedBy: "lines" | "bytes" = "lines";
	let lastLinePartial = false;

	for (let i = lines.length - 1; i >= 0 && outputLinesArr.length < maxLines; i--) {
		const line = lines[i];
		if (line === undefined) break;
		const lineBytes = utf8ByteLength(line) + (outputLinesArr.length > 0 ? 1 : 0); // +1 for newline

		if (outputBytesCount + lineBytes > maxBytes) {
			truncatedBy = "bytes";
			// Edge case: if we have not added ANY lines yet and this line exceeds maxBytes,
			// take the end of the line (partial)
			if (outputLinesArr.length === 0) {
				const truncatedLine = truncateStringToBytesFromEnd(line, maxBytes);
				outputLinesArr.unshift(truncatedLine);
				outputBytesCount = utf8ByteLength(truncatedLine);
				lastLinePartial = true;
			}
			break;
		}

		outputLinesArr.unshift(line);
		outputBytesCount += lineBytes;
	}

	// If we exited due to line limit
	if (outputLinesArr.length >= maxLines && outputBytesCount <= maxBytes) {
		truncatedBy = "lines";
	}

	return { outputLinesArr, truncatedBy, lastLinePartial };
}

/**
 * Truncate a string to fit within a byte limit (from the end).
 * Handles multi-byte UTF-8 characters correctly.
 */
function truncateStringToBytesFromEnd(str: string, maxBytes: number): string {
	if (maxBytes <= 0) return "";

	let outputBytes = 0;
	let start = str.length;
	let needsReplacement = false;
	for (let i = str.length; i > 0; ) {
		let characterStart = i - 1;
		const code = str.charCodeAt(characterStart);
		let characterBytes: number;
		let unpairedSurrogate = false;
		if (code >= LOW_SURROGATE_START && code <= LOW_SURROGATE_END && characterStart > 0) {
			const previous = str.charCodeAt(characterStart - 1);
			if (previous >= HIGH_SURROGATE_START && previous <= HIGH_SURROGATE_END) {
				characterStart--;
				characterBytes = 4;
			} else {
				characterBytes = 3;
				unpairedSurrogate = true;
			}
		} else if (code >= HIGH_SURROGATE_START && code <= LOW_SURROGATE_END) {
			characterBytes = 3;
			unpairedSurrogate = true;
		} else {
			characterBytes = code <= UTF16_1BYTE_MAX ? UTF8_1BYTE_LEN : code <= UTF16_2BYTE_MAX ? UTF8_2BYTE_LEN : UTF8_3BYTE_LEN;
		}
		if (outputBytes + characterBytes > maxBytes) break;
		outputBytes += characterBytes;
		start = characterStart;
		needsReplacement ||= unpairedSurrogate;
		i = characterStart;
	}

	const output = str.slice(start);
	return needsReplacement ? replaceUnpairedSurrogates(output) : output;
}

/**
 * Truncate a single line to max characters, adding [truncated] suffix.
 * Used for grep match lines.
 */
export function truncateLine(
	line: string,
	maxChars: number = GREP_MAX_LINE_LENGTH,
): { text: string; wasTruncated: boolean } {
	if (line.length <= maxChars) {
		return { text: line, wasTruncated: false };
	}
	return { text: `${line.slice(0, maxChars)}... [truncated]`, wasTruncated: true };
}
