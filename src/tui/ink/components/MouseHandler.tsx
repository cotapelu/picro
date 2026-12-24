// MouseHandler - bắt sự kiện chuột từ terminal qua ANSI escape sequence.
// Ink không hỗ trợ chuột mặc định → component này dùng useStdin để lắng nghe
// sự kiện data từ stdin stream và parse chuỗi X11 mouse encoding.
//
// Các sự kiện hỗ trợ:
//   - Nhấn chuột (press), thả chuột (release)
//   - Cuộn chuột lên/xuống (wheel)
//   - Chuột phải, giữa, trái

/* eslint-disable no-control-regex, no-magic-numbers */

import React, { useEffect, useCallback } from "react";
import { useStdin } from "ink";

export interface MouseHandlerEvent {
  type: "press" | "release" | "wheel";
  button: number; // 0 = left, 1 = middle, 2 = right, 3 = wheel up, 4 = wheel down
  x: number; // cột (0-based)
  y: number; // dòng (0-based)
}

export interface MouseHandlerProps {
  onMouse: (event: MouseHandlerEvent) => void;
  enabled?: boolean;
  children?: React.ReactNode;
}

const MOUSE_REGEX = /\x1b\[<(\d+);(\d+);(\d+)M/g;

const MOUSE_PRESS_LEFT = 0;
const MOUSE_PRESS_RIGHT = 2;
const MOUSE_RELEASE = 3;
const MOUSE_WHEEL_UP = 64;
const MOUSE_WHEEL_DOWN = 65;

export const MouseHandler: React.FC<MouseHandlerProps> = ({
  onMouse,
  enabled = true,
  children,
}) => {
  const { stdin } = useStdin();

  const handleData = useCallback(
    (data: string | Buffer) => {
      if (!enabled) return;
      const str = typeof data === "string" ? data : data.toString("utf8");
      let match;
      while ((match = MOUSE_REGEX.exec(str)) !== null) {
        const code = Number(match[1]);
        const x = Number(match[2]) - 1;
        const y = Number(match[3]) - 1;

        if (code >= MOUSE_PRESS_LEFT && code <= MOUSE_PRESS_RIGHT) {
          onMouse({ type: "press", button: code, x, y });
        } else if (code === MOUSE_RELEASE) {
          onMouse({ type: "release", button: 0, x, y });
        } else if (code === MOUSE_WHEEL_UP) {
          onMouse({ type: "wheel", button: 3, x, y });
        } else if (code === MOUSE_WHEEL_DOWN) {
          onMouse({ type: "wheel", button: 4, x, y });
        }
      }
    },
    [enabled, onMouse],
  );

  useEffect(() => {
    if (!enabled) return;
    stdin.on("data", handleData);
    return () => {
      stdin.off("data", handleData);
    };
  }, [enabled, stdin, handleData]);

  return children ?? null;
};

export default MouseHandler;
