// Armin - easter egg hoạt hình bằng nghệ thuật XBM
// Bắt chước nguyên tắc pi-mono components/armin.ts:
//   - Ảnh XBM 31x36, LSB first, 1=nền, 0=tiền cảnh
//   - Render bằng half-block nên chiều cao hiển thị là một nửa
//   - 7 hiệu ứng: typewriter, scanline, rain, fade, crt, glitch, dissolve
//   - Hiệu ứng chạy theo fps riêng (glitch 60fps, còn lại 30fps)
//   - Cache dòng theo chiều rộng; invalidate xóa cache
// Port sang Ink TSX, không copy code trực tiếp.

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Text } from "ink";
import { getTheme } from "../theme/index.js";
import { buildFinalGrid, emptyGrid, EFFECTS, EffectState, createInitialState, tickEffect, getEffectFps } from "./ArminHelpers.js";

const MS_PER_SECOND = 1000;

interface ArminProps {
  width?: number;
  height?: number;
  onComplete?: () => void;
}

function useArminAnimation(onComplete?: () => void) {
  const [effectIndex, setEffectIndex] = useState(0);
  const [completed, setCompleted] = useState(false);
  const stateRef = useRef<EffectState>(createInitialState(EFFECTS[0]));
  const finalGridRef = useRef<string[][]>(buildFinalGrid());
  const currentGridRef = useRef<string[][]>(emptyGrid());

  const effect = EFFECTS[effectIndex] ?? EFFECTS[0];
  const fps = getEffectFps(effect);
  const intervalMs = MS_PER_SECOND / fps;

  const advanceEffect = useCallback(() => {
    const nextIndex = (effectIndex + 1) % EFFECTS.length;
    if (nextIndex === 0) {
      setCompleted(true);
      onComplete?.();
    } else {
      setEffectIndex(nextIndex);
      stateRef.current = createInitialState(EFFECTS[nextIndex] ?? EFFECTS[0]);
    }
  }, [effectIndex, onComplete]);

  useEffect(() => {
    const id = setInterval(() => {
      const done = tickEffect(effect, stateRef.current, currentGridRef.current, finalGridRef.current);
      if (done) advanceEffect();
    }, intervalMs);
    return () => clearInterval(id);
  }, [effect, intervalMs, advanceEffect]);

  const lines = currentGridRef.current.map((row) => row.join(""));
  const content = lines.join("\n");

  return { completed, content, effect };
}

export const Armin: React.FC<ArminProps> = ({ onComplete }) => {
  const t = getTheme();
  const { completed, content } = useArminAnimation(onComplete);

  if (completed) return null;

  return <Text>{t.fg("accent", content)}</Text>;
};