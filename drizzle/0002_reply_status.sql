CREATE TABLE `reply_status` (
	`key` text PRIMARY KEY NOT NULL,
	`state` text NOT NULL,
	`banner_id` integer,
	`banner_stage` text,
	`attempted` integer NOT NULL,
	`lock_token` text,
	`lock_until` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `reply_status_expiry` ON `reply_status` (`expires_at`);