import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  BulbOutlined,
  CheckCircleFilled,
  CheckOutlined,
  CopyOutlined,
  DownloadOutlined,
  FileTextOutlined,
  FolderOpenOutlined,
  KeyOutlined,
  RocketOutlined,
} from '@ant-design/icons';
import { App, Button } from 'antd';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { copyText } from '../lib/clipboard';
import {
  FREE_AI_ANTHROPIC_BASE_URL,
  FREE_AI_API_KEY,
  FREE_AI_BASE_URL,
  FREE_AI_PRESETS,
  OPENCODE_MODEL_IDS,
  type FreeAiToolKey,
  type FreeAiToolPreset,
} from '../lib/freeAiConfigs';
import '../styles/free-ai.css';

const TOOL_ICONS: Record<FreeAiToolKey, ReactNode> = {
  codex: (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 16.5 9.5 11 4 5.5" />
      <path d="M12 19h8" />
    </svg>
  ),
  'codex-apikey': (
    <svg width="25" height="25" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="7.5" cy="15.5" r="4.5" />
      <path d="M10.7 12.3 21 2" />
      <path d="M15.5 7.5 18.5 10.5" />
    </svg>
  ),
  'claude-code': (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="#fff">
      <path d="M11 2h2l.5 7.5L18 4l1.5 1.3-4.3 6.1 7.3-.9.2 2-7.3.9 5.6 4.9-1.3 1.6-5.7-4.5L14 23h-2l-.5-7.6L6 19.5l-1.6-1.3 5.6-4.9-7.3.9-.2-2 7.3-.9L5.5 5.3 7 4l4.5 5.5L11 2z" />
    </svg>
  ),
  opencode: (
    <svg width="27" height="27" viewBox="0 0 24 24" fill="none" stroke="#fff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      <path d="m8 6-6 6 6 6" />
      <path d="m16 6 6 6-6 6" />
      <path d="M14.5 3.5 9.5 20.5" />
    </svg>
  ),
};

function softBg(hex: string) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, 0.12)`;
}

/** 轻量高亮值部分：字符串绿、布尔粉、数字琥珀 */
function renderValueTokens(value: string, keyPrefix: string): ReactNode[] {
  const parts = value.split(/("(?:[^"\\]|\\.)*")/g);
  return parts.map((part, i) => {
    if (!part) return null;
    if (part.startsWith('"')) return <span key={`${keyPrefix}-${i}`} className="tok-str">{part}</span>;
    const sub = part.split(/\b(true|false|\d+)\b/g);
    return sub.map((s, j) => {
      if (!s) return null;
      if (s === 'true' || s === 'false') return <span key={`${keyPrefix}-${i}-${j}`} className="tok-bool">{s}</span>;
      if (/^\d+$/.test(s)) return <span key={`${keyPrefix}-${i}-${j}`} className="tok-num">{s}</span>;
      return <span key={`${keyPrefix}-${i}-${j}`} className="tok-plain">{s}</span>;
    });
  });
}

function renderHighlightedLine(line: string, lang: string, idx: number): ReactNode {
  if (!line.trim()) return <span key={idx} className="fa-line">{' '}</span>;

  if (lang === 'TOML') {
    const trimmed = line.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      return <span key={idx} className="fa-line tok-sec">{line}</span>;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      const k = line.slice(0, eq);
      const v = line.slice(eq + 1);
      return (
        <span key={idx} className="fa-line">
          <span className="tok-key">{k}</span>
          <span className="tok-punc">=</span>
          {renderValueTokens(v, `l${idx}`)}
        </span>
      );
    }
  } else {
    const m = line.match(/^(\s*)("(?:[^"\\]|\\.)*")(\s*:\s*)(.*)$/);
    if (m) {
      return (
        <span key={idx} className="fa-line">
          <span className="tok-plain">{m[1]}</span>
          <span className="tok-key">{m[2]}</span>
          <span className="tok-punc">{m[3]}</span>
          {renderValueTokens(m[4], `l${idx}`)}
        </span>
      );
    }
    return (
      <span key={idx} className="fa-line tok-punc">
        {line}
      </span>
    );
  }

  return <span key={idx} className="fa-line">{line}</span>;
}

function downloadConfig(fileName: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FreeAiPage() {
  const navigate = useNavigate();
  const { message } = App.useApp();
  const [activeKey, setActiveKey] = useState<FreeAiToolKey>('codex');
  const [copiedField, setCopiedField] = useState<string>('');
  const [copiedMain, setCopiedMain] = useState(false);

  const preset: FreeAiToolPreset = FREE_AI_PRESETS.find((p) => p.key === activeKey) ?? FREE_AI_PRESETS[0]!;
  const lines = preset.config.replace(/\n$/, '').split('\n');

  const doCopy = async (text: string, fieldId: string, tip: string) => {
    const ok = await copyText(text);
    if (!ok) {
      message.error('复制失败，请手动选中代码复制');
      return;
    }
    if (fieldId === 'main') {
      setCopiedMain(true);
      setTimeout(() => setCopiedMain(false), 2000);
    } else {
      setCopiedField(fieldId);
      setTimeout(() => setCopiedField(''), 1800);
    }
    message.success(tip);
  };

  const onSelectCard = (key: FreeAiToolKey) => {
    setActiveKey(key);
    setCopiedMain(false);
  };

  return (
    <div className="free-ai-page">
      {/* Hero 渐变玻璃面板 */}
      <section className="fa-hero">
        <div className="fa-hero-top">
          <Button className="fa-back-btn" icon={<ArrowLeftOutlined />} onClick={() => navigate('/')}>
            返回收件箱
          </Button>
          <span className="fa-live-pill">
            <span className="fa-live-dot" />
            免费直连 · 密钥已内置 · 复制即用
          </span>
        </div>

        <h1 className="fa-hero-title">免费 AI，开箱即用</h1>
        <p className="fa-hero-sub">
          已接入免费高速 AI 中转（api.pirten.com）。下面所有客户端配置都已直接写死接口地址与密钥，不做脱敏、无需注册官方账号，一键复制或下载覆盖配置文件即可开跑。
        </p>

        <div className="fa-hero-panel">
          <div className="fa-kv-row-2">
            <div className="fa-kv">
              <span className="fa-kv-label">OpenAI Base URL</span>
              <code>{FREE_AI_BASE_URL}</code>
              <button type="button" className="fa-kv-copy" onClick={() => void doCopy(FREE_AI_BASE_URL, 'openai', '已复制 OpenAI 接口地址')}>
                {copiedField === 'openai' ? <CheckOutlined /> : <CopyOutlined />}
                {copiedField === 'openai' ? '已复制' : '复制'}
              </button>
            </div>
            <div className="fa-kv">
              <span className="fa-kv-label">Anthropic Base URL</span>
              <code>{FREE_AI_ANTHROPIC_BASE_URL}</code>
              <button type="button" className="fa-kv-copy" onClick={() => void doCopy(FREE_AI_ANTHROPIC_BASE_URL, 'anthropic', '已复制 Anthropic 接口地址')}>
                {copiedField === 'anthropic' ? <CheckOutlined /> : <CopyOutlined />}
                {copiedField === 'anthropic' ? '已复制' : '复制'}
              </button>
            </div>
          </div>
          <div className="fa-kv is-key">
            <span className="fa-kv-label">API Key（明文）</span>
            <code>{FREE_AI_API_KEY}</code>
            <button type="button" className="fa-kv-copy" onClick={() => void doCopy(FREE_AI_API_KEY, 'key', '已复制完整 API Key')}>
              {copiedField === 'key' ? <CheckOutlined /> : <KeyOutlined />}
              {copiedField === 'key' ? '已复制' : '复制密钥'}
            </button>
          </div>
        </div>
      </section>

      {/* 客户端卡片切换 */}
      <div className="fa-client-grid">
        {FREE_AI_PRESETS.map((p) => {
          const active = p.key === preset.key;
          const cardStyle = { '--accent': p.accent, '--accent-soft': softBg(p.accent) } as CSSProperties;
          return (
            <button type="button" key={p.key} className={`fa-client-card${active ? ' is-active' : ''}`} style={cardStyle} onClick={() => onSelectCard(p.key)}>
              <span className="fa-client-icon" style={{ background: p.gradient }}>
                {TOOL_ICONS[p.key]}
              </span>
              <div className="fa-client-meta">
                <div className="fa-client-name">{p.cardTitle}</div>
                <div className="fa-client-sub">{p.cardSub}</div>
              </div>
              {active && <CheckCircleFilled className="fa-client-check" style={{ color: p.accent }} />}
            </button>
          );
        })}
      </div>

      {/* 两栏详情 */}
      <div className="fa-detail-grid">
        <div className="fa-guide-col">
          <div className="fa-guide-card">
            <h3 className="fa-guide-title">
              <span className="fa-guide-title-icon" style={{ background: preset.gradient }}>
                <AppstoreOutlined />
              </span>
              模型与核心能力
            </h3>
            <div className="fa-model-box">{preset.defaultModel}</div>
            <p className="fa-model-desc">{preset.modelsHint}</p>
            <div className="fa-chips">
              {preset.highlights.map((h) => (
                <span key={h} className="fa-chip">{h}</span>
              ))}
            </div>
          </div>

          <div className="fa-guide-card">
            <h3 className="fa-guide-title">
              <span className="fa-guide-title-icon" style={{ background: preset.gradient }}>
                <FolderOpenOutlined />
              </span>
              配置文件位置（完整覆盖）
            </h3>
            <div className="fa-path-box">
              <span className="fa-os-badge">Windows</span>
              <span className="fa-path-code">{preset.windowsPath}</span>
              <button type="button" className="fa-mini-copy" title="复制路径" onClick={() => void doCopy(preset.windowsPath, 'win', '已复制 Windows 路径')}>
                <CopyOutlined />
              </button>
            </div>
            <div className="fa-path-box">
              <span className="fa-os-badge mac">macOS / Linux</span>
              <span className="fa-path-code">{preset.unixPath}</span>
              <button type="button" className="fa-mini-copy" title="复制路径" onClick={() => void doCopy(preset.unixPath, 'mac', '已复制 macOS/Linux 路径')}>
                <CopyOutlined />
              </button>
            </div>
            <div className="fa-quick-tip">
              <BulbOutlined style={{ marginTop: 3, flex: 'none' }} />
              <span>{preset.quickOpen}</span>
            </div>
          </div>

          <div className="fa-guide-card">
            <h3 className="fa-guide-title">
              <span className="fa-guide-title-icon" style={{ background: preset.gradient }}>
                <RocketOutlined />
              </span>
              三步快速上手
            </h3>
            <ol className="fa-steps-list">
              {preset.steps.map((s, i) => (
                <li key={i} className="fa-step-item">
                  <span className="fa-step-num" style={{ background: preset.accent }}>{i + 1}</span>
                  <span className="fa-step-text">{s}</span>
                </li>
              ))}
            </ol>
          </div>

          {preset.key === 'opencode' && (
            <div className="fa-guide-card">
              <h3 className="fa-guide-title">
                <span className="fa-guide-title-icon" style={{ background: preset.gradient }}>
                  <AppstoreOutlined />
                </span>
                已内置 15 个可选模型
              </h3>
              <div className="fa-model-wall">
                {OPENCODE_MODEL_IDS.map((m) => (
                  <span key={m} className="fa-model-tag">{m}</span>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="fa-code-col">
          <div className="fa-editor">
            <div className="fa-editor-bar">
              <div className="fa-traffic"><i /><i /><i /></div>
              <span className="fa-editor-tab">
                <FileTextOutlined />
                {preset.fileName}
              </span>
              <span className="fa-editor-lang">{preset.lang}</span>
            </div>

            <div className="fa-editor-scroll">
              <div className="fa-gutter" aria-hidden="true">
                {lines.map((_, i) => (
                  <div key={i}>{i + 1}</div>
                ))}
              </div>
              <pre className="fa-pre">
                {lines.map((line, i) => renderHighlightedLine(line, preset.lang, i))}
              </pre>
            </div>

            <div className="fa-editor-foot">
              <span className="fa-foot-meta">
                <span className="fa-foot-dot" />
                UTF-8 · 共 {lines.length} 行 · 密钥明文已写入，无需手动修改
              </span>
              <div className="fa-foot-actions">
                <Button
                  className="fa-btn-download"
                  icon={<DownloadOutlined />}
                  onClick={() => {
                    downloadConfig(preset.fileName, preset.config);
                    message.success(`已下载 ${preset.fileName}，覆盖到配置目录即可`);
                  }}
                >
                  下载 {preset.fileName}
                </Button>
                <Button
                  className="fa-btn-copy"
                  type="primary"
                  icon={copiedMain ? <CheckOutlined /> : <CopyOutlined />}
                  style={{
                    background: copiedMain
                      ? 'linear-gradient(135deg, #22c55e 0%, #16a34a 100%)'
                      : `linear-gradient(135deg, ${preset.accent} 0%, ${preset.key === 'claude-code' ? '#b4432c' : preset.key === 'codex' ? '#0d7a5f' : preset.key === 'codex-apikey' ? '#1d4ed8' : '#4f46e5'} 100%)`,
                  }}
                  onClick={() => void doCopy(preset.config, 'main', `已复制完整 ${preset.fileName} 配置`)}
                >
                  {copiedMain ? '已复制到剪贴板' : '一键复制完整配置'}
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
