CREATE TABLE "qqbot_connections" (
	"id" integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "qqbot_connections_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 2147483647 START WITH 1 CACHE 1),
	"user_id" integer NOT NULL,
	"app_id" text NOT NULL,
	"app_secret_enc" text NOT NULL,
	"qq_openid" text,
	"name" text DEFAULT '' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_startup_ms" double precision,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "qqbot_connections_appId_unique" UNIQUE("app_id")
);
--> statement-breakpoint
ALTER TABLE "qqbot_connections" ADD CONSTRAINT "qqbot_connections_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "qqbot_connections_user" ON "qqbot_connections" USING btree ("user_id");