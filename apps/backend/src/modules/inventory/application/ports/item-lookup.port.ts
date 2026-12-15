import type { DomainError } from '../../../../shared/errors/domain-error.js';
import type { Result } from '../../../../shared/errors/result.js';
import type { UnitOfMeasureCode } from '../../domain/value-objects/unit-of-measure.js';

/**
 * The facts another module needs to use an item in a new operation.
 * `resolveActive` already guarantees the item is active.
 */
export interface ItemLookupView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly unit: UnitOfMeasureCode;
}

/**
 * Cross-module public interface for resolving an item and verifying that it
 * may be used in a new purchase or stock movement.
 *
 * Fails with `ITEM_NOT_FOUND` (unknown id, wrong tenant or malformed id) or
 * `ITEM_INACTIVE` (the item exists in this tenant but is inactive).
 */
export interface ItemLookupPort {
  resolveActive(tenantId: string, itemId: string): Promise<Result<ItemLookupView, DomainError>>;
}
