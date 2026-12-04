import { sql } from 'drizzle-orm';
import { check, datetime, index, int, mysqlTable, unique, varchar } from 'drizzle-orm/mysql-core';
import type { Database } from '../../../../infrastructure/database/database.module.js';
import { ItemCode } from '../../domain/value-objects/item-code.js';
import { ItemName } from '../../domain/value-objects/item-name.js';
import { ItemBarcode } from '../../domain/value-objects/item-barcode.js';
import { ITEM_UNITS } from '../../domain/value-objects/unit-of-measure.js';

/**
 * The items table (INV-001.2).
 *
 * This table belongs to the inventory module, and only that module reaches it:
 * the Drizzle table object, the adapter, the mapper and the DDL all live inside
 * the module's `infrastructure/persistence/`, and no other module may import
 * any of them (ADR-003 section 4; enforced by
 * `src/modules/module-boundaries.spec.ts`).
 *
 * Columns are exactly the item-level information the aggregate owns:
 *
 * - `id` — the stable UUID identity. Primary key, so an id is never reused.
 * - `tenant_id` — the owning tenant, **NOT NULL**. Every read narrows on it and
 *   every write is checked against the ambient scope, so one company's items
 *   never mix with another's (IAM-007; doc 26).
 * - `code` — the item code, bounded to match `ItemCode` and unique per tenant.
 *   Case-insensitive (accent-sensitive) collation matches the domain rule
 *   `ItemCode.equals` (lowercase comparison).
 * - `name` — the display name.
 * - `normalized_name` — the normalized form of `name`, stored for search.
 *   Binary collation: the shared Persian normalizer has already lowercased and
 *   canonicalized the text, so comparison is byte-exact.
 * - `unit` — the unit of measure, bounded to the system list `ITEM_UNITS`.
 *   Stored as VARCHAR with CHECK (not ENUM) so an invalid value raises
 *   `ER_CHECK_CONSTRAINT_VIOLATED` (3819), which the adapter translates.
 * - `barcode` — the optional barcode, bounded to match `ItemBarcode`.
 *   Binary collation: barcodes are opaque text, case-significant and
 *   leading-zero-preserving.
 * - `description` — optional free text.
 * - `status` — the two-state lifecycle, **VARCHAR with CHECK** (not ENUM) so
 *   invalid values produce a deterministic CHECK violation rather than
 *   `ER_DATA_TRUNCATED`.
 * - `revision` — the optimistic-concurrency token (SHR-008). The adapter's
 *   compare-and-swap writes `revision = expected + 1` and matches on the old
 *   value, so a stale write affects zero rows.
 * - `created_at` / `updated_at` — UTC instants. `created_at` never changes;
 *   `updated_at` advances on every accepted write.
 *
 * Four constraints carry the ticket's rules at the storage layer:
 *
 * - `UNIQUE (tenant_id, code)` — one code per company. The same code in two
 *   companies is deliberately allowed.
 * - `UNIQUE (tenant_id, barcode)` — one barcode per company. MySQL treats
 *   `NULL` as distinct in a unique index, so multiple items with no barcode
 *   are allowed while any two items that *have* the same barcode conflict.
 * - `CHECK (status IN ('active','inactive'))` — storage can never hold a
 *   status the domain does not define.
 * - `CHECK (unit IN ('piece','kilogram','gram','meter','liter','box','pack'))`
 *   — storage can never hold a unit outside the system list.
 *
 * Indexes:
 *
 * - `items_tenant_normalized_name_idx (tenant_id, normalized_name)` — the
 *   search probe: tenant-scoped prefix and contains queries on the normalized
 *   name.
 * - `items_tenant_status_idx (tenant_id, status)` — status filtering for list
 *   and search.
 *
 * There are deliberately no foreign keys: no cross-module foreign keys are
 * allowed (ADR-001 section 5), and the tenant is another module's table.
 */
export const ITEMS_TABLE_NAME = 'items';

export const items = mysqlTable(
  ITEMS_TABLE_NAME,
  {
    id: varchar('id', { length: 64 }).primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    code: varchar('code', { length: ItemCode.MAX_LENGTH }).notNull(),
    name: varchar('name', { length: ItemName.MAX_LENGTH }).notNull(),
    normalizedName: varchar('normalized_name', { length: ItemName.MAX_LENGTH }).notNull(),
    unit: varchar('unit', { length: 20 }).notNull(),
    barcode: varchar('barcode', { length: ItemBarcode.MAX_LENGTH }),
    description: varchar('description', { length: 2000 }),
    status: varchar('status', { length: 16 }).notNull(),
    revision: int('revision').notNull(),
    createdAt: datetime('created_at', { fsp: 3 }).notNull(),
    updatedAt: datetime('updated_at', { fsp: 3 }).notNull(),
  },
  (table) => [
    unique('items_tenant_code_unique').on(table.tenantId, table.code),
    unique('items_tenant_barcode_unique').on(table.tenantId, table.barcode),
    index('items_tenant_normalized_name_idx').on(table.tenantId, table.normalizedName),
    index('items_tenant_status_idx').on(table.tenantId, table.status),
    check('items_status_check', sql`status IN ('active','inactive')`),
    check(
      'items_unit_check',
      sql`unit IN ('piece','kilogram','gram','meter','liter','box','pack')`,
    ),
  ],
);

/**
 * The items schema as versioned, reviewable DDL (doc 07: migrations are owned,
 * versioned and reviewable, and constraints are enforced in the database too).
 *
 * It mirrors `items` statement for statement — the Drizzle table is the
 * type-level truth, this is the executable one. Idempotent (`IF NOT EXISTS`),
 * so provisioning runs safely on any environment, any number of times.
 *
 * Collation decisions (documented because they affect correctness):
 * - `code`: `utf8mb4_0900_as_ci` — case-insensitive (matches `ItemCode.equals`)
 *   but accent-sensitive (so `CAFÉ` and `CAFE` are different, as the domain
 *   treats them).
 * - `barcode`: `utf8mb4_bin` — opaque text, case-significant, leading-zero
 *   preserving.
 * - `normalized_name`: `utf8mb4_bin` — already lowercased and canonicalized by
 *   the shared Persian normalizer, so byte-exact comparison is correct.
 *
 * The Drizzle table object above does not express collation (the ORM version
 * in use has no column-level collation support), so the DDL below carries it.
 */
export const ITEMS_SCHEMA_VERSION = 1;

const UNIT_LIST_SQL = ITEM_UNITS.map((unit) => `'${unit}'`).join(',');

export const ITEM_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS \`${ITEMS_TABLE_NAME}\` (
    \`id\` varchar(64) NOT NULL,
    \`tenant_id\` varchar(64) NOT NULL,
    \`code\` varchar(${ItemCode.MAX_LENGTH}) NOT NULL COLLATE utf8mb4_0900_as_ci,
    \`name\` varchar(${ItemName.MAX_LENGTH}) NOT NULL,
    \`normalized_name\` varchar(${ItemName.MAX_LENGTH}) NOT NULL COLLATE utf8mb4_bin,
    \`unit\` varchar(20) NOT NULL COLLATE utf8mb4_bin,
    \`barcode\` varchar(${ItemBarcode.MAX_LENGTH}) COLLATE utf8mb4_bin,
    \`description\` varchar(2000),
    \`status\` varchar(16) NOT NULL COLLATE utf8mb4_bin,
    \`revision\` int NOT NULL,
    \`created_at\` datetime(3) NOT NULL,
    \`updated_at\` datetime(3) NOT NULL,
    CONSTRAINT \`items_id\` PRIMARY KEY(\`id\`),
    CONSTRAINT \`items_tenant_code_unique\` UNIQUE(\`tenant_id\`,\`code\`),
    CONSTRAINT \`items_tenant_barcode_unique\` UNIQUE(\`tenant_id\`,\`barcode\`),
    KEY \`items_tenant_normalized_name_idx\` (\`tenant_id\`,\`normalized_name\`),
    KEY \`items_tenant_status_idx\` (\`tenant_id\`,\`status\`),
    CONSTRAINT \`items_status_check\` CHECK(\`status\` IN ('active','inactive')),
    CONSTRAINT \`items_unit_check\` CHECK(\`unit\` IN (${UNIT_LIST_SQL}))
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

/**
 * The reverse of {@link ITEM_DDL}: the down migration.
 *
 * The project's migrations are forward-only in the journal, so reversibility is
 * stated here — in the module's own schema, beside the up statements — and
 * proven by an integration test that applies the up DDL, seeds a row, drops the
 * table through this statement and applies the up DDL again.
 *
 * `items` is reference data at this stage (nothing references it yet) and holds
 * no financial history, so a table drop is a recoverable reversal (doc 07).
 * Once warehouse movements reference items, removal becomes a lifecycle change
 * (`status = 'inactive'`) and never a table drop.
 */
export const ITEM_DOWN_DDL: readonly string[] = [`DROP TABLE IF EXISTS \`${ITEMS_TABLE_NAME}\``];

/**
 * Applies the items schema this ticket owns. Safe to call repeatedly: the
 * statement is idempotent, nothing is dropped and no data is rewritten
 * (doc 07 — a destructive migration without a recovery plan is not allowed).
 */
export async function ensureItemSchema(database: Database): Promise<void> {
  for (const statement of ITEM_DDL) {
    await database.execute(sql.raw(statement));
  }
}
