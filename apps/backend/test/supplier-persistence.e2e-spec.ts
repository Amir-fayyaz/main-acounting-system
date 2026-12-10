import { randomUUID } from 'node:crypto';
import { env } from 'node:process';
import { and, eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfigService } from '../src/infrastructure/config/app-config.service.js';
import { loadConfiguration } from '../src/infrastructure/config/configuration.js';
import { loadDotEnvFiles } from '../src/infrastructure/config/dotenv.js';
import type { Database } from '../src/infrastructure/database/database.module.js';
import { DrizzleTransactionRunner } from '../src/infrastructure/database/drizzle-transaction-runner.js';
import { DrizzleSupplierRepository } from '../src/modules/supplier/infrastructure/persistence/drizzle-supplier.repository.js';
import { suppliers } from '../src/modules/supplier/infrastructure/persistence/supplier.schema.js';
import { toSupplierRow } from '../src/modules/supplier/infrastructure/persistence/supplier.mapper.js';
import {
  SupplierCodeDuplicateError,
  SupplierIdentificationDuplicateError,
} from '../src/modules/supplier/domain/errors/supplier.errors.js';
import { isConcurrencyConflict } from '../src/shared/persistence/optimistic-concurrency.js';
import { Revision } from '../src/shared/persistence/revision.js';
import { TenantScope } from '../src/shared/tenant/tenant-scope.js';
import { createTenantContext } from '../src/shared/tenant/tenant-context.js';
import {
  TenantContextMissingError,
  TenantIsolationViolationError,
} from '../src/shared/tenant/tenant.errors.js';
import { createTransactionBoundary } from '../src/shared/transaction/transaction-boundary.js';
import { aSupplier } from './support/supplier-fixture.js';

const tenantA = randomUUID();
const tenantB = randomUUID();
const inTenant = <T>(tenantId: string, work: () => Promise<T>): Promise<T> =>
  TenantScope.run(createTenantContext(tenantId), work);

describe.skipIf(env.MYSQL_INTEGRATION !== '1')('supplier persistence (real MySQL)', () => {
  let pool: Pool;
  let database: Database;
  let repository: DrizzleSupplierRepository;
  const queries: { sql: string; params: unknown[] }[] = [];

  beforeAll(() => {
    loadDotEnvFiles();
    const config = new AppConfigService(loadConfiguration({ ...env, NODE_ENV: 'test' }));
    pool = createPool({
      host: config.database.host,
      port: config.database.port,
      user: config.database.user,
      password: config.database.password,
      database: config.database.name,
      timezone: 'Z',
      connectionLimit: 4,
    });
    database = drizzle(pool, {
      logger: {
        logQuery(query, params) {
          queries.push({ sql: query, params });
        },
      },
    });
    repository = new DrizzleSupplierRepository(database);
  });
  const cleanup = async () => {
    // Random tenant identities belong exclusively to this suite. Never drop tables or edit the journal.
    await database.delete(suppliers).where(inArray(suppliers.tenantId, [tenantA, tenantB]));
  };
  beforeEach(async () => {
    await cleanup();
    queries.length = 0;
  });
  afterAll(async () => {
    if (pool !== undefined) {
      try {
        await cleanup();
      } finally {
        await pool.end();
      }
    }
  });

  it('enforces raw duplicate keys, nullable identification, tenant ownership and status', async () => {
    const first = aSupplier({ tenantId: tenantA, identificationNumber: '123' });
    const raw = (overrides: Parameters<typeof aSupplier>[0]) =>
      database
        .insert(suppliers)
        .values(toSupplierRow(aSupplier({ tenantId: tenantA, ...overrides }), Revision.initial()));
    await database.insert(suppliers).values(toSupplierRow(first, Revision.initial()));
    await expect(raw({ code: 'sup-001' })).rejects.toMatchObject({
      cause: { code: 'ER_DUP_ENTRY' },
    });
    await expect(raw({ code: 'SUP-002', identificationNumber: '123' })).rejects.toMatchObject({
      cause: { code: 'ER_DUP_ENTRY' },
    });
    await raw({ tenantId: tenantB, identificationNumber: '123' });
    await raw({ code: 'SUP-003' });
    await raw({ code: 'SUP-004' });
    await expect(
      pool.execute('UPDATE suppliers SET status = ? WHERE tenant_id = ? AND id = ?', [
        'deleted',
        tenantA,
        first.id.value,
      ]),
    ).rejects.toMatchObject({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
    await expect(
      pool.execute('UPDATE suppliers SET tenant_id = NULL WHERE tenant_id = ? AND id = ?', [
        tenantA,
        first.id.value,
      ]),
    ).rejects.toMatchObject({ code: 'ER_BAD_NULL_ERROR' });
  });

  it('translates both unique keys on insert and update to the supplier class and code', async () => {
    const first = aSupplier({ tenantId: tenantA, identificationNumber: '123' });
    const second = aSupplier({ tenantId: tenantA, code: 'SUP-002', identificationNumber: '456' });
    await inTenant(tenantA, async () => {
      await repository.add(first);
      await repository.add(second);
      for (const [overrides, ErrorType, code] of [
        [{ code: 'sup-001' }, SupplierCodeDuplicateError, 'SUPPLIER_CODE_DUPLICATE'],
        [
          { code: 'SUP-003', identificationNumber: '123' },
          SupplierIdentificationDuplicateError,
          'SUPPLIER_IDENTIFICATION_DUPLICATE',
        ],
      ] as const) {
        for (const action of [
          () => repository.add(aSupplier({ tenantId: tenantA, ...overrides })),
          () =>
            repository.update(
              aSupplier({ ...second.snapshot(), ...overrides }),
              Revision.initial(),
            ),
        ]) {
          const error = await action().catch((failure: unknown) => failure);
          expect(error).toBeInstanceOf(ErrorType);
          expect(error).toMatchObject({ code });
        }
      }
    });
  });

  it('isolates every read, rejects foreign writes and fails closed without scope', async () => {
    const foreign = aSupplier({ tenantId: tenantB });
    await inTenant(tenantB, () => repository.add(foreign));
    await inTenant(tenantA, async () => {
      expect(await repository.get(tenantA, foreign.id)).toBeUndefined();
      expect(await repository.findByTenant(tenantA)).toEqual([]);
      const criteria = { tenantId: tenantA, page: 1, pageSize: 10 };
      expect((await repository.list(criteria)).total).toBe(0);
      expect((await repository.search({ ...criteria, query: 'كيميا' })).total).toBe(0);
      await expect(repository.get(tenantB, foreign.id)).rejects.toBeInstanceOf(
        TenantIsolationViolationError,
      );
      await expect(repository.add(foreign)).rejects.toBeInstanceOf(TenantIsolationViolationError);
      await expect(repository.update(foreign, Revision.initial())).rejects.toBeInstanceOf(
        TenantIsolationViolationError,
      );
    });
    await expect(repository.get(tenantB, foreign.id)).rejects.toBeInstanceOf(
      TenantContextMissingError,
    );
  });

  it('leaves exactly one row after concurrent creations of the same code', async () => {
    const results = await Promise.allSettled(
      [1, 2].map(() => inTenant(tenantA, () => repository.add(aSupplier({ tenantId: tenantA })))),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const loser = results.find((result) => result.status === 'rejected');
    expect(loser?.status === 'rejected' && loser.reason).toBeInstanceOf(SupplierCodeDuplicateError);
    const rows = await database
      .select()
      .from(suppliers)
      .where(and(eq(suppliers.tenantId, tenantA), eq(suppliers.code, 'SUP-001')));
    expect(rows).toHaveLength(1);
  });

  it('compares and swaps revisions and participates in the ambient transaction', async () => {
    const supplier = aSupplier({ tenantId: tenantA, contactInfo: { phone: '02112345678' } });
    await inTenant(tenantA, async () => {
      await repository.add(supplier);
      const loaded = await repository.get(tenantA, supplier.id);
      expect(loaded?.aggregate.snapshot()).toEqual(supplier.snapshot());
      const results = await Promise.allSettled(
        [1, 2].map(() => repository.update(supplier, Revision.initial())),
      );
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const loser = results.find((result) => result.status === 'rejected');
      expect(loser?.status === 'rejected' && isConcurrencyConflict(loser.reason)).toBe(true);
      expect((await repository.get(tenantA, supplier.id))?.revision.value).toBe(2);
      const boundary = createTransactionBoundary(new DrizzleTransactionRunner(database));
      await expect(
        boundary.execute(async () => {
          await repository.add(aSupplier({ tenantId: tenantA, code: 'ROLLBACK' }));
          throw new Error('abort');
        }),
      ).rejects.toThrow('abort');
      expect(await repository.findByTenant(tenantA)).toHaveLength(1);
    });
  });

  it('searches normalized text and literal wildcards within a tenant and records the index plan', async () => {
    await inTenant(tenantA, async () => {
      await repository.add(aSupplier({ tenantId: tenantA }));
      await repository.add(
        aSupplier({ tenantId: tenantA, code: 'SUP-002', name: 'درصد %_ واقعی' }),
      );
      const criteria = { tenantId: tenantA, page: 1, pageSize: 10 };
      expect((await repository.search({ ...criteria, query: 'كيميا' })).total).toBe(1);
      expect((await repository.search({ ...criteria, query: '%_' })).total).toBe(1);
    });
    // Enough foreign entries to make tenant selectivity visible to the optimizer.
    await database
      .insert(suppliers)
      .values(
        Array.from({ length: 300 }, (_, i) =>
          toSupplierRow(aSupplier({ tenantId: tenantB, code: `OTHER-${i}` }), Revision.initial()),
        ),
      );
    for (const pattern of ['شرکت%', '%کیمیا%']) {
      const [rows] = await pool.execute<RowDataPacket[]>(
        'EXPLAIN SELECT normalized_name FROM suppliers WHERE tenant_id = ? AND normalized_name LIKE ?',
        [tenantA, pattern],
      );
      expect(rows[0]?.key).toBe('suppliers_tenant_normalized_name_index');
      console.info('Supplier search EXPLAIN', {
        pattern,
        type: rows[0]?.type,
        key: rows[0]?.key,
        rows: rows[0]?.rows,
        extra: rows[0]?.Extra,
      });
    }
    queries.length = 0;
    await inTenant(tenantA, () =>
      repository.search({ tenantId: tenantA, page: 1, pageSize: 10, query: 'كيميا' }),
    );
    for (const query of queries) {
      const params = query.params.map((value) => {
        if (typeof value === 'string' || typeof value === 'number') return value;
        throw new Error('Unexpected supplier search parameter type');
      });
      const [plan] = await pool.execute<RowDataPacket[]>(`EXPLAIN ${query.sql}`, params);
      expect(plan[0]?.key).toBeTruthy();
      expect(['ref', 'range']).toContain(plan[0]?.type);
      console.info('Supplier adapter EXPLAIN', {
        type: plan[0]?.type,
        key: plan[0]?.key,
        rows: plan[0]?.rows,
      });
    }
  });
});
