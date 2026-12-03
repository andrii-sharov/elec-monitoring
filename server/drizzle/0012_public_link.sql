CREATE TYPE "public"."public_link_level" AS ENUM('STATE', 'HISTORY', 'PEOPLE');--> statement-breakpoint
CREATE TABLE "public_link" (
	"id" uuid PRIMARY KEY NOT NULL,
	"device_id" uuid NOT NULL,
	"token_hash" "bytea" NOT NULL,
	"level" "public_link_level" NOT NULL,
	"label" text,
	"expires_at" timestamp with time zone,
	"last_viewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_link_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "public_link_token_hash_check" CHECK (octet_length(token_hash) = 32),
	CONSTRAINT "public_link_label_check" CHECK (label <> '')
);
--> statement-breakpoint
ALTER TABLE "public_link" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "public_link" ADD CONSTRAINT "public_link_device_id_device_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."device"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "public_link_device_id_idx" ON "public_link" USING btree ("device_id");