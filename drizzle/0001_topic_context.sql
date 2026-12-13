CREATE TABLE `topic_context` (
	`key` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`message_id` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	`content` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `topic_context_scope_message` ON `topic_context` (`scope`,`message_id`);--> statement-breakpoint
CREATE INDEX `topic_context_expiry` ON `topic_context` (`expires_at`);