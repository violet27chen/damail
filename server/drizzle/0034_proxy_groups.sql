CREATE TABLE "proxy_groups" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proxies" ADD COLUMN "group_id" integer;
--> statement-breakpoint
ALTER TABLE "proxies" ADD CONSTRAINT "proxies_group_id_proxy_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."proxy_groups"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "accounts" ADD COLUMN "proxy_group_id" integer;
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_proxy_group_id_proxy_groups_id_fk" FOREIGN KEY ("proxy_group_id") REFERENCES "public"."proxy_groups"("id") ON DELETE set null ON UPDATE no action;
