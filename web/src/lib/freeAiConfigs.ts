/**
 * 免费 AI 中转（api.pirten.com）客户端配置。
 * 按用户要求：配置与密钥直接写死在前端，不隐藏、不脱敏，方便内网用户直接复制使用。
 */

export const FREE_AI_API_KEY = 'sk-162c79fe08967daf9b45b5af3f56e1e238d3a01e8b1b80155a3b082998c0f29c';
export const FREE_AI_BASE_URL = 'https://api.pirten.com/v1';
export const FREE_AI_ANTHROPIC_BASE_URL = 'https://api.pirten.com';

/** Codex config.toml（默认模式与 API Key 模式内容一致，已内置 experimental_bearer_token，无需 codex login） */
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

export type FreeAiToolKey = 'codex' | 'codex-apikey' | 'claude-code' | 'opencode';

export type FreeAiToolPreset = {
  key: FreeAiToolKey;
  tabLabel: string;
  title: string;
  fileName: string;
  windowsPath: string;
  unixPath: string;
  defaultModel: string;
  modelsHint: string;
  config: string;
  steps: string[];
};

export const FREE_AI_PRESETS: FreeAiToolPreset[] = [
  {
    key: 'codex',
    tabLabel: 'Codex',
    title: 'Codex CLI 配置（config.toml）',
    fileName: 'config.toml',
    windowsPath: 'C:\\Users\\<你的用户名>\\.codex\\config.toml',
    unixPath: '~/.codex/config.toml',
    defaultModel: 'gpt-6.3-astra',
    modelsHint: '默认模型 gpt-6.3-astra（思考强度 persistent），已开启联网搜索、WebSocket 与图像生成。',
    config: CODEX_CONFIG_TOML,
    steps: [
      '关闭正在运行的 Codex，用下面的「下载 config.toml」或复制内容覆盖到上述配置文件路径（目录不存在就先新建 .codex 文件夹）。',
      '配置里已经内置了 experimental_bearer_token 和自定义 Header，不需要再执行 codex login 或设置环境变量。',
      '保存后直接在终端运行 codex 即可使用，默认模型为 gpt-6.3-astra。',
    ],
  },
  {
    key: 'codex-apikey',
    tabLabel: 'Codex（API Key 模式）',
    title: 'Codex API Key 模式配置（config.toml）',
    fileName: 'config.toml',
    windowsPath: 'C:\\Users\\<你的用户名>\\.codex\\config.toml',
    unixPath: '~/.codex/config.toml',
    defaultModel: 'gpt-6.3-astra',
    modelsHint: '与上方 Codex 配置一致：requires_openai_auth = false，密钥直接走 experimental_bearer_token 鉴权。',
    config: CODEX_CONFIG_TOML,
    steps: [
      '这份 API Key 模式配置与 Codex 主配置内容相同，密钥已写死在 experimental_bearer_token 中。',
      '完整覆盖 C:\\Users\\<你的用户名>\\.codex\\config.toml（macOS / Linux 为 ~/.codex/config.toml）。',
      '无需登录 OpenAI 账号，保存后直接运行 codex 即可走 api.pirten.com 接口。',
    ],
  },
  {
    key: 'claude-code',
    tabLabel: 'Claude Code',
    title: 'Claude Code 配置（settings.json）',
    fileName: 'settings.json',
    windowsPath: 'C:\\Users\\<你的用户名>\\.claude\\settings.json',
    unixPath: '~/.claude/settings.json',
    defaultModel: '由中转站自动映射（直接运行 claude）',
    modelsHint: '通过 ANTHROPIC_BASE_URL 指向 https://api.pirten.com，ANTHROPIC_AUTH_TOKEN 鉴权，无需 Anthropic 官方订阅。',
    config: CLAUDE_CODE_SETTINGS_JSON,
    steps: [
      '如果之前设置过 ANTHROPIC_BASE_URL / ANTHROPIC_AUTH_TOKEN 系统环境变量，请先清除或在终端会话里以配置文件的 env 为准。',
      '用下面的「下载 settings.json」或复制内容覆盖到上述路径（目录不存在就新建 .claude 文件夹）。',
      '保存后直接在终端运行 claude 即可使用。注意：若 ~/.claude.json 里有旧登录态提示，按提示跳过登录即可。',
    ],
  },
  {
    key: 'opencode',
    tabLabel: 'OpenCode',
    title: 'OpenCode 配置（opencode.json）',
    fileName: 'opencode.json',
    windowsPath: 'C:\\Users\\<你的用户名>\\.config\\opencode\\opencode.json',
    unixPath: '~/.config/opencode/opencode.json（也可放在项目根目录 ./opencode.json）',
    defaultModel: 'gpt-6.3-astra（内置 15 个模型可选）',
    modelsHint: '已预置 gpt-6.3-astra、gpt-6、gpt-6.2-sol、gpt-5.6 等 15 个模型，全部支持推理档位切换，上下文 1.05M（Spark 128K）。',
    config: OPENCODE_CONFIG_JSON,
    steps: [
      '把下面的 JSON 保存为 opencode.json，放到上述全局配置目录（或当前项目根目录）。',
      '如果已有 opencode.json，把 provider.openai 和 agent 两段合并进去即可，apiKey 已直接写死在配置中。',
      '运行 opencode，通过模型选择器切换到 openai/gpt-6.3-astra 或其它已预置的模型即可。',
    ],
  },
];
