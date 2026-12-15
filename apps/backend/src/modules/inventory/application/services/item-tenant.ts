import { EntityId } from '../../../../shared/id/entity-id.js';
import type { Item } from '../../domain/aggregates/item.js';

/** Canonical tenant UUID text for comparing an aggregate with the ambient scope. */
export function canonicalTenantId(tenantId: string): string {
  return EntityId.isValid(tenantId) ? EntityId.from(tenantId).value : tenantId.trim().toLowerCase();
}

/** True when `item` belongs to the given tenant. */
export function itemBelongsToTenant(item: Item, tenantId: string): boolean {
  return item.tenantId.value === canonicalTenantId(tenantId);
}
