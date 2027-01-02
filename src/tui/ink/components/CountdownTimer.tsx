// CountdownTimer - đếm ngược và báo hết hạn
// Bắt chước nguyên tắc pi-mono components/countdown-timer.ts:
//   - Mỗi giây cập nhật nhãn hiển thị
//   - Hết hạn thì gọi onTimeout (thường để hủy hộp thoại)
// Port sang Ink TSX, khong copy code truc tiep.

import React, { useEffect, useRef, useState } from "react";
import { Text } from "ink";
import { fg } from "../theme/index.js";

const MS_PER_SECOND = 1000;

export interface CountdownTimerProps {
  /** Thời lượng đếm ngược (ms). */
  durationMs: number;
  /** Gọi mỗi giây với số giây còn lại (làm tròn lên). */
  onTick?: (secondsLeft: number) => void;
  /** Gọi khi hết thời gian. */
  onTimeout?: () => void;
  /** Tiền tố hiển thị. */
  label?: string;
}

export const CountdownTimer: React.FC<CountdownTimerProps> = ({
  durationMs,
  onTick,
  onTimeout,
  label = "còn",
}) => {
  const [secondsLeft, setSecondsLeft] = useState(() => Math.ceil(durationMs / MS_PER_SECOND));
  const doneRef = useRef(false);

  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      const elapsed = Date.now() - started;
      const left = Math.max(0, Math.ceil((durationMs - elapsed) / MS_PER_SECOND));
      setSecondsLeft(left);
      onTick?.(left);
      if (left <= 0 && !doneRef.current) {
        doneRef.current = true;
        clearInterval(timer);
        onTimeout?.();
      }
    }, MS_PER_SECOND);
    return () => clearInterval(timer);
  }, [durationMs]);

  if (secondsLeft <= 0) return null;
  return <Text>{fg("muted", `${label} ${secondsLeft}s`)}</Text>;
};
