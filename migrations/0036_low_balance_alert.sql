ALTER TABLE `place` ADD `alert_below_minor` integer;--> statement-breakpoint
ALTER TABLE `settings` ADD `remind_low_balance` integer DEFAULT true NOT NULL;