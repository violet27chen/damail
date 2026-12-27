import {
  ArrowLeftOutlined,
  CheckOutlined,
  CopyOutlined,
  DownloadOutlined,
  GiftOutlined,
  KeyOutlined,
  LinkOutlined,
} from '@ant-design/icons';
import { App, Alert, Button, Card, Flex, Tabs, Tag, Typography } from 'antd';
import { useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { copyText } from '../lib/clipboard';
import {
  FREE_AI_ANTHROPIC_BASE_URL,
  FREE_AI_API_KEY,
  FREE_AI_BASE_URL,
  FREE_AI_PRESETS,
  type FreeAiToolPreset,
} from '../lib/freeAiConfigs';

function CopyLine({ label, value, icon }: { label: string; value: string; icon?: ReactNode }) {
  const { message } = App.useApp();
  const [copied, setCopied] = useState(false);

  const onCopy = async () => {
    const ok = await copyText(value);
    if (ok) {
      setCopied(true);
      message.success(`已复制${label}`);
      setTimeout(() => setCopied(false), 1800);
    } else {
      message.error('复制失败，请手动选中复制');
    }
  };

  return (
    <div className="free-ai-copy-line">
      <div className="free-ai-copy-label">
        {icon}
        <span>{label}</span>
      </div>
      <code className="free-ai-copy-value">{value}</code>
      <Button size="small" icon={copied ? <CheckOutlined /> : <CopyOutlined />} onClick={() => void onCopy()}>
        {copied ? '已复制' : '复制'}
      </Button>
    </div>
  );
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

function PresetPanel({ preset }: { preset: FreeAiToolPreset }) {
  const { message } = App.useApp();
  const [copiedAll, setCopiedAll] = useState(false);

  const onCopyAll = async () => {
    const ok = await copyText(preset.config);
    if (ok) {
      setCopiedAll(true);
      message.success(`已复制完整 ${preset.fileName} 配置`);
      setTimeout(() => setCopiedAll(false), 2000);
    } else {
      message.error('复制失败，请手动全选下方代码复制');
    }
  };

  const onDownload = () => {
    downloadConfig(preset.fileName, preset.config);
    message.success(`已下载 ${preset.fileName}，直接覆盖到配置目录即可`);
  };

  return (
    <Flex vertical gap={16}>
      <Card
        styles={{ body: { paddingTop: 16 } }}
        title={preset.title}
        extra={
          <Flex gap={8} wrap>
            <Button icon={<DownloadOutlined />} onClick={onDownload}>
              下载 {preset.fileName}
            </Button>
            <Button type="primary" icon={copiedAll ? <CheckOutlined /> : <CopyOutlined />} onClick={() => void onCopyAll()}>
              {copiedAll ? '已复制配置' : '一键复制配置'}
            </Button>
          </Flex>
        }
      >
        <Flex vertical gap={14}>
          <Alert
            type="info"
            showIcon
            message={`默认模型：${preset.defaultModel}`}
            description={preset.modelsHint}
          />

          <div>
            <Typography.Text strong>1. 配置文件保存位置（完整覆盖）</Typography.Text>
            <div className="free-ai-paths">
              <div>
                <span className="free-ai-path-tag">Windows</span>
                <code>{preset.windowsPath}</code>
              </div>
              <div>
                <span className="free-ai-path-tag">macOS / Linux</span>
                <code>{preset.unixPath}</code>
              </div>
            </div>
          </div>

          <div>
            <Typography.Text strong>2. 使用步骤</Typography.Text>
            <ol className="free-ai-steps">
              {preset.steps.map((s, idx) => (
                <li key={idx}>{s}</li>
              ))}
            </ol>
          </div>

          <div>
            <Flex align="center" justify="space-between" wrap gap={8} style={{ marginBottom: 8 }}>
              <Typography.Text strong>3. 完整配置内容（密钥已明文写入，无需修改）</Typography.Text>
              <Button size="small" type="link" icon={<CopyOutlined />} onClick={() => void onCopyAll()}>
                复制全文
              </Button>
            </Flex>
            <div className="free-ai-codebox">
              <div className="free-ai-codebox-bar">
                <span>{preset.fileName}</span>
                <Button size="small" ghost icon={<CopyOutlined />} onClick={() => void onCopyAll()}>
                  复制配置
                </Button>
              </div>
              <pre className="free-ai-code">{preset.config}</pre>
            </div>
          </div>
        </Flex>
      </Card>
    </Flex>
  );
}

/** 免费 AI 使用页：Codex / Claude Code / OpenCode 开箱即用配置一键复制 */
export function FreeAiPage() {
  const navigate = useNavigate();

  return (
    <div className="free-ai-page">
      <Flex align="center" justify="space-between" gap={12} wrap style={{ marginBottom: 16 }}>
        <Button size="large" icon={<ArrowLeftOutlined />} onClick={() => navigate('/')}>
          返回收件箱
        </Button>
        <Tag color="green" style={{ fontSize: 13, padding: '4px 10px', marginInlineEnd: 0 }}>
          免费中转 · 密钥已内置 · 复制即用
        </Tag>
      </Flex>

      <Card className="free-ai-hero" styles={{ body: { padding: '20px 24px' } }}>
        <Flex align="center" gap={12} wrap style={{ marginBottom: 8 }}>
          <GiftOutlined style={{ fontSize: 24, color: '#16a34a' }} />
          <Typography.Title level={3} style={{ margin: 0 }}>
            免费 AI 使用
          </Typography.Title>
        </Flex>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
          已接入免费 AI 接口（api.pirten.com），API Key 已直接写死在下面各客户端的配置中，不隐藏、不脱敏。支持 Codex、Claude Code、OpenCode，复制或下载配置文件覆盖后即可直接使用。
        </Typography.Paragraph>
        <Flex vertical gap={10}>
          <CopyLine label="OpenAI / Codex 接口地址" value={FREE_AI_BASE_URL} icon={<LinkOutlined />} />
          <CopyLine label="Claude Code 接口地址" value={FREE_AI_ANTHROPIC_BASE_URL} icon={<LinkOutlined />} />
          <CopyLine label="通用 API Key（明文）" value={FREE_AI_API_KEY} icon={<KeyOutlined />} />
        </Flex>
      </Card>

      <div style={{ marginTop: 16 }}>
        <Tabs
          type="card"
          size="large"
          items={FREE_AI_PRESETS.map((preset) => ({
            key: preset.key,
            label: preset.tabLabel,
            children: <PresetPanel preset={preset} />,
          }))}
        />
      </div>
    </div>
  );
}
