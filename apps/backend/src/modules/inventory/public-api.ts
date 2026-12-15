/**
 * The published contract of the Inventory item register (INV-001).
 *
 * Other modules use this file instead of reaching into inventory internals.
 * They resolve an item through the lookup or similar-items contract; item
 * persistence, use case wiring and domain internals stay private.
 */
export { Item, type ItemSnapshot, type ItemStatus } from './domain/aggregates/item.js';
export {
  ItemAlreadyActiveError,
  ItemAlreadyInactiveError,
  ItemBarcodeDuplicateError,
  ItemCodeDuplicateError,
  ItemInactiveError,
  ItemNotFoundError,
  ItemUnitImmutableError,
  ItemUnitInvalidError,
} from './domain/errors/item.errors.js';
export {
  ItemDuplicatePolicy,
  type ItemDuplicateCandidate,
  type ItemDuplicateDecision,
  type ItemDuplicateRecord,
  type ItemNameNormalizer,
} from './domain/policies/item-duplicate.policy.js';
export { ItemBarcode } from './domain/value-objects/item-barcode.js';
export { ItemCode } from './domain/value-objects/item-code.js';
export { ItemName } from './domain/value-objects/item-name.js';
export {
  ITEM_UNITS,
  UnitOfMeasure,
  type UnitOfMeasureCode,
} from './domain/value-objects/unit-of-measure.js';

export {
  ITEM_AUTHORIZATION_PORT,
  ITEM_DUPLICATE_POLICY,
  ITEM_LOOKUP_PORT,
  ITEM_REPOSITORY,
} from './application/item.tokens.js';
export type { ItemLookupPort, ItemLookupView } from './application/ports/item-lookup.port.js';
export { ItemLookupService } from './application/services/item-lookup.service.js';
export { FindSimilarItemsQuery } from './application/queries/item.queries.js';
export { FindSimilarItemsUseCase } from './application/use-cases/find-similar-items.use-case.js';
export type {
  SimilarItemMatch,
  SimilarItemsView,
  SimilarItemView,
} from './application/views/item.view.js';
