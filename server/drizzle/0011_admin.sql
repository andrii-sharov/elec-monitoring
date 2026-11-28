CREATE TABLE "api_error_minute" (
	"minute" timestamp with time zone NOT NULL,
	"instance_id" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "api_error_minute_minute_instance_id_pk" PRIMARY KEY("minute","instance_id")
);
--> statement-breakpoint
ALTER TABLE "api_error_minute" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE INDEX "delivery_failed_idx" ON "delivery" USING btree ("last_attempt_at" DESC NULLS FIRST) WHERE status = 'FAILED';