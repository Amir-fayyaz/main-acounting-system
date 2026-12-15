import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { toConflict } from '../../../../shared/persistence/optimistic-concurrency.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../../../shared/persistence/persistence-error.js';
import {
  ItemBarcodeDuplicateError,
  ItemCodeDuplicateError,
  ItemUnitInvalidError,
} from '../../domain/errors/item.errors.js';

/**
 * Translates a persistence failure raised by an item repository adapter into
 * the item domain error it represents, walking the cause chain the adapter
 * builds (driver detail stays hidden behind the persistence error).
 *
 * Returns `undefined` when the failure has no item-domain equivalent and must
 * propagate as a technical error.
 */
export function mapItemPersistenceError(error: unknown): DomainError | undefined {
  if (!(error instanceof PersistenceError)) {
    return undefined;
  }

  if (error.kind === PersistenceFailureKind.CONFLICT) {
    const domainCause = findDomainCause(error);
    if (domainCause !== undefined) {
      return domainCause;
    }
    return toConflict(error);
  }

  if (error.kind === PersistenceFailureKind.REJECTED) {
    const domainCause = findDomainCause(error);
    if (domainCause !== undefined) {
      return domainCause;
    }
  }

  return undefined;
}

function findDomainCause(error: Error): DomainError | undefined {
  const seen = new Set<unknown>();
  let current: unknown = error.cause;
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current);
    if (
      current instanceof ItemCodeDuplicateError ||
      current instanceof ItemBarcodeDuplicateError ||
      current instanceof ItemUnitInvalidError
    ) {
      return current;
    }
    if (current instanceof Error) {
      current = current.cause;
    } else if (typeof current === 'object' && 'cause' in current) {
      current = (current as { readonly cause?: unknown }).cause;
    } else {
      current = undefined;
    }
  }
  return undefined;
}
