import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import { ItemInactiveError, ItemNotFoundError } from '../../domain/errors/item.errors.js';
import type { ItemLookupPort, ItemLookupView } from '../ports/item-lookup.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';

export class ItemLookupService implements ItemLookupPort {
  public constructor(private readonly repository: ItemRepository) {}

  public async resolveActive(
    tenantId: string,
    itemId: string,
  ): Promise<Result<ItemLookupView, DomainError>> {
    if (!EntityId.isValid(itemId)) {
      return Result.fail(new ItemNotFoundError());
    }

    const loaded = await this.repository.get(EntityId.from(itemId));
    if (loaded === undefined) {
      return Result.fail(new ItemNotFoundError());
    }

    const item = loaded.aggregate;
    const expectedTenant = EntityId.isValid(tenantId)
      ? EntityId.from(tenantId).value
      : tenantId.trim().toLowerCase();
    if (item.tenantId.value !== expectedTenant) {
      return Result.fail(new ItemNotFoundError());
    }

    if (item.status !== 'active') {
      return Result.fail(new ItemInactiveError());
    }

    return Result.ok({
      id: item.id.value,
      code: item.code.value,
      name: item.name.value,
      unit: item.unit.value,
    });
  }
}
