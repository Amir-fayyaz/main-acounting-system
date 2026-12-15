import { DateTime } from '../../../../shared/time/date-time.js';
import type { Revision } from '../../../../shared/persistence/revision.js';
import { Item } from '../../domain/aggregates/item.js';
import type { items } from './item.schema.js';

type ItemRow = typeof items.$inferSelect;

/**
 * Bidirectional mapping between the `items` row and the Item aggregate.
 *
 * Both directions go through the aggregate's own boundary:
 * - Row → aggregate uses `Item.rehydrate`, re-validating every value object.
 * - Aggregate → row uses `item.snapshot()`.
 */

export function toItem(row: ItemRow): Item {
  return Item.rehydrate({
    id: row.id,
    tenantId: row.tenantId,
    code: row.code,
    name: row.name,
    normalizedName: row.normalizedName,
    unit: row.unit,
    barcode: row.barcode ?? undefined,
    description: row.description ?? undefined,
    status: row.status as 'active' | 'inactive',
    createdAt: DateTime.from(row.createdAt),
    updatedAt: DateTime.from(row.updatedAt),
  });
}

export function toItemInsertValues(item: Item, revision: Revision) {
  const snap = item.snapshot();
  return {
    id: snap.id,
    tenantId: snap.tenantId,
    code: snap.code,
    name: snap.name,
    normalizedName: snap.normalizedName,
    unit: snap.unit,
    barcode: snap.barcode ?? null,
    description: snap.description ?? null,
    status: snap.status,
    revision: revision.value,
    createdAt: snap.createdAt.toDate(),
    updatedAt: snap.updatedAt.toDate(),
  };
}

export function toItemUpdateValues(item: Item, revision: Revision) {
  const snap = item.snapshot();
  return {
    code: snap.code,
    name: snap.name,
    normalizedName: snap.normalizedName,
    unit: snap.unit,
    barcode: snap.barcode ?? null,
    description: snap.description ?? null,
    status: snap.status,
    revision: revision.value,
    updatedAt: snap.updatedAt.toDate(),
  };
}
