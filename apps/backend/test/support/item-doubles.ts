import { Item, type ItemSnapshot } from '../../src/modules/inventory/domain/aggregates/item.js';
import {
  ItemCodeDuplicateError,
  ItemBarcodeDuplicateError,
} from '../../src/modules/inventory/domain/errors/item.errors.js';
import type { EntityId } from '../../src/shared/id/entity-id.js';
import type {
  ItemRepository,
  ListItemsCriteria,
  PaginatedItemsResult,
  SearchItemsCriteria,
} from '../../src/modules/inventory/application/ports/item-repository.port.js';
import { ItemCode } from '../../src/modules/inventory/domain/value-objects/item-code.js';
import { staleRevisionConflict } from '../../src/shared/persistence/optimistic-concurrency.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../src/shared/persistence/persistence-error.js';
import type { Loaded, WriteReceipt } from '../../src/shared/persistence/repository-ports.js';
import { Revision } from '../../src/shared/persistence/revision.js';
import { matchesPersianSearch } from '../../src/shared/text/persian-search.js';

/** In-memory implementation of {@link ItemRepository} for unit tests. */
export class InMemoryItemRepository implements ItemRepository {
  private readonly records = new Map<string, { snapshot: ItemSnapshot; revision: Revision }>();

  /** Seeds an item with an optional revision (for test setup). */
  public seed(item: Item, revision: Revision = Revision.initial()): void {
    this.records.set(item.id.value, { snapshot: item.snapshot(), revision });
  }

  public async get(id: EntityId): Promise<Loaded<Item> | undefined> {
    const record = this.records.get(id.value);
    if (record === undefined) {
      return undefined;
    }
    return {
      aggregate: Item.rehydrate(record.snapshot),
      revision: record.revision,
    };
  }

  public async findByTenant(tenantId: EntityId): Promise<readonly Loaded<Item>[]> {
    const tenantIdValue = tenantId.value;
    const result: Loaded<Item>[] = [];
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId === tenantIdValue) {
        result.push({
          aggregate: Item.rehydrate(record.snapshot),
          revision: record.revision,
        });
      }
    }
    result.sort((a, b) => a.aggregate.code.value.localeCompare(b.aggregate.code.value));
    return result;
  }

  public async findByCode(tenantId: EntityId, code: ItemCode): Promise<Loaded<Item> | undefined> {
    const tenantIdValue = tenantId.value;
    const codeLower = code.value.toLowerCase();
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== tenantIdValue) continue;
      if (record.snapshot.code.toLowerCase() === codeLower) {
        return {
          aggregate: Item.rehydrate(record.snapshot),
          revision: record.revision,
        };
      }
    }
    return undefined;
  }

  public async findByBarcode(
    tenantId: EntityId,
    barcode: string,
  ): Promise<Loaded<Item> | undefined> {
    const tenantIdValue = tenantId.value;
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== tenantIdValue) continue;
      if (record.snapshot.barcode === barcode) {
        return {
          aggregate: Item.rehydrate(record.snapshot),
          revision: record.revision,
        };
      }
    }
    return undefined;
  }

  public async findPossibleDuplicates(
    tenantId: EntityId,
    normalizedName: string,
  ): Promise<readonly Loaded<Item>[]> {
    const tenantIdValue = tenantId.value;
    const result: Loaded<Item>[] = [];
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== tenantIdValue) continue;
      if (record.snapshot.normalizedName === normalizedName) {
        result.push({
          aggregate: Item.rehydrate(record.snapshot),
          revision: record.revision,
        });
      }
    }
    result.sort((a, b) => a.aggregate.code.value.localeCompare(b.aggregate.code.value));
    return result;
  }

  public async list(criteria: ListItemsCriteria): Promise<PaginatedItemsResult> {
    const filtered: Loaded<Item>[] = [];
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== criteria.tenantId) continue;
      if (criteria.status !== undefined && record.snapshot.status !== criteria.status) continue;
      filtered.push({
        aggregate: Item.rehydrate(record.snapshot),
        revision: record.revision,
      });
    }

    filtered.sort((a, b) => a.aggregate.code.value.localeCompare(b.aggregate.code.value));
    const start = (criteria.page - 1) * criteria.pageSize;
    return {
      items: filtered.slice(start, start + criteria.pageSize),
      total: filtered.length,
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
  }

  public async search(criteria: SearchItemsCriteria): Promise<PaginatedItemsResult> {
    const filtered: Loaded<Item>[] = [];
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== criteria.tenantId) continue;
      if (criteria.status !== undefined && record.snapshot.status !== criteria.status) continue;

      const matches =
        matchesPersianSearch(record.snapshot.normalizedName, criteria.query) ||
        matchesPersianSearch(record.snapshot.name, criteria.query) ||
        matchesPersianSearch(record.snapshot.code, criteria.query);

      if (matches) {
        filtered.push({
          aggregate: Item.rehydrate(record.snapshot),
          revision: record.revision,
        });
      }
    }

    filtered.sort((a, b) => a.aggregate.code.value.localeCompare(b.aggregate.code.value));
    const start = (criteria.page - 1) * criteria.pageSize;
    return {
      items: filtered.slice(start, start + criteria.pageSize),
      total: filtered.length,
      page: criteria.page,
      pageSize: criteria.pageSize,
    };
  }

  public async add(item: Item): Promise<WriteReceipt> {
    if (this.records.has(item.id.value)) {
      throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.add', {
        cause: new Error('Item id already exists'),
      });
    }

    const codeLower = item.code.value.toLowerCase();
    for (const record of this.records.values()) {
      if (record.snapshot.tenantId !== item.tenantId.value) continue;
      if (record.snapshot.code.toLowerCase() === codeLower) {
        throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.add.code', {
          cause: new ItemCodeDuplicateError(),
        });
      }
      if (item.barcode !== undefined && record.snapshot.barcode === item.barcode.value) {
        throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.add.barcode', {
          cause: new ItemBarcodeDuplicateError(),
        });
      }
    }

    const revision = Revision.initial();
    this.records.set(item.id.value, { snapshot: item.snapshot(), revision });
    return { revision };
  }

  public async update(item: Item, expectedRevision: Revision): Promise<WriteReceipt> {
    const existing = this.records.get(item.id.value);
    if (existing === undefined || existing.snapshot.tenantId !== item.tenantId.value) {
      throw staleRevisionConflict('ItemRepository.update', expectedRevision);
    }
    if (!existing.revision.equals(expectedRevision)) {
      throw staleRevisionConflict('ItemRepository.update', expectedRevision, existing.revision);
    }

    const codeLower = item.code.value.toLowerCase();
    for (const record of this.records.values()) {
      if (record.snapshot.id === item.id.value) continue;
      if (record.snapshot.tenantId !== item.tenantId.value) continue;
      if (record.snapshot.code.toLowerCase() === codeLower) {
        throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.update.code', {
          cause: new ItemCodeDuplicateError(),
        });
      }
      if (item.barcode !== undefined && record.snapshot.barcode === item.barcode.value) {
        throw new PersistenceError(
          PersistenceFailureKind.CONFLICT,
          'ItemRepository.update.barcode',
          {
            cause: new ItemBarcodeDuplicateError(),
          },
        );
      }
    }

    const nextRevision = expectedRevision.next();
    this.records.set(item.id.value, { snapshot: item.snapshot(), revision: nextRevision });
    return { revision: nextRevision };
  }
}
