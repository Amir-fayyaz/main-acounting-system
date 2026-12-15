import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import {
  AllowAllItemAuthorizationPort,
  type ItemAuthorizationPort,
} from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import type { SearchItemsQuery } from '../queries/item.queries.js';
import { toItemView, type PaginatedItemsView } from '../views/item.view.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

export class SearchItemsUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort = new AllowAllItemAuthorizationPort(),
  ) {}

  public async execute(query: SearchItemsQuery): Promise<Result<PaginatedItemsView, DomainError>> {
    const tenantId = TenantScope.requireTenantId();

    const authOutcome = await this.authorization.authorizeRead(tenantId, query.payload.principal);
    if (authOutcome.isFail()) {
      return Result.fail(authOutcome.errorOrThrow());
    }

    const page = Math.max(1, Math.trunc(query.payload.page ?? DEFAULT_PAGE));
    const pageSize = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, Math.trunc(query.payload.pageSize ?? DEFAULT_PAGE_SIZE)),
    );
    const status =
      query.payload.status === undefined || query.payload.status === 'all'
        ? undefined
        : query.payload.status;

    const result = await this.repository.search({
      tenantId,
      query: query.payload.query,
      status,
      page,
      pageSize,
    });

    return Result.ok({
      items: result.items.map((loaded) => toItemView(loaded.aggregate, loaded.revision.value)),
      total: result.total,
      page: result.page,
      pageSize: result.pageSize,
    });
  }
}
