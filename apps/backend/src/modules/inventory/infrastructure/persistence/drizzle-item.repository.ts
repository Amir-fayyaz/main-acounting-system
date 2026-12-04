import { and, eq, like, or, SQL, sql } from 'drizzle-orm';

import type { Database } from '../../../../infrastructure/database/database.module.js';
import { scopedDatabase } from '../../../../infrastructure/database/scoped-database.js';
import {
  assertTenantCriterion,
  assertTenantOwnership,
  tenantEq,
} from '../../../../infrastructure/database/tenant-scoped.js';
import { staleRevisionConflict } from '../../../../shared/persistence/optimistic-concurrency.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../../../shared/persistence/persistence-error.js';
import type { Loaded, WriteReceipt } from '../../../../shared/persistence/repository-ports.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import type { EntityId } from '../../../../shared/id/entity-id.js';
import { Item } from '../../domain/aggregates/item.js';
import {
  ItemBarcodeDuplicateError,
  ItemCodeDuplicateError,
  ItemUnitInvalidError,
} from '../../domain/errors/item.errors.js';
import { ItemCode } from '../../domain/value-objects/item-code.js';
import type { ItemRepository } from '../../application/ports/item-repository.port.js';
import type {
  ListItemsCriteria,
  PaginatedItemsResult,
  SearchItemsCriteria,
} from '../../application/ports/item-repository.port.js';
import { items } from './item.schema.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import { toItem, toItemInsertValues, toItemUpdateValues } from './item.mapper.js';

/**
 * Drizzle/MySQL implementation of the item persistence port (INV-001.2;
 * SHR-004, SHR-008; IAM-007).
 *
 * Properties that make this adapter correct:
 * - Every statement goes through `scopedDatabase`; the adapter never opens a
 *   transaction of its own.
 * - The tenant boundary is enforced here: reads filter by the ambient scope,
 *   writes re-check ownership immediately before the statement.
 * - Driver vocabulary stops here: MySQL errors are translated into
 *   `PersistenceError(CONFLICT)` whose *cause* is the module's own domain
 *   error (`ItemCodeDuplicateError`, `ItemBarcodeDuplicateError`), so no SQL
 *   state or message text leaks past this file.
 */
export class DrizzleItemRepository implements ItemRepository {
  public constructor(private readonly database: Database) {}

  public async get(id: EntityId): Promise<Loaded<Item> | undefined> {
    const rows = await scopedDatabase(this.database)
      .select()
      .from(items)
      .where(and(eq(items.id, id.value), tenantEq(items.tenantId)))
      .limit(1);

    const row = rows[0];
    return row === undefined
      ? undefined
      : { aggregate: toItem(row), revision: Revision.of(row.revision) };
  }

  public async findByTenant(tenantId: EntityId): Promise<readonly Loaded<Item>[]> {
    assertTenantCriterion(tenantId.value, 'ItemRepository.findByTenant');

    const rows = await scopedDatabase(this.database)
      .select()
      .from(items)
      .where(eq(items.tenantId, tenantId.value))
      .orderBy(items.code);

    return rows.map((row) => ({
      aggregate: toItem(row),
      revision: Revision.of(row.revision),
    }));
  }

  public async findByCode(tenantId: EntityId, code: ItemCode): Promise<Loaded<Item> | undefined> {
    assertTenantCriterion(tenantId.value, 'ItemRepository.findByCode');

    const rows = await scopedDatabase(this.database)
      .select()
      .from(items)
      .where(and(eq(items.tenantId, tenantId.value), eq(items.code, code.value)))
      .limit(1);

    const row = rows[0];
    return row === undefined
      ? undefined
      : { aggregate: toItem(row), revision: Revision.of(row.revision) };
  }

  public async findByBarcode(
    tenantId: EntityId,
    barcode: string,
  ): Promise<Loaded<Item> | undefined> {
    assertTenantCriterion(tenantId.value, 'ItemRepository.findByBarcode');

    const rows = await scopedDatabase(this.database)
      .select()
      .from(items)
      .where(and(eq(items.tenantId, tenantId.value), eq(items.barcode, barcode)))
      .limit(1);

    const row = rows[0];
    return row === undefined
      ? undefined
      : { aggregate: toItem(row), revision: Revision.of(row.revision) };
  }

  public async findPossibleDuplicates(
    tenantId: EntityId,
    normalizedName: string,
  ): Promise<readonly Loaded<Item>[]> {
    assertTenantCriterion(tenantId.value, 'ItemRepository.findPossibleDuplicates');

    const rows = await scopedDatabase(this.database)
      .select()
      .from(items)
      .where(and(eq(items.tenantId, tenantId.value), eq(items.normalizedName, normalizedName)))
      .orderBy(items.code);

    return rows.map((row) => ({
      aggregate: toItem(row),
      revision: Revision.of(row.revision),
    }));
  }

  public async list(criteria: ListItemsCriteria): Promise<PaginatedItemsResult> {
    assertTenantCriterion(criteria.tenantId, 'ItemRepository.list');

    const whereConditions: SQL[] = [eq(items.tenantId, criteria.tenantId)];
    if (criteria.status !== undefined) {
      whereConditions.push(eq(items.status, criteria.status));
    }

    const where = and(...whereConditions);

    const [rows, countResult] = await Promise.all([
      scopedDatabase(this.database)
        .select()
        .from(items)
        .where(where)
        .orderBy(items.code)
        .limit(criteria.pageSize)
        .offset((criteria.page - 1) * criteria.pageSize),
      scopedDatabase(this.database)
        .select({ count: sql<number>`count(*)` })
        .from(items)
        .where(where),
    ]);

    const total = Number(countResult[0]?.count ?? 0);

    return {
      items: rows.map((row) => ({
        aggregate: toItem(row),
        revision: Revision.of(row.revision),
      })),
      total,
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
  }

  public async search(criteria: SearchItemsCriteria): Promise<PaginatedItemsResult> {
    assertTenantCriterion(criteria.tenantId, 'ItemRepository.search');

    const normalizedQuery = normalizePersianSearch(criteria.query);

    const whereConditions: SQL[] = [eq(items.tenantId, criteria.tenantId)];
    if (criteria.status !== undefined) {
      whereConditions.push(eq(items.status, criteria.status));
    }

    // Ranking: exact normalized match → prefix → contains.
    // Prefix (LIKE 'q%') can use the B-tree index on (tenant_id, normalized_name).
    // Contains (LIKE '%q%') cannot use the index and will be a tenant-filtered scan.
    const searchPredicate = or(
      eq(items.normalizedName, normalizedQuery),
      like(items.normalizedName, `${normalizedQuery}%`),
      like(items.normalizedName, `%${normalizedQuery}%`),
    );

    if (searchPredicate !== undefined) {
      whereConditions.push(searchPredicate);
    }

    const where = and(...whereConditions);

    const [rows, countResult] = await Promise.all([
      scopedDatabase(this.database)
        .select()
        .from(items)
        .where(where)
        .orderBy(items.code)
        .limit(criteria.pageSize)
        .offset((criteria.page - 1) * criteria.pageSize),
      scopedDatabase(this.database)
        .select({ count: sql<number>`count(*)` })
        .from(items)
        .where(where),
    ]);

    const total = Number(countResult[0]?.count ?? 0);

    return {
      items: rows.map((row) => ({
        aggregate: toItem(row),
        revision: Revision.of(row.revision),
      })),
      total,
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
  }

  public async add(item: Item): Promise<WriteReceipt> {
    assertTenantOwnership(item.tenantId.value, 'ItemRepository.add');

    try {
      await scopedDatabase(this.database)
        .insert(items)
        .values(toItemInsertValues(item, Revision.initial()));
    } catch (error) {
      throw translateWriteFailure(error, 'ItemRepository.add') ?? error;
    }

    return { revision: Revision.initial() };
  }

  public async update(item: Item, expectedRevision: Revision): Promise<WriteReceipt> {
    assertTenantOwnership(item.tenantId.value, 'ItemRepository.update');

    let header;
    try {
      [header] = await scopedDatabase(this.database)
        .update(items)
        .set(toItemUpdateValues(item, expectedRevision.next()))
        .where(
          and(
            eq(items.id, item.id.value),
            eq(items.revision, expectedRevision.value),
            tenantEq(items.tenantId),
          ),
        );
    } catch (error) {
      throw translateWriteFailure(error, 'ItemRepository.update') ?? error;
    }

    if (header.affectedRows === 0) {
      throw staleRevisionConflict('ItemRepository.update', expectedRevision);
    }

    return { revision: expectedRevision.next() };
  }
}

/**
 * Translates the refusals the database can issue for an item write,
 * or returns `undefined` for anything this adapter cannot classify —
 * which then propagates untouched rather than being guessed at.
 *
 * - `ER_DUP_ENTRY` on `items_tenant_code_unique` → `CONFLICT`, caused by `ItemCodeDuplicateError`
 * - `ER_DUP_ENTRY` on `items_tenant_barcode_unique` → `CONFLICT`, caused by `ItemBarcodeDuplicateError`
 * - `ER_CHECK_CONSTRAINT_VIOLATED` on `items_unit_check` → `REJECTED`, caused by `ItemUnitInvalidError`
 * - `ER_CHECK_CONSTRAINT_VIOLATED` on `items_status_check` → `REJECTED`, cause kept internal
 */
function translateWriteFailure(error: unknown, operation: string): PersistenceError | undefined {
  if (isDriverError(error, 'ER_DUP_ENTRY')) {
    const message = error.message ?? '';
    if (message.includes('items_tenant_barcode_unique')) {
      return new PersistenceError(PersistenceFailureKind.CONFLICT, operation, {
        cause: new ItemBarcodeDuplicateError(),
      });
    }
    // Default to code unique constraint
    return new PersistenceError(PersistenceFailureKind.CONFLICT, operation, {
      cause: new ItemCodeDuplicateError(),
    });
  }

  if (isDriverError(error, 'ER_CHECK_CONSTRAINT_VIOLATED')) {
    const message = error.message ?? '';
    if (message.includes('items_unit_check')) {
      return new PersistenceError(PersistenceFailureKind.REJECTED, operation, {
        cause: new ItemUnitInvalidError(),
      });
    }
    // Status CHECK violation — no domain error for "invalid status value",
    // keep cause internal so no driver text leaks.
    return new PersistenceError(PersistenceFailureKind.REJECTED, operation, { cause: error });
  }

  return undefined;
}

/** Whether `error` is a mysql2 failure the adapter recognises by code. */
function isDriverError(error: unknown, code: string): error is Error & { readonly code: string } {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { readonly code?: unknown }).code === code
  );
}
