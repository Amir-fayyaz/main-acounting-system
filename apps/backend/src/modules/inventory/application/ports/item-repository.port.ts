import type {
  AddsAggregate,
  Loaded,
  LoadsById,
  UpdatesAggregate,
} from '../../../../shared/persistence/repository-ports.js';
import type { EntityId } from '../../../../shared/id/entity-id.js';
import type { Item, ItemStatus } from '../../domain/aggregates/item.js';
import type { ItemCode } from '../../domain/value-objects/item-code.js';

export interface ListItemsCriteria {
  readonly tenantId: string;
  readonly status?: ItemStatus;
  readonly page: number;
  readonly pageSize: number;
}

export interface SearchItemsCriteria {
  readonly tenantId: string;
  readonly query: string;
  readonly status?: ItemStatus;
  readonly page: number;
  readonly pageSize: number;
}

export interface PaginatedItemsResult {
  readonly items: readonly Loaded<Item>[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * Persistence contract for the Item aggregate, owned by the Inventory module.
 *
 * The port is the *whole* view this module's Domain and use cases have of
 * item storage: load one item by identity, read one tenant's items, insert one,
 * update one against the revision it was read at, find by code/barcode,
 * find possible duplicates by normalized name, and tenant-scoped list/search.
 *
 * It is composed from the shared capabilities rather than written by hand,
 * so it cannot grow a generic query, a delete or an upsert by accident.
 */
export interface ItemRepository
  extends LoadsById<EntityId, Item>, AddsAggregate<Item>, UpdatesAggregate<Item> {
  /** All items for a tenant (respects tenant isolation). */
  findByTenant(tenantId: EntityId): Promise<readonly Loaded<Item>[]>;

  /** Finds an item by code within a tenant (code is unique per tenant). */
  findByCode(tenantId: EntityId, code: ItemCode): Promise<Loaded<Item> | undefined>;

  /** Finds an item by barcode within a tenant (barcode is unique per tenant when present). */
  findByBarcode(tenantId: EntityId, barcode: string): Promise<Loaded<Item> | undefined>;

  /**
   * Finds items with the exact normalized name within a tenant.
   * Used by the duplicate policy for exact-match detection.
   */
  findPossibleDuplicates(
    tenantId: EntityId,
    normalizedName: string,
  ): Promise<readonly Loaded<Item>[]>;

  /** Paginated list with optional status filter, tenant-scoped. */
  list(criteria: ListItemsCriteria): Promise<PaginatedItemsResult>;

  /** Paginated Persian-normalized search, tenant-scoped. */
  search(criteria: SearchItemsCriteria): Promise<PaginatedItemsResult>;
}
