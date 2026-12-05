import type { Loaded } from '../../../../shared/persistence/repository-ports.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { DateTime } from '../../../../shared/time/date-time.js';
import { Supplier } from '../../domain/aggregates/supplier.js';
import type { suppliers } from './supplier.schema.js';

export function toLoadedSupplier(row: typeof suppliers.$inferSelect): Loaded<Supplier> {
  return {
    aggregate: Supplier.rehydrate({
      ...row,
      identificationNumber: row.identificationNumber ?? undefined,
      contactInfo: row.contactInfo ?? undefined,
      createdAt: DateTime.from(row.createdAt),
      updatedAt: DateTime.from(row.updatedAt),
    }),
    revision: Revision.of(row.revision),
  };
}

export function toSupplierRow(
  supplier: Supplier,
  revision: Revision,
): typeof suppliers.$inferInsert {
  const snapshot = supplier.snapshot();
  return {
    ...snapshot,
    identificationNumber: snapshot.identificationNumber ?? null,
    contactInfo: snapshot.contactInfo ?? null,
    revision: revision.value,
    createdAt: snapshot.createdAt.toDate(),
    updatedAt: snapshot.updatedAt.toDate(),
  };
}
