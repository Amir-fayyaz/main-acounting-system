-- drizzle-kit does not support column-level collation (ORM 0.45.3).
-- Collations added manually for correctness (documented in item.schema.ts):
--   code: utf8mb4_0900_as_ci — case-insensitive (matches ItemCode.equals), accent-sensitive
--   barcode: utf8mb4_bin — opaque text, case-significant
--   normalized_name: utf8mb4_bin — already lowercased by the Persian normalizer
--   unit, status: utf8mb4_bin — strict CHECK behaviour
CREATE TABLE `items` (
	`id` varchar(64) NOT NULL,
	`tenant_id` varchar(64) NOT NULL,
	`code` varchar(50) NOT NULL COLLATE utf8mb4_0900_as_ci,
	`name` varchar(200) NOT NULL,
	`normalized_name` varchar(200) NOT NULL collate utf8mb4_bin,
	`unit` varchar(20) NOT NULL COLLATE utf8mb4_bin,
	`barcode` varchar(100) COLLATE utf8mb4_bin,
	`description` varchar(2000),
	`status` varchar(16) NOT NULL COLLATE utf8mb4_bin,
	`revision` int NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `items_id` PRIMARY KEY(`id`),
	CONSTRAINT `items_tenant_code_unique` UNIQUE(`tenant_id`,`code`),
	CONSTRAINT `items_tenant_barcode_unique` UNIQUE(`tenant_id`,`barcode`),
	CONSTRAINT `items_status_check` CHECK(status IN ('active','inactive')),
	CONSTRAINT `items_unit_check` CHECK(unit IN ('piece','kilogram','gram','meter','liter','box','pack'))
);
--> statement-breakpoint
CREATE INDEX `items_tenant_normalized_name_idx` ON `items` (`tenant_id`,`normalized_name`);--> statement-breakpoint
CREATE INDEX `items_tenant_status_idx` ON `items` (`tenant_id`,`status`);