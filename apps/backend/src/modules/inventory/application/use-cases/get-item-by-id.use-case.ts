import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { ItemNotFoundError } from '../../domain/errors/item.errors.js';
import {
  AllowAllItemAuthorizationPort,
  type ItemAuthorizationPort,
} from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import type { GetItemByIdQuery } from '../queries/item.queries.js';
import { itemBelongsToTenant } from '../services/item-tenant.js';
import { toItemView, type ItemView } from '../views/item.view.js';

export class GetItemByIdUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort = new AllowAllItemAuthorizationPort(),
  ) {}

  public async execute(query: GetItemByIdQuery): Promise<Result<ItemView, DomainError>> {
    const tenantId = TenantScope.requireTenantId();

    const authOutcome = await this.authorization.authorizeRead(tenantId, query.payload.principal);
    if (authOutcome.isFail()) {
      return Result.fail(authOutcome.errorOrThrow());
    }

    if (!EntityId.isValid(query.payload.id)) {
      return Result.fail(new ItemNotFoundError());
    }

    const loaded = await this.repository.get(EntityId.from(query.payload.id));
    if (loaded === undefined || !itemBelongsToTenant(loaded.aggregate, tenantId)) {
      return Result.fail(new ItemNotFoundError());
    }

    return Result.ok(toItemView(loaded.aggregate, loaded.revision.value));
  }
}
