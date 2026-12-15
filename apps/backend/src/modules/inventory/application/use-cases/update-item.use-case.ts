import { ActorScope } from '../../../../shared/actor/actor-scope.js';
import { ValidationError } from '../../../../shared/errors/category-errors.js';
import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import {
  staleRevisionConflict,
  toConflict,
} from '../../../../shared/persistence/optimistic-concurrency.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import { DateTime } from '../../../../shared/time/date-time.js';
import type { TransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import type { AuditRecorder } from '../../../audit/application/ports/audit-recorder.port.js';
import { Item } from '../../domain/aggregates/item.js';
import { ItemNotFoundError } from '../../domain/errors/item.errors.js';
import { ItemDuplicatePolicy } from '../../domain/policies/item-duplicate.policy.js';
import { ItemBarcode } from '../../domain/value-objects/item-barcode.js';
import { ItemName } from '../../domain/value-objects/item-name.js';
import { UnitOfMeasure } from '../../domain/value-objects/unit-of-measure.js';
import type { UpdateItemCommand } from '../commands/item.commands.js';
import type { ItemAuthorizationPort } from '../ports/item-authorization.port.js';
import type { ItemRepository } from '../ports/item-repository.port.js';
import { mapItemPersistenceError } from '../services/item-persistence-error.js';
import { itemBelongsToTenant } from '../services/item-tenant.js';
import { toItemView, type ItemView } from '../views/item.view.js';

export class UpdateItemUseCase {
  public constructor(
    private readonly repository: ItemRepository,
    private readonly authorization: ItemAuthorizationPort,
    private readonly audit: AuditRecorder,
    private readonly boundary: TransactionBoundary,
    private readonly duplicatePolicy: ItemDuplicatePolicy = new ItemDuplicatePolicy(
      normalizePersianSearch,
    ),
  ) {}

  public async execute(command: UpdateItemCommand): Promise<Result<ItemView, DomainError>> {
    const tenantId = TenantScope.requireTenantId();
    const actorUserId = ActorScope.current()?.userId;

    const authOutcome = await this.authorization.authorizeWrite(
      tenantId,
      command.payload.principal,
    );
    if (authOutcome.isFail()) {
      await this.audit.record({
        action: 'item.update',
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

      const itemId = EntityId.from(command.payload.id);
      const loaded = await this.repository.get(itemId);
      if (loaded === undefined || !itemBelongsToTenant(loaded.aggregate, tenantId)) {
        return Result.fail(new ItemNotFoundError());
      }

      const expectedRevision = Revision.of(command.payload.expectedRevision);
      if (!loaded.revision.equals(expectedRevision)) {
        const conflict = toConflict(
          staleRevisionConflict('Item.update', expectedRevision, loaded.revision),
        );
        return Result.fail(conflict!);
      }

      const current = loaded.aggregate;

      if (command.payload.unit !== undefined) {
        const requestedUnit = UnitOfMeasure.create(command.payload.unit);
        if (requestedUnit.isFail()) {
          return Result.fail(requestedUnit.errorOrThrow());
        }
        const unitCheck = current.assertUnitUnchanged(requestedUnit.valueOrThrow());
        if (unitCheck.isFail()) {
          return Result.fail(unitCheck.errorOrThrow());
        }
      }

      const name =
        command.payload.name !== undefined
          ? ItemName.create(command.payload.name)
          : Result.ok(current.name);
      if (name.isFail()) return Result.fail(name.errorOrThrow());

      let barcode: ItemBarcode | undefined = current.barcode;
      if (command.payload.barcode === null) {
        barcode = undefined;
      } else if (command.payload.barcode !== undefined) {
        const barcodeResult = ItemBarcode.create(command.payload.barcode);
        if (barcodeResult.isFail()) return Result.fail(barcodeResult.errorOrThrow());
        barcode = barcodeResult.valueOrThrow();
      }

      let description: string | undefined = current.description;
      if (command.payload.description === null) {
        description = undefined;
      } else if (command.payload.description !== undefined) {
        if (typeof command.payload.description !== 'string') {
          return Result.fail(new ValidationError('Item description must be text.'));
        }
        const trimmed = command.payload.description.trim();
        description = trimmed === '' ? undefined : trimmed;
      }

      const tenantEntityId = EntityId.from(tenantId);
      const existing = await this.repository.findByTenant(tenantEntityId);
      const otherItems = existing
        .filter((entry) => !entry.aggregate.id.equals(current.id))
        .map((entry) => ({
          id: entry.aggregate.id,
          tenantId: entry.aggregate.tenantId,
          code: entry.aggregate.code,
          name: entry.aggregate.name,
          normalizedName: entry.aggregate.normalizedName,
          barcode: entry.aggregate.barcode,
        }));

      const assessment = this.duplicatePolicy.evaluate(
        {
          tenantId: current.tenantId,
          code: current.code,
          name: name.valueOrThrow(),
          barcode,
        },
        otherItems,
      );
      if (assessment.isFail()) {
        return Result.fail(assessment.errorOrThrow());
      }

      const updated = Item.rehydrate({
        ...current.snapshot(),
        name: name.valueOrThrow().value,
        normalizedName: assessment.valueOrThrow().normalizedName,
        barcode: barcode?.value,
        description,
        updatedAt: DateTime.now(),
      });

      try {
        const receipt = await this.repository.update(updated, expectedRevision);
        await this.audit.record({
          action: 'item.update',
          outcome: 'success',
          ...(actorUserId === undefined ? {} : { actorUserId }),
          target: { type: 'item', id: updated.id.value },
          metadata: {
            code: updated.code.value,
            name: updated.name.value,
          },
        });
        return Result.ok(toItemView(updated, receipt.revision.value));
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
