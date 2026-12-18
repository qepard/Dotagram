CREATE TABLE `codex_usage_report` (
	`key` text PRIMARY KEY NOT NULL,
	`message_id` integer,
	`observed_at` integer,
	`creating` integer NOT NULL,
	`lock_token` text,
	`lock_until` integer NOT NULL
);
