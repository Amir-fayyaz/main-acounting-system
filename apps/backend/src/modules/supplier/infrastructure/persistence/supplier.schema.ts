import { sql } from 'drizzle-orm';
import {
  check,
  customType,
  datetime,
  index,
  int,
  json,
  mysqlTable,
  unique,
  varchar,
} from 'drizzle-orm/mysql-core';

import type { SupplierContactInfoProps } from '../../domain/value-objects/supplier-contact-info.js';
import type { SupplierStatusValue } from '../../domain/value-objects/supplier-status.js';

// Explicit collations keep duplicate/search semantics independent of the database default.
const supplierCode = customType<{ data: string }>({
  dataType: () => 'varchar(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_as_ci',
});
const normalizedName = customType<{ data: string }>({
  dataType: () => 'varchar(600) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin',
});

export const suppliers = mysqlTable(
  'suppliers',
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    code: supplierCode('code').notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    normalizedName: normalizedName('normalized_name').notNull(),
    identificationNumber: varchar('identification_number', { length: 50 }),
    contactInfo: json('contact_info').$type<SupplierContactInfoProps>(),
    status: varchar('status', { length: 8 }).$type<SupplierStatusValue>().notNull(),
    revision: int('revision').notNull(),
    createdAt: datetime('created_at', { fsp: 3 }).notNull(),
    updatedAt: datetime('updated_at', { fsp: 3 }).notNull(),
  },
  (table) => [
    unique('suppliers_tenant_code_unique').on(table.tenantId, table.code),
    // MySQL permits multiple NULLs in a unique key: absence is not a duplicate.
    unique('suppliers_tenant_identification_unique').on(table.tenantId, table.identificationNumber),
    index('suppliers_tenant_normalized_name_index').on(table.tenantId, table.normalizedName),
    check('suppliers_status_check', sql`BINARY \`status\` IN ('active', 'inactive')`),
    check('suppliers_revision_check', sql`\`revision\` >= 1`),
  ],
);
