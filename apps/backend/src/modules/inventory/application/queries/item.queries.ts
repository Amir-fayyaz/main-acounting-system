import type { ItemStatus } from '../../domain/aggregates/item.js';
import type { ItemActorPrincipal } from '../ports/item-authorization.port.js';

export interface GetItemByIdInput {
  readonly id: string;
  readonly principal?: ItemActorPrincipal;
}

export class GetItemByIdQuery {
  public constructor(public readonly payload: GetItemByIdInput) {}
}

export interface ListItemsInput {
  readonly status?: ItemStatus | 'all';
  readonly page?: number;
  readonly pageSize?: number;
  readonly principal?: ItemActorPrincipal;
}

export class ListItemsQuery {
  public constructor(public readonly payload: ListItemsInput = {}) {}
}

export interface SearchItemsInput {
  readonly query: string;
  readonly status?: ItemStatus | 'all';
  readonly page?: number;
  readonly pageSize?: number;
  readonly principal?: ItemActorPrincipal;
}

export class SearchItemsQuery {
  public constructor(public readonly payload: SearchItemsInput) {}
}

export interface FindSimilarItemsInput {
  readonly query: string;
  readonly limit?: number;
  readonly status?: ItemStatus | 'all';
  readonly principal?: ItemActorPrincipal;
}

export class FindSimilarItemsQuery {
  public constructor(public readonly payload: FindSimilarItemsInput) {}
}
