import { type SQL } from 'drizzle-orm';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { describe, expect, it } from 'vitest';
import type { Database } from '../../../../infrastructure/database/database.module.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { createTenantContext } from '../../../../shared/tenant/tenant-context.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import {
  TenantContextMissingError,
  TenantIsolationViolationError,
} from '../../../../shared/tenant/tenant.errors.js';
import { aSupplier } from '../../../../../test/support/supplier-fixture.js';
import { DrizzleSupplierRepository } from './drizzle-supplier.repository.js';

describe('supplier central tenant filter contract', () => {
  function harness() {
    const predicates: SQL[] = [];
    const query = {
      where(predicate: SQL) {
        predicates.push(predicate);
        return query;
      },
      orderBy: () => query,
      limit: () => query,
      offset: () => query,
      then: (resolve: (rows: unknown[]) => unknown) =>
        Promise.resolve([{ affectedRows: 1 }]).then(resolve),
    };
    const database = {
      select: () => ({ from: () => query }),
      update: () => ({ set: () => query }),
    } as unknown as Database;
    return { predicates, repository: new DrizzleSupplierRepository(database) };
  }

  it('includes the ambient tenant in every read/count and compare-and-swap predicate', async () => {
    // Empty select results avoid exercising row mapping in this SQL contract test.
    const predicates: SQL[] = [];
    const query = {
      where(predicate: SQL) {
        predicates.push(predicate);
        return query;
      },
      orderBy: () => query,
      limit: () => query,
      offset: () => query,
      then: (resolve: (rows: unknown[]) => unknown) => Promise.resolve([]).then(resolve),
    };
    const database = {
      select: () => ({ from: () => query }),
      update: () => ({
        set: () => ({
          where: async (predicate: SQL) => {
            predicates.push(predicate);
            return [{ affectedRows: 1 }];
          },
        }),
      }),
    } as unknown as Database;
    const repository = new DrizzleSupplierRepository(database);
    const supplier = aSupplier();
    await TenantScope.run(createTenantContext(supplier.tenantId), async () => {
      await repository.get(supplier.tenantId, supplier.id);
      await repository.findByTenant(supplier.tenantId);
      const criteria = { tenantId: supplier.tenantId, page: 1, pageSize: 10 };
      await repository.list(criteria);
      await repository.search({ ...criteria, query: 'كيميا' });
      await repository.update(supplier, Revision.initial());
    });
    expect(predicates).toHaveLength(7);
    for (const predicate of predicates) {
      const compiled = new MySqlDialect().sqlToQuery(predicate);
      expect(compiled.sql).toContain('`suppliers`.`tenant_id` = ?');
      expect(compiled.params).toContain(supplier.tenantId);
    }
  });

  it('rejects every operation without scope and explicit foreign criteria before issuing SQL', async () => {
    const { repository, predicates } = harness();
    const supplier = aSupplier();
    const criteria = { tenantId: supplier.tenantId, page: 1, pageSize: 10 };
    const actions = [
      () => repository.get(supplier.tenantId, supplier.id),
      () => repository.findByTenant(supplier.tenantId),
      () => repository.list(criteria),
      () => repository.search({ ...criteria, query: 'test' }),
      () => repository.add(supplier),
      () => repository.update(supplier, Revision.initial()),
    ];
    for (const action of actions) {
      await expect(async () => action()).rejects.toBeInstanceOf(TenantContextMissingError);
      await TenantScope.run(createTenantContext('foreign-tenant'), async () => {
        await expect(async () => action()).rejects.toBeInstanceOf(TenantIsolationViolationError);
      });
    }
    expect(predicates).toEqual([]);
  });
});
