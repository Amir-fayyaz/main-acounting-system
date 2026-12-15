import type { ItemActorPrincipal } from '../ports/item-authorization.port.js';

export interface CreateItemInput {
  readonly code: string;
  readonly name: string;
  readonly unit: string;
  readonly barcode?: string | null;
  readonly description?: string | null;
  readonly confirmDuplicate?: boolean;
  readonly principal?: ItemActorPrincipal;
}

export class CreateItemCommand {
  public constructor(public readonly payload: CreateItemInput) {}
}

export interface UpdateItemInput {
  readonly id: string;
  readonly expectedRevision: number;
  readonly name?: string;
  readonly description?: string | null;
  readonly barcode?: string | null;
  /** Present only so an attempted change can be refused with ITEM_UNIT_IMMUTABLE. */
  readonly unit?: string;
  readonly principal?: ItemActorPrincipal;
}

export class UpdateItemCommand {
  public constructor(public readonly payload: UpdateItemInput) {}
}

export interface DeactivateItemInput {
  readonly id: string;
  readonly expectedRevision: number;
  readonly principal?: ItemActorPrincipal;
}

export class DeactivateItemCommand {
  public constructor(public readonly payload: DeactivateItemInput) {}
}

export interface ActivateItemInput {
  readonly id: string;
  readonly expectedRevision: number;
  readonly principal?: ItemActorPrincipal;
}

export class ActivateItemCommand {
  public constructor(public readonly payload: ActivateItemInput) {}
}
