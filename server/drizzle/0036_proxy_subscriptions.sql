CREATE TABLE "proxy_subscriptions" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "proxy_subscriptions_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"name" text NOT NULL,
	"url" text NOT NULL,
	"group_id" integer,
	"auto_refresh_min" integer,
	"last_sync_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "proxy_subscriptions_url_unique" UNIQUE("url")
);
--> statement-breakpoint
ALTER TABLE "proxies" ADD COLUMN "subscription_id" integer;--> statement-breakpoint
ALTER TABLE "proxy_subscriptions" ADD CONSTRAINT "proxy_subscriptions_group_id_proxy_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."proxy_groups"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proxies" ADD CONSTRAINT "proxies_subscription_id_proxy_subscriptions_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."proxy_subscriptions"("id") ON DELETE set null ON UPDATE no action;
