// Hook đo thời gian từ lúc bắt đầu cho đến khi dừng (dùng cho spinner/tiến trình).
// Trả về số ms đã trôi qua kể từ lần `active` chuyển sang true.
import { useEffect, useRef, useState } from "react";

export function useElapsedMs(active: boolean): number {
  const [elapsed, setElapsed] = useState(0);
  const startRef = useRef<number>(0);

  useEffect(() => {
    if (!active) {
      setElapsed(0);
      return;
    }
    startRef.current = Date.now();
    setElapsed(0);
    const timer = setInterval(() => {
      setElapsed(Date.now() - startRef.current);
    }, 100);
    return () => clearInterval(timer);
  }, [active]);

  return elapsed;
}
