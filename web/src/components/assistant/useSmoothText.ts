import { useEffect, useRef, useState } from 'react';

/**
 * 平滑打字：网络分块到达的内容按帧均匀展开，像真的在打字；
 * 网络先结束时会继续把剩余部分打完，不会一下全弹出来。
 * active=false 且已追平时直接显示全文（历史消息 / 编辑过的回复）。
 */
export function useSmoothText(text: string, active: boolean): number {
  const [shown, setShown] = useState(() => (active ? 0 : text.length));
  const shownRef = useRef(shown);
  const cursorRef = useRef(active ? 0 : text.length);
  const textRef = useRef(text);
  const activeRef = useRef(active);
  textRef.current = text;
  activeRef.current = active;

  useEffect(() => {
    const target = text.length;
    // 内容变短或被替换（重新生成 / 编辑回复 / 清空）：直接对齐，不重播旧内容
    if (cursorRef.current > target) {
      cursorRef.current = target;
      shownRef.current = target;
      setShown(target);
    }
    if (!active && cursorRef.current >= target) {
      if (shownRef.current !== target) {
        shownRef.current = target;
        setShown(target);
      }
      return;
    }
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      raf = 0;
      const goal = textRef.current.length;
      if (cursorRef.current > goal) {
        cursorRef.current = goal;
        shownRef.current = goal;
        setShown(goal);
        return;
      }
      const dt = last ? Math.min(50, now - last) : 16;
      last = now;
      const backlog = goal - cursorRef.current;
      if (backlog > 0) {
        // 积压越多打得越快：约 320ms 内追平，最慢 42 字/秒，最快 220 字/秒
        const cps = Math.max(42, Math.min(220, backlog / 0.32));
        cursorRef.current = Math.min(goal, cursorRef.current + (cps * dt) / 1000);
        let next = Math.floor(cursorRef.current);
        // 不把 emoji 等代理对切成两半
        if (next > 0 && next < goal) {
          const code = textRef.current.charCodeAt(next - 1);
          if (code >= 0xd800 && code <= 0xdbff) next += 1;
        }
        next = Math.min(goal, next);
        if (next !== shownRef.current) {
          shownRef.current = next;
          setShown(next);
        }
      }
      if (cursorRef.current < goal || activeRef.current) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [text, active]);

  return shown;
}
