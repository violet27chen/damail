CREATE TABLE "wechatbot_connections" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "wechatbot_connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"bot_id" text NOT NULL,
	"token_enc" text NOT NULL,
	"base_url" text DEFAULT 'https://ilinkai.weixin.qq.com' NOT NULL,
	"owner_ilink_user_id" text,
	"owner_key_hash" text NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_startup_ms" double precision,
	"sync_buf" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wechatbot_connections_botId_unique" UNIQUE("bot_id")
);
--> statement-breakpoint
CREATE INDEX "wechatbot_connections_owner" ON "wechatbot_connections" USING btree ("owner_key_hash");