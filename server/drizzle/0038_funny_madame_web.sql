ALTER TABLE "accounts" ADD COLUMN "gpt_subscription" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "muse_subscription" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "muse_quota_tokens" bigint;
--> statement-breakpoint
-- 已绑定 ChatGPT 凭证的老账号自动勾选 GPT 订阅；未绑定凭证的账号保持关闭，需在设置里手动勾选
UPDATE "accounts" SET "gpt_subscription" = true
WHERE id IN (
  SELECT substring(key from 'account-vault:([0-9]+)$')::int
  FROM "settings"
  WHERE key LIKE 'account-vault:%'
    AND coalesce(value->>'chatgptAuthEnc', '') <> ''
);
--> statement-breakpoint
-- 说明里同时包含 muse 和「N亿 token」的老账号自动勾选 Muse 订阅并带入额度（如「有60亿token的muse账号」→ 6000000000）
UPDATE "accounts" SET "muse_subscription" = true,
  "muse_quota_tokens" = (substring(v.value->>'description' from '([0-9]+(?:\.[0-9]+)?)\s*亿')::numeric * 100000000)::bigint
FROM "settings" v
WHERE v.key = 'account-vault:' || "accounts".id
  AND v.value->>'description' ~* 'muse'
  AND v.value->>'description' ~* '[0-9]+(?:\.[0-9]+)?\s*亿\s*(token|词元)';