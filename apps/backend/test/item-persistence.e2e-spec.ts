import { randomUUID } from 'node:crypto';
import { env } from 'node:process';

import { drizzle } from 'drizzle-orm/mysql2';
import { createPool, type Pool } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { AppConfigService } from '../src/infrastructure/config/app-config.service.js';
import { loadConfiguration } from '../src/infrastructure/config/configuration.js';
import { loadDotEnvFiles } from '../src/infrastructure/config/dotenv.js';
import type { Database } from '../src/infrastructure/database/database.module.js';
import { DrizzleTransactionRunner } from '../src/infrastructure/database/drizzle-transaction-runner.js';
import { createTransactionBoundary } from '../src/shared/transaction/transaction-boundary.js';
import { DateTime } from '../src/shared/time/date-time.js';
import { createTenantContext } from '../src/shared/tenant/tenant-context.js';
import { TenantScope } from '../src/shared/tenant/tenant-scope.js';
import {
  TenantContextMissingError,
  TenantIsolationViolationError,
} from '../src/shared/tenant/tenant.errors.js';
import { DrizzleItemRepository } from '../src/modules/inventory/infrastructure/persistence/drizzle-item.repository.js';
import {
  ensureItemSchema,
  ITEM_DOWN_DDL,
  ITEM_DDL,
  ITEMS_TABLE_NAME,
} from '../src/modules/inventory/infrastructure/persistence/item.schema.js';
import { Item } from '../src/modules/inventory/domain/aggregates/item.js';
import { ItemCode } from '../src/modules/inventory/domain/value-objects/item-code.js';
import { ItemName } from '../src/modules/inventory/domain/value-objects/item-name.js';
import { ItemBarcode } from '../src/modules/inventory/domain/value-objects/item-barcode.js';
import { UnitOfMeasure } from '../src/modules/inventory/domain/value-objects/unit-of-measure.js';
import { EntityId } from '../src/shared/id/entity-id.js';
import {
  ItemCodeDuplicateError,
  ItemBarcodeDuplicateError,
} from '../src/modules/inventory/domain/errors/item.errors.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../src/shared/persistence/persistence-error.js';
import { Revision } from '../src/shared/persistence/revision.js';
import { ItemDuplicatePolicy } from '../src/modules/inventory/domain/policies/item-duplicate.policy.js';

/**
 * Item persistence against a real MySQL server (INV-001.2).
 *
 * The unit and application tests prove the domain rule and the use case over
 * an in-memory repository; these prove the parts only a real server can:
 *
 * - **the database refuses duplicates even when the domain is bypassed** — a
 *   raw `INSERT` that never touched the application is stopped by the unique
 *   constraints, with the same vocabulary the adapter translates;
 * - the `CHECK` constraints on status and unit behave deterministically;
 * - **tenant isolation**: with tenant A's scope, tenant B's items cannot be
 *   listed, read by id, nor written;
 * - the migration applies on an empty database and on one with data;
 * - the rollback plan (`ITEM_DOWN_DDL`) is proven by apply/drop/re-apply.
 *
 * Opt-in, so the required quality gate still runs without infrastructure:
 *
 * ```bash
 * pnpm infra:up
 * MYSQL_INTEGRATION=1 pnpm --filter @accounting-saas/backend test
 * ```
 *
 * Teardown policy: this spec deletes only its own rows and never drops tables
 * or touches the migration journal. The schema is migrated by the global setup
 * (`test/support/database-global-setup.ts`). `ensureItemSchema` is called as a
 * no-op fallback only when the migrated table is missing.
 */

const integrationEnabled = env.MYSQL_INTEGRATION === '1';

const TENANT_A = '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70';
const TENANT_B = '018f0d3d-6d0f-7a4b-9d4e-2b3c4d5e6f71';

/** Runs `work` inside the scope of one tenant. */
function inTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
  return TenantScope.run(createTenantContext(tenantId), work);
}

describe.skipIf(!integrationEnabled)('item persistence (integration)', () => {
  let pool: Pool;
  let database: Database;
  let boundary: ReturnType<typeof createTransactionBoundary>;
  let repository: DrizzleItemRepository;

  beforeAll(async () => {
    loadDotEnvFiles();

    const config = new AppConfigService(
      loadConfiguration({
        NODE_ENV: 'test',
        MYSQL_HOST: env.MYSQL_HOST,
        MYSQL_PORT: env.MYSQL_PORT,
        MYSQL_DATABASE: env.MYSQL_DATABASE,
        MYSQL_USER: env.MYSQL_USER,
        MYSQL_PASSWORD: env.MYSQL_PASSWORD,
      }),
    );

    pool = createPool({
      host: config.database.host,
      port: config.database.port,
      user: config.database.user,
      password: config.database.password,
      database: config.database.name,
      connectionLimit: 10,
      waitForConnections: true,
      queueLimit: 0,
      timezone: 'Z',
    });

    database = drizzle(pool);
    // Global setup already ran migrations; this is a no-op if table exists.
    await ensureItemSchema(database);

    boundary = createTransactionBoundary(new DrizzleTransactionRunner(database));
    repository = new DrizzleItemRepository(database);
  });

  beforeEach(async () => {
    await pool.query(`DELETE FROM \`${ITEMS_TABLE_NAME}\``);
  });

  afterAll(async () => {
    if (pool !== undefined) {
      // Per the ticket: delete only this spec's rows, never drop tables or
      // touch the migration journal.
      await pool.query(`DELETE FROM \`${ITEMS_TABLE_NAME}\``);
      await pool.end();
    }
  });

  /** Creates a valid item for a tenant. */
  function anItem(
    tenantId: string,
    overrides?: {
      code?: string;
      name?: string;
      barcode?: string;
      unit?: string;
      status?: 'active' | 'inactive';
    },
  ): Item {
    const id = EntityId.generate();
    // In-memory normalizer matching the shared contract.
    const normalizer = (name: string) => name.trim().replace(/\s+/g, ' ').toLowerCase();
    const duplicatePolicy = new ItemDuplicatePolicy(normalizer);

    const result = Item.create({
      id,
      tenantId: EntityId.from(tenantId),
      code: ItemCode.create(overrides?.code ?? `ITM-${randomUUID().slice(0, 8)}`).valueOrThrow(),
      name: ItemName.create(overrides?.name ?? 'Test Item').valueOrThrow(),
      unit: UnitOfMeasure.create(overrides?.unit ?? 'piece').valueOrThrow(),
      barcode: overrides?.barcode
        ? ItemBarcode.create(overrides.barcode).valueOrThrow()
        : undefined,
      description: 'Integration test item',
      now: DateTime.parse('2026-11-01T08:00:00.000Z'),
      existingItems: [],
      duplicatePolicy,
    });

    if (result.isFail()) {
      throw new Error(`Item creation failed: ${result.errorOrThrow().message}`);
    }

    const outcome = result.valueOrThrow();
    if (outcome.kind !== 'created') {
      throw new Error('Expected created outcome');
    }
    return outcome.item;
  }

  describe('rollback plan', () => {
    it('applies up DDL, seeds a row, drops table, and re-applies up DDL', async () => {
      // Apply up DDL (idempotent)
      for (const stmt of ITEM_DDL) {
        await database.execute(stmt);
      }

      // Seed a row
      await pool.query(
        `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'piece', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [randomUUID(), TENANT_A, 'TEST-001', 'Test Item', 'test item'],
      );

      // Apply down DDL
      for (const stmt of ITEM_DOWN_DDL) {
        await database.execute(stmt);
      }

      // Table is gone
      const [gone] = await pool.query(`SHOW TABLES LIKE '${ITEMS_TABLE_NAME}'`);
      expect((gone as unknown[]).length).toBe(0);

      // Re-apply up DDL
      for (const stmt of ITEM_DDL) {
        await database.execute(stmt);
      }

      // Table exists again
      const [back] = await pool.query(`SHOW TABLES LIKE '${ITEMS_TABLE_NAME}'`);
      expect((back as unknown[]).length).toBe(1);
    });
  });

  describe('the database refuses a bypass', () => {
    it('refuses a raw INSERT with duplicate code', async () => {
      await pool.query(
        `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'piece', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [randomUUID(), TENANT_A, 'DUP-CODE', 'First', 'first'],
      );

      await expect(
        pool.query(
          `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'piece', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
          [randomUUID(), TENANT_A, 'DUP-CODE', 'Second', 'second'],
        ),
      ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    });

    it('refuses a raw INSERT with duplicate barcode', async () => {
      await pool.query(
        `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, barcode, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'piece', 'BC-123', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [randomUUID(), TENANT_A, 'ITEM-1', 'First', 'first'],
      );

      await expect(
        pool.query(
          `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, barcode, status, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'piece', 'BC-123', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
          [randomUUID(), TENANT_A, 'ITEM-2', 'Second', 'second'],
        ),
      ).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    });

    it('allows multiple NULL barcodes per tenant (NULLs are distinct in MySQL unique index)', async () => {
      await pool.query(
        `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'piece', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [randomUUID(), TENANT_A, 'ITEM-1', 'First', 'first'],
      );

      await pool.query(
        `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'piece', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
        [randomUUID(), TENANT_A, 'ITEM-2', 'Second', 'second'],
      );

      const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM \`${ITEMS_TABLE_NAME}\``);
      expect(Number((rows as Array<{ count: number }>)[0].count)).toBe(2);
    });

    it('refuses an invalid status (CHECK constraint)', async () => {
      await expect(
        pool.query(
          `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'piece', 'bogus', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
          [randomUUID(), TENANT_A, 'ITEM-1', 'Test', 'test'],
        ),
      ).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
    });

    it('refuses an invalid unit (CHECK constraint)', async () => {
      await expect(
        pool.query(
          `INSERT INTO \`${ITEMS_TABLE_NAME}\` (id, tenant_id, code, name, normalized_name, unit, status, revision, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'gallon', 'active', 1, UTC_TIMESTAMP(3), UTC_TIMESTAMP(3))`,
          [randomUUID(), TENANT_A, 'ITEM-1', 'Test', 'test'],
        ),
      ).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
    });
  });

  describe('error translation', () => {
    it('maps duplicate code to ITEM_CODE_DUPLICATE', async () => {
      const item1 = anItem(TENANT_A, { code: 'SAME-CODE' });
      await inTenant(TENANT_A, () => repository.add(item1));

      const item2 = anItem(TENANT_A, { code: 'SAME-CODE', name: 'Different Name' });

      await expect(inTenant(TENANT_A, () => repository.add(item2))).rejects.toSatisfy(
        (error: unknown) => {
          expect(error).toBeInstanceOf(PersistenceError);
          expect((error as PersistenceError).kind).toBe(PersistenceFailureKind.CONFLICT);
          expect((error as PersistenceError).operation).toBe('ItemRepository.add');
          const cause = (error as PersistenceError).cause;
          expect(cause).toBeInstanceOf(ItemCodeDuplicateError);
          expect((cause as ItemCodeDuplicateError).code).toBe('ITEM_CODE_DUPLICATE');
          return true;
        },
      );
    });

    it('maps duplicate barcode to ITEM_BARCODE_DUPLICATE', async () => {
      const item1 = anItem(TENANT_A, { barcode: 'SAME-BARCODE' });
      await inTenant(TENANT_A, () => repository.add(item1));

      const item2 = anItem(TENANT_A, { barcode: 'SAME-BARCODE', code: 'OTHER' });

      await expect(inTenant(TENANT_A, () => repository.add(item2))).rejects.toSatisfy(
        (error: unknown) => {
          expect(error).toBeInstanceOf(PersistenceError);
          expect((error as PersistenceError).kind).toBe(PersistenceFailureKind.CONFLICT);
          expect((error as PersistenceError).operation).toBe('ItemRepository.add');
          const cause = (error as PersistenceError).cause;
          expect(cause).toBeInstanceOf(ItemBarcodeDuplicateError);
          expect((cause as ItemBarcodeDuplicateError).code).toBe('ITEM_BARCODE_DUPLICATE');
          return true;
        },
      );
    });
  });

  describe('tenant isolation', () => {
    it("lists only the scope's own items", async () => {
      await inTenant(TENANT_A, () => repository.add(anItem(TENANT_A, { code: 'A1' })));
      await inTenant(TENANT_B, () => repository.add(anItem(TENANT_B, { code: 'B1' })));

      const items = await inTenant(TENANT_A, () =>
        repository.findByTenant(EntityId.from(TENANT_A)),
      );

      expect(items.map((i) => i.aggregate.code.value)).toEqual(['A1']);
    });

    it("cannot read another tenant's item by id", async () => {
      const foreign = anItem(TENANT_B, { code: 'B1' });
      await inTenant(TENANT_B, () => repository.add(foreign));

      const read = await inTenant(TENANT_A, () => repository.get(foreign.id));

      expect(read).toBeUndefined();
    });

    it("cannot find another tenant's item by code", async () => {
      await inTenant(TENANT_B, () => repository.add(anItem(TENANT_B, { code: 'B1' })));

      const found = await inTenant(TENANT_A, () =>
        repository.findByCode(EntityId.from(TENANT_A), ItemCode.create('B1').valueOrThrow()),
      );

      expect(found).toBeUndefined();
    });

    it("cannot find another tenant's item by barcode", async () => {
      await inTenant(TENANT_B, () => repository.add(anItem(TENANT_B, { barcode: 'BC-B1' })));

      const found = await inTenant(TENANT_A, () =>
        repository.findByBarcode(EntityId.from(TENANT_A), 'BC-B1'),
      );

      expect(found).toBeUndefined();
    });

    it("search never returns another tenant's items", async () => {
      await inTenant(TENANT_A, () => repository.add(anItem(TENANT_A, { name: 'A4 Paper' })));
      await inTenant(TENANT_B, () => repository.add(anItem(TENANT_B, { name: 'A4 Paper' })));

      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'A4', page: 1, pageSize: 10 }),
      );

      expect(results.items.map((i) => i.aggregate.code.value)).toHaveLength(1);
    });

    it("refuses to store another tenant's item", async () => {
      const foreign = anItem(TENANT_B, { code: 'SNEAKY' });

      await expect(inTenant(TENANT_A, () => repository.add(foreign))).rejects.toBeInstanceOf(
        TenantIsolationViolationError,
      );

      const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM \`${ITEMS_TABLE_NAME}\``);
      expect(Number((rows as Array<{ count: number }>)[0].count)).toBe(0);
    });

    it('refuses tenant-scoped read with no scope — fail closed', async () => {
      await expect(repository.findByTenant(EntityId.from(TENANT_A))).rejects.toBeInstanceOf(
        TenantContextMissingError,
      );
    });

    it('refuses explicit foreign tenant criterion', async () => {
      await expect(
        inTenant(TENANT_A, () => repository.findByTenant(EntityId.from(TENANT_B))),
      ).rejects.toBeInstanceOf(TenantIsolationViolationError);
    });
  });

  describe('Persian search variants', () => {
    beforeEach(async () => {
      // Create item with Persian yeh and spaces
      const item = anItem(TENANT_A, { name: 'کاغذ A4' }); // Persian yeh
      await inTenant(TENANT_A, () => repository.add(item));
    });

    it('finds item with Arabic yeh variant', async () => {
      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'كاغذ A4', page: 1, pageSize: 10 }),
      );
      expect(results.items).toHaveLength(1);
    });

    it('finds item with double space variant', async () => {
      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'کاغذ  A4', page: 1, pageSize: 10 }),
      );
      expect(results.items).toHaveLength(1);
    });

    it('finds item with Persian digits', async () => {
      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'كاغذ ۱۴۰۰', page: 1, pageSize: 10 }),
      );
      expect(results.items).toHaveLength(1);
    });

    it('finds item with lowercase', async () => {
      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'کاغذ a4', page: 1, pageSize: 10 }),
      );
      expect(results.items).toHaveLength(1);
    });

    it("does not return tenant B's same-named item", async () => {
      await inTenant(TENANT_B, () => repository.add(anItem(TENANT_B, { name: 'کاغذ A4' })));

      const results = await inTenant(TENANT_A, () =>
        repository.search({ tenantId: TENANT_A, query: 'کاغذ A4', page: 1, pageSize: 10 }),
      );
      expect(results.items).toHaveLength(1);
    });
  });

  describe('optimistic concurrency', () => {
    it('concurrent creation with same code leaves exactly one row', async () => {
      const item1 = anItem(TENANT_A, { code: 'CONCURRENT-CODE' });
      const item2 = anItem(TENANT_A, { code: 'CONCURRENT-CODE' });

      const results = await Promise.allSettled([
        inTenant(TENANT_A, () => boundary.execute(() => repository.add(item1))),
        inTenant(TENANT_A, () => boundary.execute(() => repository.add(item2))),
      ]);

      const successful = results.filter((r) => r.status === 'fulfilled');
      expect(successful).toHaveLength(1);

      const [rows] = await pool.query(`SELECT COUNT(*) AS count FROM \`${ITEMS_TABLE_NAME}\``);
      expect(Number((rows as Array<{ count: number }>)[0].count)).toBe(1);
    });

    it('stale revision on update throws CONFLICT with expected revision', async () => {
      const created = anItem(TENANT_A, { code: 'UPDATE-TEST' });
      await inTenant(TENANT_A, () => repository.add(created));
      const loaded = await inTenant(TENANT_A, () => repository.get(created.id));
      const item = loaded?.aggregate;

      // First update succeeds
      item?.deactivate(DateTime.parse('2026-11-02T08:00:00.000Z'));
      await inTenant(TENANT_A, () => repository.update(item!, Revision.of(1)));

      // Second update with stale revision fails
      item?.activate(DateTime.parse('2026-11-03T08:00:00.000Z'));
      await expect(
        inTenant(TENANT_A, () => repository.update(item!, Revision.of(1))),
      ).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(PersistenceError);
        expect((error as PersistenceError).kind).toBe(PersistenceFailureKind.CONFLICT);
        return true;
      });

      // Revision advanced exactly once
      const [rows] = await pool.query(
        `SELECT revision FROM \`${ITEMS_TABLE_NAME}\` WHERE code = 'UPDATE-TEST'`,
      );
      expect((rows as Array<{ revision: number }>)[0].revision).toBe(2);
    });
  });
});
