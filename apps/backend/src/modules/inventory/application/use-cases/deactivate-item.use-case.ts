import { ActorScope } from '../../../../shared/actor/actor-scope.js';
import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import {
  staleRevisionConflict,
  toConflict,
} from '../../../../shared/persistence/optimistic-concurrency.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { DateTime } from '../../../../shared/time/date-time.js';
import type { TransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import type { AuditRecorder } from '../../../audit/application/ports/audit-recorder.port.js';
import { ItemNotFoundError } from '../../domain/errors/item.errors.js';
import type { DeactivateItemCommand } from '../commands/item.commands.js';
import type { ItemAuthorizationPort } from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import { mapItemPersistenceError } from '../services/item-persistence-error.js';
import { itemBelongsToTenant } from '../services/item-tenant.js';
import { toItemView, type ItemView } from '../views/item.view.js';

export class DeactivateItemUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort,
    private readonly audit: AuditRecorder,
    private readonly boundary: TransactionBoundary,
  ) {}

  public async execute(command: DeactivateItemCommand): Promise<Result<ItemView, DomainError>> {
    const tenantId = TenantScope.requireTenantId();
    const actorUserId = ActorScope.current()?.userId;

    const authOutcome = await this.authorization.authorizeWrite(
      tenantId,
      command.payload.principal,
    );
    if (authOutcome.isFail()) {
      await this.audit.record({
        action: 'item.deactivate',
        outcome: 'denied',
        ...(actorUserId === undefined ? {} : { actorUserId }),
        target: { type: 'item', id: command.payload.id },
      });
      return Result.fail(authOutcome.errorOrThrow());
    }

    return this.boundary.execute<Result<ItemView, DomainError>>(async () => {
      if (!EntityId.isValid(command.payload.id)) {
        return Result.fail(new ItemNotFoundError());
      }

      const loaded = await this.repository.get(EntityId.from(command.payload.id));
      if (loaded === undefined || !itemBelongsToTenant(loaded.aggregate, tenantId)) {
        return Result.fail(new ItemNotFoundError());
      }

      const expectedRevision = Revision.of(command.payload.expectedRevision);
      if (!loaded.revision.equals(expectedRevision)) {
        const conflict = toConflict(
          staleRevisionConflict('Item.deactivate', expectedRevision, loaded.revision),
        );
        return Result.fail(conflict!);
      }

      const item = loaded.aggregate;
      const transition = item.deactivate(DateTime.now());
      if (transition.isFail()) {
        return Result.fail(transition.errorOrThrow());
      }

      try {
        const receipt = await this.repository.update(item, expectedRevision);
        await this.audit.record({
          action: 'item.deactivate',
          outcome: 'success',
          ...(actorUserId === undefined ? {} : { actorUserId }),
          target: { type: 'item', id: item.id.value },
          metadata: { code: item.code.value },
        });
        return Result.ok(toItemView(item, receipt.revision.value));
      } catch (error) {
        const mapped = mapItemPersistenceError(error);
        if (mapped !== undefined) {
          return Result.fail(mapped);
        }
        throw error;
      }
    });
  }
}
