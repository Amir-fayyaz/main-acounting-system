import type { Item, ItemStatus } from '../../domain/aggregates/item.js';
import type { ItemDuplicateRecord } from '../../domain/policies/item-duplicate.policy.js';

export interface ItemView {
  readonly id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly name: string;
  readonly normalizedName: string;
  readonly unit: string;
  readonly barcode?: string;
  readonly description?: string;
  readonly status: ItemStatus;
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface PossibleDuplicateItemView {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly normalizedName: string;
  readonly barcode?: string;
}

export type CreateItemResult =
  | { readonly status: 'created'; readonly item: ItemView }
  | {
      readonly status: 'possible_duplicates';
      readonly duplicates: readonly PossibleDuplicateItemView[];
    };

export interface PaginatedItemsView {
  readonly items: readonly ItemView[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}

export type SimilarItemMatch = 'exact' | 'prefix' | 'contains';

export interface SimilarItemView extends ItemView {
  readonly match: SimilarItemMatch;
}

export interface SimilarItemsView {
  readonly items: readonly SimilarItemView[];
}

export function toItemView(item: Item, revision: number): ItemView {
  return {
    id: item.id.value,
    tenantId: item.tenantId.value,
    code: item.code.value,
    name: item.name.value,
    normalizedName: item.normalizedName,
    unit: item.unit.value,
    barcode: item.barcode?.value,
    description: item.description,
    status: item.status,
    revision,
    createdAt: item.createdAt.toIsoString(),
    updatedAt: item.updatedAt.toIsoString(),
  };
}

export function toPossibleDuplicateView(record: ItemDuplicateRecord): PossibleDuplicateItemView {
  return {
    id: record.id.value,
    code: record.code.value,
    name: record.name.value,
    normalizedName: record.normalizedName,
    barcode: record.barcode?.value,
  };
}
