// Armin - Helper functions
// Pure logic extracted from Armin.tsx

import { ARMIN_BITS } from "./ArminData.js";
import {
  ARMIN_WIDTH,
  ARMIN_HEIGHT,
  ARMIN_BYTES_PER_ROW,
  ARMIN_DISPLAY_HEIGHT,
  ARMIN_TYPEWRITER_CHARS_PER_FRAME,
  ARMIN_FADE_CHARS_PER_FRAME,
  ARMIN_DISSOLVE_CHARS_PER_FRAME,
  ARMIN_CRT_GLITCH_FRAMES,
  ARMIN_GLITCH_FPS,
  ARMIN_NORMAL_FPS,
  ARMIN_GLITCH_SHIFT_RANGE,
  ARMIN_GLITCH_SWAP_PROBABILITY,
  ARMIN_GLITCH_ROW_SWAP_PROBABILITY,
  ARMIN_RAIN_DROP_START_RANGE,
  ARMIN_RAIN_DROP_RESET_OFFSET,
  BIT_WIDTH,
} from "../../../ui-shared/constants.js";

export const WIDTH = ARMIN_WIDTH;
export const HEIGHT = ARMIN_HEIGHT;
export const BYTES_PER_ROW = ARMIN_BYTES_PER_ROW;
export const DISPLAY_HEIGHT = ARMIN_DISPLAY_HEIGHT;

export const EFFECTS = ["typewriter", "scanline", "rain", "fade", "crt", "glitch", "dissolve"] as const;
export type Effect = (typeof EFFECTS)[number];

/** Pixel tại (x, y): true = tiền cảnh. */
export function isArminPixel(x: number, y: number): boolean {
  if (y >= HEIGHT) return false;
  const byteIndex = y * BYTES_PER_ROW + Math.floor(x / BIT_WIDTH);
  const bitIndex = x % BIT_WIDTH;
  return ((ARMIN_BITS[byteIndex] >> bitIndex) & 1) === 0;
}

function getChar(x: number, row: number): string {
  const upper = isArminPixel(x, row * 2);
  const lower = isArminPixel(x, row * 2 + 1);
  if (upper && lower) return "█";
  if (upper) return "▀";
  if (lower) return "▄";
  return " ";
}

export function buildFinalGrid(): string[][] {
  const grid: string[][] = [];
  for (let row = 0; row < DISPLAY_HEIGHT; row++) {
    const line: string[] = [];
    for (let x = 0; x < WIDTH; x++) line.push(getChar(x, row));
    grid.push(line);
  }
  return grid;
}

export function emptyGrid(): string[][] {
  return Array.from({ length: DISPLAY_HEIGHT }, () => Array(WIDTH).fill(" "));
}

function createShuffledPositions(): Array<[number, number]> {
  const positions: Array<[number, number]> = [];
  for (let row = 0; row < DISPLAY_HEIGHT; row++) {
    for (let x = 0; x < WIDTH; x++) positions.push([row, x]);
  }
  for (let i = positions.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  return positions;
}

export type EffectState = {
  pos?: number;
  row?: number;
  expansion?: number;
  phase?: number;
  idx?: number;
  positions?: Array<[number, number]>;
  drops?: Array<{ y: number; settled: number }>;
};

export function createInitialState(effect: Effect): EffectState {
  const s: EffectState = {};
  switch (effect) {
    case "typewriter":
      s.pos = 0;
      break;
    case "scanline":
      s.row = 0;
      break;
    case "rain":
      s.drops = createRainDrops();
      break;
    case "fade":
    case "dissolve":
      s.positions = createShuffledPositions();
      s.idx = 0;
      break;
    case "crt":
      s.expansion = 0;
      break;
    case "glitch":
      s.phase = 0;
      break;
  }
  return s;
}

function createRainDrops(): Array<{ y: number; settled: number }> {
  return Array.from({ length: WIDTH }, () => ({
    y: -Math.floor(Math.random() * DISPLAY_HEIGHT * ARMIN_RAIN_DROP_START_RANGE),
    settled: 0,
  }));
}

function findTargetRow(final: string[][], x: number, dropSettled: number): number {
  for (let row = DISPLAY_HEIGHT - 1 - dropSettled; row >= 0; row--) {
    if (final[row][x] !== " ") return row;
  }
  return -1;
}

function processRainDrop(
  drop: { y: number; settled: number },
  x: number,
  final: string[][],
  grid: string[][],
): { y: number; settled: number } {
  if (drop.settled >= DISPLAY_HEIGHT) return drop;
  const targetRow = findTargetRow(final, x, drop.settled);
  drop.y++;
  if (drop.y >= 0 && drop.y < DISPLAY_HEIGHT) {
    if (targetRow >= 0 && drop.y >= targetRow) {
      return { y: -Math.floor(Math.random() * ARMIN_RAIN_DROP_RESET_OFFSET) - 1, settled: DISPLAY_HEIGHT - targetRow };
    }
    grid[drop.y][x] = "▓";
  }
  return drop;
}

function settleRainDrops(
  drops: Array<{ y: number; settled: number }>,
  x: number,
  final: string[][],
  grid: string[][],
): void {
  const drop = drops[x];
  for (let row = DISPLAY_HEIGHT - 1; row >= DISPLAY_HEIGHT - drop.settled; row--) {
    if (row >= 0) grid[row][x] = final[row][x];
  }
}

export function tickTypewriter(state: EffectState, current: string[][], final: string[][]): boolean {
  const pos = state.pos ?? 0;
  for (let i = 0; i < ARMIN_TYPEWRITER_CHARS_PER_FRAME; i++) {
    const row = Math.floor(pos / WIDTH);
    const x = pos % WIDTH;
    if (row >= DISPLAY_HEIGHT) return true;
    current[row][x] = final[row][x];
    state.pos = pos + 1;
  }
  return false;
}

export function tickScanline(state: EffectState, current: string[][], final: string[][]): boolean {
  const row = state.row ?? 0;
  if (row >= DISPLAY_HEIGHT) return true;
  for (let x = 0; x < WIDTH; x++) current[row][x] = final[row][x];
  state.row = row + 1;
  return false;
}

export function tickRain(state: EffectState, current: string[][], final: string[][]): boolean {
  const drops = state.drops ?? createRainDrops();
  state.drops = drops;
  const grid = emptyGrid();
  let allSettled = true;
  for (let x = 0; x < WIDTH; x++) {
    settleRainDrops(drops, x, final, grid);
    if (drops[x].settled >= DISPLAY_HEIGHT) continue;
    allSettled = false;
    drops[x] = processRainDrop(drops[x], x, final, grid);
  }
  for (let r = 0; r < DISPLAY_HEIGHT; r++) current[r] = grid[r];
  return allSettled;
}

export function tickFadeOrDissolve(
  state: EffectState,
  current: string[][],
  final: string[][],
  charsPerFrame: number,
): boolean {
  const positions = state.positions ?? [];
  const idx = state.idx ?? 0;
  for (let i = 0; i < charsPerFrame; i++) {
    if (idx >= positions.length) return true;
    const [row, x] = positions[idx];
    current[row][x] = final[row][x];
    state.idx = idx + 1;
  }
  return false;
}

export function tickCrt(state: EffectState, current: string[][], final: string[][]): boolean {
  const expansion = state.expansion ?? 0;
  const midRow = Math.floor(DISPLAY_HEIGHT / 2);
  const grid = emptyGrid();
  const top = midRow - expansion;
  const bottom = midRow + expansion;
  for (let row = Math.max(0, top); row <= Math.min(DISPLAY_HEIGHT - 1, bottom); row++) {
    for (let x = 0; x < WIDTH; x++) grid[row][x] = final[row][x];
  }
  for (let r = 0; r < DISPLAY_HEIGHT; r++) current[r] = grid[r];
  state.expansion = expansion + 1;
  return expansion > DISPLAY_HEIGHT;
}

function shiftRow(row: string[], offset: number): string[] {
  const shifted = row.slice(offset).concat(row.slice(0, offset));
  return shifted.slice(0, WIDTH);
}

export function tickGlitch(state: EffectState, current: string[][], final: string[][]): boolean {
  const phase = state.phase ?? 0;
  if (phase < ARMIN_CRT_GLITCH_FRAMES) {
    for (let r = 0; r < DISPLAY_HEIGHT; r++) {
      const offset = Math.floor(Math.random() * (ARMIN_GLITCH_SHIFT_RANGE * 2 + 1)) - ARMIN_GLITCH_SHIFT_RANGE;
      const row = [...final[r]];
      if (Math.random() < ARMIN_GLITCH_SWAP_PROBABILITY) {
        current[r] = shiftRow(row, offset);
      } else if (Math.random() < ARMIN_GLITCH_ROW_SWAP_PROBABILITY) {
        const swapRow = Math.floor(Math.random() * DISPLAY_HEIGHT);
        current[r] = [...final[swapRow]];
      } else {
        current[r] = row;
      }
    }
    state.phase = phase + 1;
    return false;
  }
  for (let r = 0; r < DISPLAY_HEIGHT; r++) current[r] = [...final[r]];
  return true;
}

export function tickEffect(
  effect: Effect,
  state: EffectState,
  current: string[][],
  final: string[][],
): boolean {
  switch (effect) {
    case "typewriter":
      return tickTypewriter(state, current, final);
    case "scanline":
      return tickScanline(state, current, final);
    case "rain":
      return tickRain(state, current, final);
    case "fade":
      return tickFadeOrDissolve(state, current, final, ARMIN_FADE_CHARS_PER_FRAME);
    case "dissolve":
      return tickFadeOrDissolve(state, current, final, ARMIN_DISSOLVE_CHARS_PER_FRAME);
    case "crt":
      return tickCrt(state, current, final);
    case "glitch":
      return tickGlitch(state, current, final);
  }
}

export function getEffectFps(effect: Effect): number {
  return effect === "glitch" ? ARMIN_GLITCH_FPS : ARMIN_NORMAL_FPS;
}