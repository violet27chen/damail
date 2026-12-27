/**
 * 免费 AI 中转（api.pirten.com）客户端配置。
 * 按用户要求：配置与密钥直接写死在前端，不隐藏、不脱敏，方便内网用户直接复制使用。
 */

export const FREE_AI_API_KEY = 'sk-162c79fe08967daf9b45b5af3f56e1e238d3a01e8b1b80155a3b082998c0f29c';
export const FREE_AI_BASE_URL = 'https://api.pirten.com/v1';
export const FREE_AI_ANTHROPIC_BASE_URL = 'https://api.pirten.com';

/** Codex API Key 模式 config.toml：requires_openai_auth = false，内置 experimental_bearer_token 与专属 Header */
export const CODEX_CONFIG_TOML = `model_provider = "OpenAI"
model = "gpt-6.3-astra"
review_model = "gpt-6.3-astra"
web_search = "live"
experimental_realtime_ws_base_url = "wss://api.pirten.com/v1"
model_reasoning_effort = "persistent"

[sandbox_workspace_write]
network_access = true

[model_providers.OpenAI]
name = "OpenAI"
base_url = "https://api.pirten.com/v1"
model_catalog_url = "https://api.pirten.com/v1/models"
wire_api = "responses"
supports_websockets = true
requires_openai_auth = false
experimental_bearer_token = "${FREE_AI_API_KEY}"
http_headers = { "x-openai-actor-authorization" = "local-image-extension" }

[features]
api_key_model_discovery = true
image_generation = true
responses_websockets_v2 = true
goals = true
`;

/** Codex 兼容模式 config.toml：requires_openai_auth = true，使用 Codex 登录态鉴权，不内置 bearer token */
export const CODEX_COMPAT_CONFIG_TOML = `model_provider = "OpenAI"
model = "gpt-6.3-astra"
review_model = "gpt-6.3-astra"
web_search = "live"
experimental_realtime_ws_base_url = "wss://api.pirten.com/v1"
model_reasoning_effort = "persistent"

[sandbox_workspace_write]
network_access = true

[model_providers.OpenAI]
name = "OpenAI"
base_url = "https://api.pirten.com/v1"
model_catalog_url = "https://api.pirten.com/v1/models"
wire_api = "responses"
supports_websockets = true
requires_openai_auth = true

[features]
api_key_model_discovery = true
responses_websockets_v2 = true
goals = true
`;

/** Claude Code settings.json */
export const CLAUDE_CODE_SETTINGS_JSON = JSON.stringify(
  {
    $schema: 'https://json.schemastore.org/claude-code-settings.json',
    env: {
      ANTHROPIC_BASE_URL: FREE_AI_ANTHROPIC_BASE_URL,
      ANTHROPIC_AUTH_TOKEN: FREE_AI_API_KEY,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
  },
  null,
  2,
);

const NO_NONE_VARIANTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const WITH_NONE_VARIANTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];

type OpenCodeModelSpec = [id: string, name: string, variants: string[], context?: number, output?: number];

const OPENCODE_MODEL_SPECS: OpenCodeModelSpec[] = [
  ['gpt-6', 'GPT-6 (Astra)', NO_NONE_VARIANTS],
  ['gpt-6-astra', 'GPT-6 Astra', NO_NONE_VARIANTS],
  ['gpt-5.6', 'GPT-5.6 (Sol)', NO_NONE_VARIANTS],
  ['gpt-6.1-terra', 'GPT-6.1 Terra', WITH_NONE_VARIANTS],
  ['gpt-6.3-astra', 'GPT-6.3 Astra', NO_NONE_VARIANTS],
  ['gpt-6.2-sol', 'GPT-6.2 Sol', NO_NONE_VARIANTS],
  ['gpt-6.2-astra', 'GPT-6.2 Astra', NO_NONE_VARIANTS],
  ['gpt-6.1-sol', 'GPT-6.1 Sol', NO_NONE_VARIANTS],
  ['gpt-6-sol', 'GPT-6 Sol', WITH_NONE_VARIANTS],
  ['gpt-5.6-sol', 'GPT-5.6 Sol', NO_NONE_VARIANTS],
  ['gpt-5.6-terra', 'GPT-5.6 Terra', NO_NONE_VARIANTS],
  ['gpt-6-luna', 'GPT-6 Luna', WITH_NONE_VARIANTS],
  ['gpt-5.6-luna', 'GPT-5.6 Luna', NO_NONE_VARIANTS],
  ['gpt-5.5', 'GPT-5.5', ['low', 'medium', 'high', 'xhigh']],
  ['gpt-5.3-codex-spark', 'GPT-5.3 Codex Spark', ['low', 'medium', 'high', 'xhigh'], 128000, 32000],
];

const opencodeModels: Record<string, unknown> = {};
for (const [id, name, variants, context = 1_050_000, output = 128_000] of OPENCODE_MODEL_SPECS) {
  const variantObj: Record<string, Record<string, never>> = {};
  for (const v of variants) variantObj[v] = {};
  opencodeModels[id] = {
    name,
    limit: { context, output },
    options: { store: false },
    variants: variantObj,
  };
}

/** OpenCode opencode.json */
export const OPENCODE_CONFIG_JSON = JSON.stringify(
  {
    provider: {
      openai: {
        options: {
          baseURL: FREE_AI_BASE_URL,
          apiKey: FREE_AI_API_KEY,
        },
        models: opencodeModels,
      },
    },
    agent: {
      build: { options: { store: false } },
      plan: { options: { store: false } },
    },
    $schema: 'https://opencode.ai/config.json',
  },
  null,
  2,
);

export const OPENCODE_MODEL_IDS = OPENCODE_MODEL_SPECS.map(([id]) => id);

export type FreeAiToolKey = 'codex' | 'codex-apikey' | 'claude-code' | 'opencode';

export type FreeAiToolPreset = {
  key: FreeAiToolKey;
  tabLabel: string;
  cardTitle: string;
  cardSub: string;
  accent: string;
  gradient: string;
  lang: string;
  title: string;
  fileName: string;
  windowsPath: string;
  unixPath: string;
  defaultModel: string;
  modelsHint: string;
  highlights: string[];
  quickOpen: string;
  config: string;
  steps: string[];
};

export const FREE_AI_PRESETS: FreeAiToolPreset[] = [
  {
    key: 'codex',
    tabLabel: 'Codex 兼容模式',
    cardTitle: 'Codex 兼容模式',
    cardSub: '使用 Codex 登录态（auth）兼容运行',
    accent: '#4f46e5',
    gradient: 'linear-gradient(135deg, #7A9DFF 0%, #3941FF 100%)',
    lang: 'TOML',
    title: 'Codex 兼容模式配置（config.toml）',
    fileName: 'config.toml',
    windowsPath: 'C:\\Users\\<你的用户名>\\.codex\\config.toml',
    unixPath: '~/.codex/config.toml',
    defaultModel: 'gpt-6.3-astra',
    modelsHint: 'requires_openai_auth = true，走 Codex 自身登录态鉴权访问 api.pirten.com，默认模型 gpt-6.3-astra。',
    highlights: ['gpt-6.3-astra 默认模型', 'requires_openai_auth = true', '登录态兼容', '联网实时搜索', 'WebSocket 加速'],
    quickOpen: 'Win + R 输入 %USERPROFILE%\\.codex 回车，即可直达配置目录',
    config: CODEX_COMPAT_CONFIG_TOML,
    steps: [
      '关闭正在运行的 Codex，下载或复制右侧内容完整覆盖 config.toml（没有 .codex 目录就新建一个）。',
      '这份兼容模式使用 requires_openai_auth = true，鉴权读取本机 Codex 的 auth 登录态；如果本机还没登录过，先执行一次 codex login。',
      '保存后重新在终端运行 codex 即可使用，默认模型 gpt-6.3-astra。',
    ],
  },
  {
    key: 'codex-apikey',
    tabLabel: 'Codex API Key',
    cardTitle: 'Codex API Key',
    cardSub: '免登录纯密钥鉴权模式',
    accent: '#0ea5e9',
    gradient: 'linear-gradient(135deg, #0ea5e9 0%, #2563eb 100%)',
    lang: 'TOML',
    title: 'Codex API Key 模式配置',
    fileName: 'config.toml',
    windowsPath: 'C:\\Users\\<你的用户名>\\.codex\\config.toml',
    unixPath: '~/.codex/config.toml',
    defaultModel: 'gpt-6.3-astra',
    modelsHint: 'requires_openai_auth = false，直接以 experimental_bearer_token 鉴权，不依赖 ChatGPT 账号登录态。',
    highlights: ['免 ChatGPT 登录', '纯 API Key 鉴权', 'gpt-6.3-astra', 'WebSocket 加速', '联网搜索'],
    quickOpen: 'Win + R 输入 %USERPROFILE%\\.codex 回车，即可直达配置目录',
    config: CODEX_CONFIG_TOML,
    steps: [
      '这份 API Key 模式配置与 Codex 主配置一致，密钥已写死在 experimental_bearer_token 中。',
      '完整覆盖 C:\\Users\\<你的用户名>\\.codex\\config.toml（macOS / Linux 为 ~/.codex/config.toml）。',
      '无需登录 OpenAI 账号，保存后直接运行 codex 即可走 api.pirten.com 接口。',
    ],
  },
  {
    key: 'claude-code',
    tabLabel: 'Claude Code',
    cardTitle: 'Claude Code',
    cardSub: 'Anthropic 终端智能体',
    accent: '#d97757',
    gradient: 'linear-gradient(135deg, #e07a5f 0%, #c2553d 100%)',
    lang: 'JSON',
    title: 'Claude Code 环境配置',
    fileName: 'settings.json',
    windowsPath: 'C:\\Users\\<你的用户名>\\.claude\\settings.json',
    unixPath: '~/.claude/settings.json',
    defaultModel: '自动路由 · 直接运行 claude',
    modelsHint: '通过 ANTHROPIC_BASE_URL 指向中转接口，无需 Anthropic 官方订阅，内置关闭非必要遥测流量。',
    highlights: ['无需官方订阅', 'ANTHROPIC_AUTH_TOKEN 鉴权', '关闭非必要流量', '终端全功能 Agent'],
    quickOpen: 'Win + R 输入 %USERPROFILE%\\.claude 回车，即可直达配置目录',
    config: CLAUDE_CODE_SETTINGS_JSON,
    steps: [
      '若系统里曾配置过 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN 环境变量，请先清除避免冲突。',
      '下载或复制右侧内容覆盖到 settings.json（目录不存在就新建 .claude 文件夹）。',
      '终端直接运行 claude 即可使用；若提示已有登录态，按提示跳过登录即可。',
    ],
  },
  {
    key: 'opencode',
    tabLabel: 'OpenCode',
    cardTitle: 'OpenCode',
    cardSub: '开源多模型终端编程助手',
    accent: '#27272a',
    gradient: 'linear-gradient(135deg, #3f3f46 0%, #18181b 100%)',
    lang: 'JSON',
    title: 'OpenCode 全模型配置',
    fileName: 'opencode.json',
    windowsPath: 'C:\\Users\\<你的用户名>\\.config\\opencode\\opencode.json',
    unixPath: '~/.config/opencode/opencode.json（或项目根目录 ./opencode.json）',
    defaultModel: 'gpt-6.3-astra（内置 15 个模型）',
    modelsHint: '一次预置 15 个模型，均支持推理档位切换，上下文最高 1.05M，build / plan 双 Agent 均禁用 store。',
    highlights: ['内置 15 个模型', '1.05M 超长上下文', '全推理档位支持', 'build / plan 双模式'],
    quickOpen: 'Win + R 输入 %USERPROFILE%\\.config\\opencode 回车；也可直接放到项目根目录',
    config: OPENCODE_CONFIG_JSON,
    steps: [
      '把右侧 JSON 保存为 opencode.json，放到全局配置目录或当前项目根目录。',
      '若已有配置，把 provider.openai 与 agent 两段合并进去即可，apiKey 已写死在配置中。',
      '运行 opencode，在模型选择器里切换 openai/gpt-6.3-astra 或其它预置模型即可。',
    ],
  },
];
