import { ActorScope } from '../../../../shared/actor/actor-scope.js';
import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import { DateTime } from '../../../../shared/time/date-time.js';
import type { TransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import type { AuditRecorder } from '../../../audit/application/ports/audit-recorder.port.js';
import { Item } from '../../domain/aggregates/item.js';
import { ItemDuplicatePolicy } from '../../domain/policies/item-duplicate.policy.js';
import { ItemBarcode } from '../../domain/value-objects/item-barcode.js';
import { ItemCode } from '../../domain/value-objects/item-code.js';
import { ItemName } from '../../domain/value-objects/item-name.js';
import { UnitOfMeasure } from '../../domain/value-objects/unit-of-measure.js';
import type { CreateItemCommand } from '../commands/item.commands.js';
import type { ItemAuthorizationPort } from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import { mapItemPersistenceError } from '../services/item-persistence-error.js';
import { toItemView, toPossibleDuplicateView, type CreateItemResult } from '../views/item.view.js';

export class CreateItemUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort,
    private readonly audit: AuditRecorder,
    private readonly boundary: TransactionBoundary,
    private readonly duplicatePolicy: ItemDuplicatePolicy = new ItemDuplicatePolicy(
      normalizePersianSearch,
    ),
  ) {}

  public async execute(command: CreateItemCommand): Promise<Result<CreateItemResult, DomainError>> {
    const tenantId = TenantScope.requireTenantId();
    const actorUserId = ActorScope.current()?.userId;

    const authOutcome = await this.authorization.authorizeWrite(
      tenantId,
      command.payload.principal,
    );
    if (authOutcome.isFail()) {
      // Recorded before any main transaction opens, so the denial survives its rollback.
      await this.audit.record({
        action: 'item.create',
        outcome: 'denied',
        ...(actorUserId === undefined ? {} : { actorUserId }),
        target: { type: 'item', id: 'new' },
      });
      return Result.fail(authOutcome.errorOrThrow());
    }

    return this.boundary.execute<Result<CreateItemResult, DomainError>>(async () => {
      const codeResult = ItemCode.create(command.payload.code);
      if (codeResult.isFail()) return Result.fail(codeResult.errorOrThrow());
      const nameResult = ItemName.create(command.payload.name);
      if (nameResult.isFail()) return Result.fail(nameResult.errorOrThrow());
      const unitResult = UnitOfMeasure.create(command.payload.unit);
      if (unitResult.isFail()) return Result.fail(unitResult.errorOrThrow());

      let barcode: ItemBarcode | undefined;
      if (command.payload.barcode !== undefined && command.payload.barcode !== null) {
        const barcodeResult = ItemBarcode.create(command.payload.barcode);
        if (barcodeResult.isFail()) return Result.fail(barcodeResult.errorOrThrow());
        barcode = barcodeResult.valueOrThrow();
      }

      const tenantEntityId = EntityId.from(tenantId);
      const existing = await this.repository.findByTenant(tenantEntityId);
      const existingItems = existing.map((loaded) => ({
        id: loaded.aggregate.id,
        tenantId: loaded.aggregate.tenantId,
        code: loaded.aggregate.code,
        name: loaded.aggregate.name,
        normalizedName: loaded.aggregate.normalizedName,
        barcode: loaded.aggregate.barcode,
      }));

      const creationResult = Item.create({
        tenantId: tenantEntityId,
        code: codeResult.valueOrThrow(),
        name: nameResult.valueOrThrow(),
        unit: unitResult.valueOrThrow(),
        barcode,
        description:
          command.payload.description === undefined || command.payload.description === null
            ? undefined
            : command.payload.description,
        now: DateTime.now(),
        existingItems,
        duplicatePolicy: this.duplicatePolicy,
        confirmPossibleDuplicate: command.payload.confirmDuplicate,
      });
      if (creationResult.isFail()) {
        return Result.fail(creationResult.errorOrThrow());
      }

      const outcome = creationResult.valueOrThrow();
      if (outcome.kind === 'possibleDuplicate') {
        return Result.ok({
          status: 'possible_duplicates',
          duplicates: outcome.matches.map(toPossibleDuplicateView),
        });
      }

      const item = outcome.item;
      try {
        const receipt = await this.repository.add(item);
        await this.audit.record({
          action: 'item.create',
          outcome: 'success',
          ...(actorUserId === undefined ? {} : { actorUserId }),
          target: { type: 'item', id: item.id.value },
          metadata: {
            code: item.code.value,
            name: item.name.value,
            unit: item.unit.value,
          },
        });
        return Result.ok({
          status: 'created',
          item: toItemView(item, receipt.revision.value),
        });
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
