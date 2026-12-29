import { Input, Modal } from 'antd';
import { useEffect, useMemo, useState } from 'react';

export type ChoiceItem = { key: string; label: string; desc?: string; active?: boolean };

/** 指令弹窗：搜索 + 点选，/model、/think 都用它 */
export function ChoiceModal({
  open,
  title,
  placeholder,
  emptyText,
  items,
  initialQuery = '',
  onPick,
  onClose,
}: {
  open: boolean;
  title: string;
  placeholder: string;
  emptyText: string;
  items: ChoiceItem[];
  /** 打开时预填的搜索词（如 /model qwen 带了参数但命中多个） */
  initialQuery?: string;
  onPick: (key: string) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(initialQuery);
  useEffect(() => {
    if (open) setQ(initialQuery);
  }, [open, initialQuery]);
  const list = useMemo(() => {
    const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return items;
    return items.filter((it) => {
      const hay = `${it.label} ${it.desc ?? ''}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }, [q, items]);
  return (
    <Modal open={open} onCancel={onClose} footer={null} title={title} width={480} destroyOnClose>
      <Input
        autoFocus
        allowClear
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder={placeholder}
        className="cmd-modal-search"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && list.length) {
            e.preventDefault();
            onPick(list[0].key);
            onClose();
          }
        }}
      />
      <div className="cmd-modal-list">
        {list.length === 0 ? (
          <div className="cmd-modal-empty">{emptyText}</div>
        ) : (
          list.map((it) => (
            <button
              key={it.key || '__default__'}
              type="button"
              className={`cmd-modal-item${it.active ? ' is-active' : ''}`}
              onClick={() => {
                onPick(it.key);
                onClose();
              }}
            >
              <span className="cmd-modal-label">{it.label}</span>
              {it.desc && <span className="cmd-modal-desc">{it.desc}</span>}
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}
