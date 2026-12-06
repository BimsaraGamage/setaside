CREATE TABLE `split` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`cycle_id` text NOT NULL,
	`what` text NOT NULL,
	`made_on` text NOT NULL,
	`currency` text NOT NULL,
	`total_minor` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`cycle_id`) REFERENCES `cycle`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `split_user_id_idx` ON `split` (`user_id`);--> statement-breakpoint
CREATE INDEX `split_cycle_id_idx` ON `split` (`cycle_id`);--> statement-breakpoint
ALTER TABLE `commitment` ADD `kept_minor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `income` ADD `kept_for_id` text;--> statement-breakpoint
ALTER TABLE `income` ADD `kept_minor` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
-- SAB-100: a split row for every split made so far, from its entries. Paid by me: the
-- total is my share plus the money lent. Paid by someone else: only my share was known.
INSERT INTO `split` (`id`, `user_id`, `cycle_id`, `what`, `made_on`, `currency`, `total_minor`, `created_at`, `updated_at`)
SELECT d.`split_id`, d.`user_id`, d.`cycle_id`,
  COALESCE((SELECT s.`note` FROM `spend` s WHERE s.`split_id` = d.`split_id` LIMIT 1), 'Split bill'),
  MIN(d.`made_on`), d.`currency`,
  CASE WHEN SUM(d.`direction` = 'lent') > 0
    THEN SUM(CASE WHEN d.`direction` = 'lent' THEN d.`amount_minor` ELSE 0 END)
      + COALESCE((SELECT s.`amount_minor` FROM `spend` s WHERE s.`split_id` = d.`split_id` LIMIT 1), 0)
    ELSE NULL END,
  MIN(d.`created_at`), MIN(d.`updated_at`)
FROM `person_debt` d WHERE d.`split_id` IS NOT NULL GROUP BY d.`split_id`;
