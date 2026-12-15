import { and, asc, count, eq, or, sql, type SQL } from 'drizzle-orm';

import type { Database } from '../../../../infrastructure/database/database.module.js';
import { scopedDatabase } from '../../../../infrastructure/database/scoped-database.js';
import {
  assertTenantOwnership,
  tenantEq,
} from '../../../../infrastructure/database/tenant-scoped.js';
import { staleRevisionConflict } from '../../../../shared/persistence/optimistic-concurrency.js';
import type { Loaded, WriteReceipt } from '../../../../shared/persistence/repository-ports.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import type {
  ListSuppliersCriteria,
  PaginatedSuppliersResult,
  SearchSuppliersCriteria,
  SupplierRepository,
} from '../../application/ports/supplier-repository.port.js';
import type { Supplier } from '../../domain/aggregates/supplier.js';
import type { SupplierId } from '../../domain/value-objects/supplier-id.js';
import { toLoadedSupplier, toSupplierRow } from './supplier.mapper.js';
import { suppliers } from './supplier.schema.js';
import { supplierWriteFailure } from './supplier-write-failure.js';

export class DrizzleSupplierRepository implements SupplierRepository {
  public constructor(private readonly database: Database) {}

  public async get(tenantId: string, id: SupplierId): Promise<Loaded<Supplier> | undefined> {
    assertTenantOwnership(tenantId, 'SupplierRepository.get');
    const rows = await scopedDatabase(this.database)
      .select()
      .from(suppliers)
      .where(and(tenantEq(suppliers.tenantId), eq(suppliers.id, id.value)))
      .limit(1);
    return rows[0] === undefined ? undefined : toLoadedSupplier(rows[0]);
  }

  public async findByTenant(tenantId: string): Promise<readonly Loaded<Supplier>[]> {
    assertTenantOwnership(tenantId, 'SupplierRepository.findByTenant');
    const rows = await scopedDatabase(this.database)
      .select()
      .from(suppliers)
      .where(tenantEq(suppliers.tenantId))
      .orderBy(asc(suppliers.code), asc(suppliers.id));
    return rows.map(toLoadedSupplier);
  }

  public async add(supplier: Supplier): Promise<WriteReceipt> {
    assertTenantOwnership(supplier.tenantId, 'SupplierRepository.add');
    try {
      await scopedDatabase(this.database)
        .insert(suppliers)
        .values(toSupplierRow(supplier, Revision.initial()));
    } catch (error) {
      throw supplierWriteFailure(error, supplier, 'SupplierRepository.add');
    }
    return { revision: Revision.initial() };
  }

  public async update(supplier: Supplier, expectedRevision: Revision): Promise<WriteReceipt> {
    assertTenantOwnership(supplier.tenantId, 'SupplierRepository.update');
    const revision = expectedRevision.next();
    const {
      id: _id,
      tenantId: _tenantId,
      createdAt: _createdAt,
      ...values
    } = toSupplierRow(supplier, revision);
    let header;
    try {
      [header] = await scopedDatabase(this.database)
        .update(suppliers)
        .set(values)
        .where(
          and(
            tenantEq(suppliers.tenantId),
            eq(suppliers.id, supplier.id.value),
            eq(suppliers.revision, expectedRevision.value),
          ),
        );
    } catch (error) {
      throw supplierWriteFailure(error, supplier, 'SupplierRepository.update');
    }
    if (header.affectedRows === 0)
      throw staleRevisionConflict('SupplierRepository.update', expectedRevision);
    return { revision };
  }

  public list(criteria: ListSuppliersCriteria): Promise<PaginatedSuppliersResult> {
    return this.page(criteria);
  }

  public search(criteria: SearchSuppliersCriteria): Promise<PaginatedSuppliersResult> {
    const query = normalizePersianSearch(criteria.query);
    // INSTR treats %, _ and backslashes literally. The tenant-leading index bounds
    // contains scans; a leading wildcard cannot use a B-tree text range.
    return this.page(
      criteria,
      query === ''
        ? undefined
        : or(
            sql`INSTR(${suppliers.normalizedName}, ${query}) > 0`,
            sql`INSTR(LOWER(${suppliers.code}), ${query}) > 0`,
            sql`INSTR(${suppliers.identificationNumber}, ${query}) > 0`,
          ),
    );
  }

  private async page(
    criteria: ListSuppliersCriteria,
    search?: SQL,
  ): Promise<PaginatedSuppliersResult> {
    assertTenantOwnership(criteria.tenantId, 'SupplierRepository.list');
    const predicate = and(
      tenantEq(suppliers.tenantId),
      criteria.status === undefined ? undefined : eq(suppliers.status, criteria.status),
      search,
    );
    const db = scopedDatabase(this.database);
    const totals = await db.select({ total: count() }).from(suppliers).where(predicate);
    const rows = await db
      .select()
      .from(suppliers)
      .where(predicate)
      .orderBy(asc(suppliers.code), asc(suppliers.id))
      .limit(criteria.pageSize)
      .offset((criteria.page - 1) * criteria.pageSize);
    return {
      items: rows.map(toLoadedSupplier),
      total: totals[0]?.total ?? 0,
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
  }
}
