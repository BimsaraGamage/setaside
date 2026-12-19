CREATE TABLE `day_event` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`ref` text NOT NULL,
	`kind` text NOT NULL,
	`day` text NOT NULL,
	`at` text,
	`title` text NOT NULL,
	`amount_minor` integer,
	`currency` text,
	`status` text,
	`recorded_in` text,
	`mark` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `day_event_user_ref_idx` ON `day_event` (`user_id`,`ref`);--> statement-breakpoint
CREATE INDEX `day_event_user_day_idx` ON `day_event` (`user_id`,`day`);