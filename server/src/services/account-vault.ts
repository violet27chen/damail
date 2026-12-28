import { eq, inArray } from 'drizzle-orm';
import { db } from '../db/index.js';
import { settings } from '../db/schema.js';
import { decryptSecret, encryptSecret } from '../lib/crypto.js';
import { generateTotp, parseTotpInput, type TotpCode, type TotpConfig } from '../lib/totp.js';

type VaultValue = {
  passwordEnc?: string;
  totpEnc?: string;
  region?: string;
  description?: string;
  /** 加密保存的 ChatGPT 凭证（用于查询 VIP 账号的 GPT 额度） */
  chatgptAuthEnc?: string;
};

/** 账号绑定的 ChatGPT 凭证（来自 Codex auth.json 或 access_token） */
export type ChatGptAuth = {
  accessToken: string;
  refreshToken: string | null;
  accountId: string | null;
  email: string | null;
  clientId: string | null;
  updatedAt: string;
};

export type AccountVaultFlags = {
  hasAccountPassword: boolean;
  hasTotp: boolean;
  region: string | null;
  description: string | null;
};

export type AccountVaultStatus = {
  serverTimeMs: number;
  accounts: Record<string, { hasPassword: boolean; totp: TotpCode | null; region: string | null; description: string | null }>;
};

export const vaultKey = (accountId: number) => `account-vault:${accountId}`;

function parseAccountId(key: string): number | null {
  if (!key.startsWith('account-vault:')) return null;
  const id = Number(key.slice('account-vault:'.length));
  return Number.isInteger(id) && id > 0 ? id : null;
}

function normalizeText(raw: unknown): string | null {
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

/** 批量读取每个账号是否已保存网页登录密码 / 验证器密钥 / 国家地区 / 描述（不解密） */
export async function getAccountVaultFlags(accountIds: number[]): Promise<Map<number, AccountVaultFlags>> {
  const result = new Map<number, AccountVaultFlags>();
  if (!accountIds.length) return result;
  const keys = accountIds.map(vaultKey);
  const rows = await db.select().from(settings).where(inArray(settings.key, keys));
  for (const row of rows) {
    const id = parseAccountId(row.key);
    if (id === null) continue;
    const val = (row.value ?? {}) as VaultValue;
    result.set(id, {
      hasAccountPassword: typeof val.passwordEnc === 'string' && val.passwordEnc.length > 0,
      hasTotp: typeof val.totpEnc === 'string' && val.totpEnc.length > 0,
      region: normalizeText(val.region),
      description: normalizeText(val.description),
    });
  }
  return result;
}

/** 读取并解密指定账号的网页登录密码 */
export async function getAccountPassword(accountId: number): Promise<string | null> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, vaultKey(accountId)) });
  const val = (row?.value ?? {}) as VaultValue;
  if (typeof val.passwordEnc !== 'string' || !val.passwordEnc) return null;
  return decryptSecret(val.passwordEnc);
}

/** 批量获取账号保险箱状态、地区、描述与实时 TOTP 验证码（单条损坏不影响其他账号） */
export async function getAllAccountVaultStatus(accountIds: number[], nowMs = Date.now()): Promise<AccountVaultStatus> {
  const accountsMap: AccountVaultStatus['accounts'] = {};
  for (const id of accountIds) accountsMap[String(id)] = { hasPassword: false, totp: null, region: null, description: null };
  if (!accountIds.length) return { serverTimeMs: nowMs, accounts: accountsMap };

  const keys = accountIds.map(vaultKey);
  const rows = await db.select().from(settings).where(inArray(settings.key, keys));
  for (const row of rows) {
    const id = parseAccountId(row.key);
    if (id === null) continue;
    const val = (row.value ?? {}) as VaultValue;
    const hasPassword = typeof val.passwordEnc === 'string' && val.passwordEnc.length > 0;
    const region = normalizeText(val.region);
    const description = normalizeText(val.description);
    let totp: TotpCode | null = null;
    if (typeof val.totpEnc === 'string' && val.totpEnc) {
      try {
        const cfg = JSON.parse(decryptSecret(val.totpEnc)) as TotpConfig;
        totp = generateTotp(cfg, nowMs);
      } catch (err) {
        console.warn(`[vault] 解密账号 ${id} 的 TOTP 密钥失败:`, err instanceof Error ? err.message : err);
      }
    }
    accountsMap[String(id)] = { hasPassword, totp, region, description };
  }
  return { serverTimeMs: nowMs, accounts: accountsMap };
}

/** 加密保存或清除账号密码 / 验证器密钥，并更新可选的国家地区与描述；均为空时删除 settings 记录 */
export async function saveAccountVault(
  accountId: number,
  patch: {
    accountPassword?: string;
    clearAccountPassword?: boolean;
    totpSecret?: string;
    clearTotpSecret?: boolean;
    region?: string | null;
    description?: string | null;
  },
): Promise<AccountVaultFlags> {
  const key = vaultKey(accountId);
  const existing = await db.query.settings.findFirst({ where: eq(settings.key, key) });
  const next: VaultValue = { ...((existing?.value ?? {}) as VaultValue) };

  if (patch.clearAccountPassword) delete next.passwordEnc;
  else if (patch.accountPassword) next.passwordEnc = encryptSecret(patch.accountPassword);

  if (patch.clearTotpSecret) delete next.totpEnc;
  else if (patch.totpSecret?.trim()) {
    const cfg = parseTotpInput(patch.totpSecret);
    next.totpEnc = encryptSecret(JSON.stringify(cfg));
  }

  if (patch.region !== undefined) {
    const cleaned = patch.region?.trim() ?? '';
    if (cleaned) next.region = cleaned;
    else delete next.region;
  }

  if (patch.description !== undefined) {
    const cleaned = patch.description?.trim() ?? '';
    if (cleaned) next.description = cleaned;
    else delete next.description;
  }

  if (!next.passwordEnc && !next.totpEnc && !next.region && !next.description && !next.chatgptAuthEnc) {
    await db.delete(settings).where(eq(settings.key, key));
    return { hasAccountPassword: false, hasTotp: false, region: null, description: null };
  }

  await db
    .insert(settings)
    .values({ key, value: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });

  return {
    hasAccountPassword: Boolean(next.passwordEnc),
    hasTotp: Boolean(next.totpEnc),
    region: normalizeText(next.region),
    description: normalizeText(next.description),
  };
}

/** 读取并解密账号绑定的 ChatGPT 凭证 */
export async function getChatGptAuth(accountId: number): Promise<ChatGptAuth | null> {
  const row = await db.query.settings.findFirst({ where: eq(settings.key, vaultKey(accountId)) });
  const val = (row?.value ?? {}) as VaultValue;
  if (typeof val.chatgptAuthEnc !== 'string' || !val.chatgptAuthEnc) return null;
  try {
    const parsed = JSON.parse(decryptSecret(val.chatgptAuthEnc)) as Partial<ChatGptAuth>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' && parsed.refreshToken ? parsed.refreshToken : null,
      accountId: typeof parsed.accountId === 'string' && parsed.accountId ? parsed.accountId : null,
      email: typeof parsed.email === 'string' && parsed.email ? parsed.email : null,
      clientId: typeof parsed.clientId === 'string' && parsed.clientId ? parsed.clientId : null,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
    };
  } catch (err) {
    console.warn(`[vault] 解密账号 ${accountId} 的 ChatGPT 凭证失败:`, err instanceof Error ? err.message : err);
    return null;
  }
}

/** 保存（或传 null 清除）账号绑定的 ChatGPT 凭证 */
export async function saveChatGptAuth(accountId: number, auth: ChatGptAuth | null): Promise<void> {
  const key = vaultKey(accountId);
  const existing = await db.query.settings.findFirst({ where: eq(settings.key, key) });
  const next: VaultValue = { ...((existing?.value ?? {}) as VaultValue) };
  if (auth) next.chatgptAuthEnc = encryptSecret(JSON.stringify(auth));
  else delete next.chatgptAuthEnc;

  if (!next.passwordEnc && !next.totpEnc && !next.region && !next.description && !next.chatgptAuthEnc) {
    await db.delete(settings).where(eq(settings.key, key));
    return;
  }
  await db
    .insert(settings)
    .values({ key, value: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.key, set: { value: next, updatedAt: new Date() } });
}

/** 删除账号时同步清理其保险箱记录 */
export async function deleteAccountVault(accountId: number): Promise<void> {
  await db.delete(settings).where(eq(settings.key, vaultKey(accountId)));
}
