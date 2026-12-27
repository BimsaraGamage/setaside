CREATE TABLE `helper_ask` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`state` text NOT NULL,
	`text` text,
	`data` text,
	`rounds` text DEFAULT '[]' NOT NULL,
	`answer` text,
	`answer_round` integer,
	`cards` text DEFAULT '[]' NOT NULL,
	`saved` text DEFAULT '[]' NOT NULL,
	`reads` text NOT NULL,
	`tries` integer DEFAULT 0 NOT NULL,
	`claim` text,
	`claimed_at` integer,
	`asked_at` integer NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `helper_ask_user_state_idx` ON `helper_ask` (`user_id`,`state`,`asked_at`);--> statement-breakpoint
CREATE INDEX `helper_ask_asked_at_idx` ON `helper_ask` (`asked_at`);--> statement-breakpoint
CREATE TABLE `helper_key` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`key_hash` text NOT NULL,
	`last_seen_at` integer,
	`waits_until` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `helper_key_user_id_unique` ON `helper_key` (`user_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `helper_key_key_hash_unique` ON `helper_key` (`key_hash`);