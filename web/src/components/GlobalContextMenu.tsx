import {
  ArrowLeftOutlined,
  ArrowRightOutlined,
  BgColorsOutlined,
  CheckOutlined,
  CompassOutlined,
  CopyOutlined,
  ExportOutlined,
  LinkOutlined,
  PictureOutlined,
  ReloadOutlined,
  ScissorOutlined,
  SelectOutlined,
  SnippetsOutlined,
  SyncOutlined,
  VerticalAlignTopOutlined,
} from '@ant-design/icons';
import { App, type MenuProps } from 'antd';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useLocale } from '../i18n';
import { copyText } from '../lib/clipboard';
import { applyNativeInputValue, computeInputEdit, type InputEditMode } from '../lib/inputEdit';
import { setThemeMode, useThemeMode, type ThemeMode } from '../lib/theme';
import { ContextMenu } from './ContextMenu';

function resolveEditable(target: EventTarget | null): HTMLInputElement | HTMLTextAreaElement | HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest('input, textarea, [contenteditable="true"], [contenteditable=""]');
  if (!el) return null;
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) return el;
  if (el instanceof HTMLElement && el.isContentEditable) return el;
  return null;
}

function readEditableSelection(el: HTMLInputElement | HTMLTextAreaElement | HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const s = el.selectionStart ?? 0;
    const e = el.selectionEnd ?? s;
    return el.value.slice(s, e);
  }
  return window.getSelection()?.toString() ?? '';
}

async function readClipboardText(): Promise<string | null> {
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.readText && window.isSecureContext) {
      return await navigator.clipboard.readText();
    }
  } catch {
    // 权限被拒走下方兜底
  }
  return null;
}

function scrollNearestToTop(from: EventTarget | null) {
  let el = from instanceof Element ? from.parentElement : null;
  while (el && el !== document.body) {
    const style = window.getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight) {
      el.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    el = el.parentElement;
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * 全局右键管理菜单：
 * - 在 window 冒泡阶段统一 preventDefault，彻底屏蔽浏览器默认右键菜单（含 Shift+右键）。
 * - 若事件已被内部业务组件（邮件列表、邮件头部、左侧导航等）调用 preventDefault 接管，则不重复弹全局菜单。
 */
export function GlobalContextMenu() {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const location = useLocation();
  const qc = useQueryClient();
  const zh = useLocale() === 'zh-CN';
  const themeMode = useThemeMode();
  const [menuState, setMenuState] = useState<{ x: number; y: number; items: MenuProps['items'] } | null>(null);
  const lastPointerType = useRef<string>('mouse');
  const actionsRef = useRef<Map<string, () => void | Promise<void>>>(new Map());

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      lastPointerType.current = e.pointerType || 'mouse';
    };
    window.addEventListener('pointerdown', onPointerDown, true);

    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as Element | null;
      // 内部业务组件已经接管（例如邮件行、邮件头部右键菜单）或点在弹出的菜单内部：不覆盖它们的菜单
      const innerHandled = e.defaultPrevented;
      if (innerHandled || target?.closest?.('.ant-dropdown')) {
        e.preventDefault();
        return;
      }
      e.preventDefault();
      // 触屏长按不弹鼠标管理菜单（触屏自身的手势另有用途），但仍禁止浏览器默认菜单
      if (lastPointerType.current === 'touch') return;

      const clientX = e.clientX;
      const clientY = e.clientY;
      const editable = resolveEditable(e.target);
      const editableValue = editable && (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) ? editable.value : editable?.textContent ?? '';
      const start = editable && (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) ? editable.selectionStart : null;
      const end = editable && (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) ? editable.selectionEnd : null;
      const selectedText = editable ? readEditableSelection(editable) : (window.getSelection()?.toString() ?? '');
      const linkEl = target?.closest?.('a[href]') as HTMLAnchorElement | null;
      const href = linkEl ? linkEl.href || linkEl.getAttribute('href') || '' : '';
      const imgEl = target?.closest?.('img') as HTMLImageElement | null;
      const imgSrc = imgEl ? imgEl.currentSrc || imgEl.src : '';

      const actions = new Map<string, () => void | Promise<void>>();
      const add = (key: string, fn: () => void | Promise<void>) => {
        actions.set(key, fn);
      };

      const items: MenuProps['items'] = [];
      const runCopy = (text: string, tip: string) => async () => {
        const ok = await copyText(text);
        if (ok) void message.success(tip);
        else void message.warning(zh ? '复制失败，请手动选中后按 Ctrl+C' : 'Copy failed; please press Ctrl+C');
      };

      // 输入框 / 可编辑区域
      if (editable) {
        const readOnly = (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) ? editable.readOnly || editable.disabled : false;
        const hasSel = selectedText.length > 0;
        items.push(
          {
            key: 'input-cut',
            icon: <ScissorOutlined />,
            label: zh ? '剪切' : 'Cut',
            disabled: readOnly || !hasSel,
          },
          {
            key: 'input-copy',
            icon: <CopyOutlined />,
            label: zh ? '复制' : 'Copy',
            disabled: !hasSel,
          },
          {
            key: 'input-paste',
            icon: <SnippetsOutlined />,
            label: zh ? '粘贴' : 'Paste',
            disabled: readOnly,
          },
          {
            key: 'input-select-all',
            icon: <SelectOutlined />,
            label: zh ? '全选' : 'Select all',
          },
        );
        add('input-copy', runCopy(selectedText, zh ? '已复制选中内容' : 'Copied'));
        add('input-cut', async () => {
          await copyText(selectedText);
          if (!(editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement)) return;
          const r = computeInputEdit(editableValue, start, end, 'cut');
          applyNativeInputValue(editable, r.nextValue, r.start, r.end);
          void message.success(zh ? '已剪切' : 'Cut');
        });
        add('input-paste', async () => {
          const text = await readClipboardText();
          if (text === null) {
            void message.info(zh ? '当前 HTTP 访问浏览器限制直接读取剪贴板，请按 Ctrl+V 粘贴' : 'Browser blocks clipboard read over HTTP; please press Ctrl+V');
            return;
          }
          if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
            const r = computeInputEdit(editableValue, start, end, 'paste', text);
            applyNativeInputValue(editable, r.nextValue, r.start, r.end);
          } else {
            editable.focus();
            document.execCommand('insertText', false, text);
          }
        });
        add('input-select-all', () => {
          editable.focus();
          if (editable instanceof HTMLInputElement || editable instanceof HTMLTextAreaElement) {
            editable.setSelectionRange(0, editable.value.length);
          } else {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editable);
            sel?.removeAllRanges();
            sel?.addRange(range);
          }
        });
      } else if (selectedText.trim()) {
        items.push({
          key: 'copy-selection',
          icon: <CopyOutlined />,
          label: zh ? `复制选中文字（${selectedText.length} 字）` : 'Copy selected text',
        });
        add('copy-selection', runCopy(selectedText, zh ? '已复制选中文字' : 'Copied'));
      }

      // 链接与图片上下文
      if (href) {
        if (items.length) items.push({ type: 'divider' });
        items.push(
          { key: 'link-open', icon: <ExportOutlined />, label: zh ? '新窗口打开链接' : 'Open link in new tab' },
          { key: 'link-copy', icon: <LinkOutlined />, label: zh ? '复制链接地址' : 'Copy link address' },
        );
        add('link-open', () => {
          window.open(href, '_blank', 'noopener,noreferrer');
        });
        add('link-copy', runCopy(href, zh ? '已复制链接地址' : 'Link copied'));
      }
      if (imgSrc) {
        items.push(
          { key: 'img-open', icon: <PictureOutlined />, label: zh ? '在新标签页查看图片' : 'View image in new tab' },
          { key: 'img-copy', icon: <CopyOutlined />, label: zh ? '复制图片地址' : 'Copy image address' },
        );
        add('img-open', () => {
          window.open(imgSrc, '_blank', 'noopener,noreferrer');
        });
        add('img-copy', runCopy(imgSrc, zh ? '已复制图片地址' : 'Image URL copied'));
      }

      // 通用管理菜单
      if (items.length) items.push({ type: 'divider' });
      items.push(
        { key: 'refresh-data', icon: <ReloadOutlined />, label: zh ? '刷新当前数据' : 'Refresh data' },
        { key: 'reload-page', icon: <SyncOutlined />, label: zh ? '重新加载页面' : 'Reload page' },
        { type: 'divider' },
        { key: 'nav-back', icon: <ArrowLeftOutlined />, label: zh ? '返回上一页' : 'Go back' },
        { key: 'nav-forward', icon: <ArrowRightOutlined />, label: zh ? '前进下一页' : 'Go forward' },
        { key: 'back-top', icon: <VerticalAlignTopOutlined />, label: zh ? '回到顶部' : 'Back to top' },
        { type: 'divider' },
        {
          key: 'theme',
          icon: <BgColorsOutlined />,
          label: zh ? '界面主题' : 'Appearance',
          children: (['light', 'dark', 'system'] as ThemeMode[]).map((m) => {
            const labels: Record<ThemeMode, string> = zh
              ? { light: '浅色模式', dark: '深色模式', system: '跟随系统' }
              : { light: 'Light', dark: 'Dark', system: 'System' };
            return {
              key: `theme:${m}`,
              label: (
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  {themeMode === m && <CheckOutlined style={{ fontSize: 11 }} />}
                  <span>{labels[m]}</span>
                </span>
              ),
            };
          }),
        },
        {
          key: 'quick-go',
          icon: <CompassOutlined />,
          label: zh ? '快捷管理入口' : 'Quick navigation',
          children: [
            { key: 'go:/', label: zh ? '邮箱收件箱' : 'Inbox' },
            { key: 'go:/settings/accounts', label: zh ? '账号管理' : 'Accounts' },
            { key: 'go:/settings/proxies', label: zh ? '节点与代理' : 'Proxies & groups' },
            { key: 'go:/settings/ai', label: zh ? 'AI 设置' : 'AI settings' },
          ],
        },
        { key: 'copy-page-url', icon: <CopyOutlined />, label: zh ? '复制当前页面链接' : 'Copy page URL' },
      );

      add('refresh-data', async () => {
        await qc.invalidateQueries();
        void message.success(zh ? '页面数据已刷新' : 'Data refreshed');
      });
      add('reload-page', () => window.location.reload());
      add('nav-back', () => navigate(-1));
      add('nav-forward', () => navigate(1));
      add('back-top', () => scrollNearestToTop(target));
      add('go:/', () => navigate('/'));
      add('go:/settings/accounts', () => navigate('/settings/accounts'));
      add('go:/settings/proxies', () => navigate('/settings/proxies'));
      add('go:/settings/ai', () => navigate('/settings/ai'));
      for (const m of ['light', 'dark', 'system'] as ThemeMode[]) {
        add(`theme:${m}`, () => setThemeMode(m));
      }
      add('copy-page-url', runCopy(window.location.href, zh ? '已复制当前页面链接' : 'Page URL copied'));

      actionsRef.current = actions;
      setMenuState({ x: clientX, y: clientY, items });
    };

    window.addEventListener('contextmenu', onContextMenu);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('contextmenu', onContextMenu);
    };
  }, [message, navigate, qc, zh, themeMode]);

  // 路由切换时关掉右键菜单
  useEffect(() => {
    setMenuState(null);
  }, [location.pathname]);

  const closeMenu = useCallback(() => setMenuState(null), []);
  const handleClick = useCallback((key: string) => {
    const fn = actionsRef.current.get(key);
    if (fn) void fn();
  }, []);

  return menuState ? (
    <ContextMenu x={menuState.x} y={menuState.y} items={menuState.items} onClick={handleClick} onClose={closeMenu} />
  ) : null;
}
