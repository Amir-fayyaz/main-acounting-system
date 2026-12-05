CREATE TABLE `suppliers` (
	`id` varchar(64) NOT NULL,
	`tenant_id` varchar(64) NOT NULL,
	`code` varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci NOT NULL,
	`name` varchar(200) NOT NULL,
	`normalized_name` varchar(600) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
	`identification_number` varchar(50),
	`contact_info` json,
	`status` varchar(8) NOT NULL,
	`revision` int NOT NULL,
	`created_at` datetime(3) NOT NULL,
	`updated_at` datetime(3) NOT NULL,
	CONSTRAINT `suppliers_id` PRIMARY KEY(`id`),
	CONSTRAINT `suppliers_tenant_code_unique` UNIQUE(`tenant_id`,`code`),
	CONSTRAINT `suppliers_tenant_identification_unique` UNIQUE(`tenant_id`,`identification_number`),
	CONSTRAINT `suppliers_status_check` CHECK(BINARY `status` IN ('active', 'inactive')),
	CONSTRAINT `suppliers_revision_check` CHECK(`revision` >= 1)
);
--> statement-breakpoint
CREATE INDEX `suppliers_tenant_normalized_name_index` ON `suppliers` (`tenant_id`,`normalized_name`);