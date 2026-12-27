export type InputEditMode = 'cut' | 'copy' | 'paste' | 'selectAll';

/** 纯函数：计算输入框剪切/粘贴后的新文本与光标位置（不直接依赖 DOM，方便单元测试） */
export function computeInputEdit(
  value: string,
  selectionStart: number | null,
  selectionEnd: number | null,
  mode: Exclude<InputEditMode, 'copy'>,
  clipText = '',
): { nextValue: string; start: number; end: number; changed: boolean } {
  const len = value.length;
  const s = Math.max(0, Math.min(len, selectionStart ?? len));
  const e = Math.max(s, Math.min(len, selectionEnd ?? s));
  if (mode === 'selectAll') return { nextValue: value, start: 0, end: len, changed: false };
  if (mode === 'cut') {
    if (s === e) return { nextValue: value, start: s, end: e, changed: false };
    return { nextValue: value.slice(0, s) + value.slice(e), start: s, end: s, changed: true };
  }
  // paste：替换当前选区（没有选区则在光标处插入）
  return { nextValue: value.slice(0, s) + clipText + value.slice(e), start: s + clipText.length, end: s + clipText.length, changed: clipText.length > 0 };
}

/** 通过原生 setter 改 value 再派发 input 事件，确保 React 受控输入框也能收到新值 */
export function applyNativeInputValue(el: HTMLInputElement | HTMLTextAreaElement, nextValue: string, start: number, end: number) {
  const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, nextValue);
  else el.value = nextValue;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  try {
    el.setSelectionRange(start, end);
  } catch {
    // 某些 input type（如 number）不支持 setSelectionRange，忽略即可
  }
}
