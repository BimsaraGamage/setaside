ALTER TABLE `day_event` ADD `sender` text;--> statement-breakpoint
ALTER TABLE `day_event` ADD `asks` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `day_event` ADD `spend_id` text;--> statement-breakpoint
ALTER TABLE `day_event` ADD `note` text;--> statement-breakpoint
ALTER TABLE `day_event` ADD `place_id` text;--> statement-breakpoint
ALTER TABLE `day_event` ADD `card_id` text;--> statement-breakpoint
CREATE INDEX `day_event_user_sender_idx` ON `day_event` (`user_id`,`sender`);