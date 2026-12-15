import type { DomainError } from '../../../../shared/errors/domain-error.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../../../shared/persistence/persistence-error.js';
import type { Supplier } from '../../domain/aggregates/supplier.js';
import {
  SupplierCodeDuplicateError,
  SupplierIdentificationDuplicateError,
} from '../../domain/errors/supplier.errors.js';

/** Driver text is inspected only here and is never copied into a public failure. */
export function supplierWriteFailure(
  error: unknown,
  supplier: Supplier,
  operation: string,
): DomainError | PersistenceError {
  let current = error;
  for (let depth = 0; depth < 5 && typeof current === 'object' && current !== null; depth += 1) {
    const driver = current as {
      code?: unknown;
      errno?: unknown;
      sqlMessage?: unknown;
      message?: unknown;
      cause?: unknown;
    };
    if (driver.code === 'ER_DUP_ENTRY' || driver.errno === 1062) {
      const message = typeof driver.sqlMessage === 'string' ? driver.sqlMessage : driver.message;
      // Match the reported key, never a value in "Duplicate entry '...'".
      const key =
        typeof message === 'string'
          ? /for key ['`"](?:[^'`"]*\.)?([^'`"]+)['`"]\s*$/i.exec(message)?.[1]
          : undefined;
      if (key === 'suppliers_tenant_code_unique')
        return new SupplierCodeDuplicateError(supplier.code.value);
      if (
        key === 'suppliers_tenant_identification_unique' &&
        supplier.identificationNumber !== undefined
      ) {
        return new SupplierIdentificationDuplicateError(supplier.identificationNumber.value);
      }
      return new PersistenceError(PersistenceFailureKind.CONFLICT, operation);
    }
    if (
      driver.code === 'ER_CHECK_CONSTRAINT_VIOLATED' ||
      driver.code === 'ER_BAD_NULL_ERROR' ||
      driver.code === 'ER_DATA_TOO_LONG'
    ) {
      return new PersistenceError(PersistenceFailureKind.REJECTED, operation);
    }
    current = driver.cause;
  }
  return new PersistenceError(PersistenceFailureKind.UNKNOWN, operation);
}
