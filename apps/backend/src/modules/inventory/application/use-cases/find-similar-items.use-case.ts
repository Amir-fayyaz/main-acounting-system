import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import type { Loaded } from '../../../../shared/persistence/repository-ports.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import type { Item } from '../../domain/aggregates/item.js';
import {
  AllowAllItemAuthorizationPort,
  type ItemAuthorizationPort,
} from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import type { FindSimilarItemsQuery } from '../queries/item.queries.js';
import { toItemView, type SimilarItemMatch, type SimilarItemsView } from '../views/item.view.js';

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 50;

interface RankedCandidate {
  readonly match: SimilarItemMatch;
  readonly rank: number;
  readonly item: Loaded<Item>;
}

/**
 * Finds candidate items for a free-text description (e.g. an invoice line
 * matched by AGT-003). Results are tenant-scoped and ranked exact normalized
 * match first, then prefix, then contains; ties break by item code so the
 * ordering is deterministic.
 */
export class FindSimilarItemsUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort = new AllowAllItemAuthorizationPort(),
  ) {}

  public async execute(
    query: FindSimilarItemsQuery,
  ): Promise<Result<SimilarItemsView, DomainError>> {
    const tenantId = TenantScope.requireTenantId();

    const authOutcome = await this.authorization.authorizeRead(tenantId, query.payload.principal);
    if (authOutcome.isFail()) {
      return Result.fail(authOutcome.errorOrThrow());
    }

    const normalizedQuery = normalizePersianSearch(query.payload.query);
    if (normalizedQuery === '') {
      return Result.ok({ items: [] });
    }

    const limit = Math.min(
      MAX_LIMIT,
      Math.max(1, Math.trunc(query.payload.limit ?? DEFAULT_LIMIT)),
    );
    const status =
      query.payload.status === undefined || query.payload.status === 'all'
        ? undefined
        : query.payload.status;

    const existing = await this.repository.findByTenant(EntityId.from(tenantId));
    const ranked: RankedCandidate[] = [];

    for (const loaded of existing) {
      if (status !== undefined && loaded.aggregate.status !== status) continue;
      const normalizedName = loaded.aggregate.normalizedName;
      let match: SimilarItemMatch;
      let rank: number;
      if (normalizedName === normalizedQuery) {
        match = 'exact';
        rank = 0;
      } else if (normalizedName.startsWith(normalizedQuery)) {
        match = 'prefix';
        rank = 1;
      } else if (normalizedName.includes(normalizedQuery)) {
        match = 'contains';
        rank = 2;
      } else {
        continue;
      }
      ranked.push({ match, rank, item: loaded });
    }

    ranked.sort((left, right) => {
      if (left.rank !== right.rank) return left.rank - right.rank;
      return left.item.aggregate.code.value.localeCompare(right.item.aggregate.code.value);
    });

    return Result.ok({
      items: ranked.slice(0, limit).map((candidate) => ({
        ...toItemView(candidate.item.aggregate, candidate.item.revision.value),
        match: candidate.match,
      })),
    });
  }
}
