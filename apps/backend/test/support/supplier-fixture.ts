import { randomUUID } from 'node:crypto';
import {
  Supplier,
  type SupplierSnapshot,
} from '../../src/modules/supplier/domain/aggregates/supplier.js';
import { normalizePersianSearch } from '../../src/shared/text/persian-search.js';
import { DateTime } from '../../src/shared/time/date-time.js';

/** Rehydration intentionally bypasses the creation policy to exercise storage constraints. */
export function aSupplier(overrides: Partial<SupplierSnapshot> = {}): Supplier {
  const name = overrides.name ?? 'شرکت کیمیا';
  return Supplier.rehydrate({
    id: randomUUID(),
    tenantId: 'supplier-test-a',
    code: 'SUP-001',
    name,
    normalizedName: normalizePersianSearch(name),
    status: 'active',
    createdAt: DateTime.parse('2026-12-01T08:00:00.000Z'),
    updatedAt: DateTime.parse('2026-12-01T08:00:00.000Z'),
    ...overrides,
  });
}
