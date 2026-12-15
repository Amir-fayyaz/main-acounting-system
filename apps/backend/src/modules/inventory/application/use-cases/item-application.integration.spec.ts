import { describe, expect, it } from 'vitest';
import { ActorScope } from '../../../../shared/actor/actor-scope.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import type { TransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import { RecordingAuditTrail } from '../../../../../test/support/audit-doubles.js';
import { InMemoryItemRepository } from '../../../../../test/support/item-doubles.js';
import {
  ActivateItemCommand,
  CreateItemCommand,
  DeactivateItemCommand,
  UpdateItemCommand,
} from '../commands/item.commands.js';
import {
  RoleBasedItemAuthorizationPort,
  ITEM_MANAGE_PERMISSION,
  ITEM_READ_PERMISSION,
} from '../ports/item-authorization.port.js';
import {
  FindSimilarItemsQuery,
  GetItemByIdQuery,
  SearchItemsQuery,
} from '../queries/item.queries.js';
import { ItemLookupService } from '../services/item-lookup.service.js';
import { ActivateItemUseCase } from './activate-item.use-case.js';
import { CreateItemUseCase } from './create-item.use-case.js';
import { DeactivateItemUseCase } from './deactivate-item.use-case.js';
import { FindSimilarItemsUseCase } from './find-similar-items.use-case.js';
import { GetItemByIdUseCase } from './get-item-by-id.use-case.js';
import { SearchItemsUseCase } from './search-items.use-case.js';
import { UpdateItemUseCase } from './update-item.use-case.js';

const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const MANAGER = {
  userId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  permissions: [ITEM_MANAGE_PERMISSION, ITEM_READ_PERMISSION],
};
const VIEWER = {
  userId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
  permissions: [ITEM_READ_PERMISSION],
};

class RecordingTransactionBoundary implements TransactionBoundary {
  public executions = 0;

  public async execute<T>(work: () => Promise<T>): Promise<T> {
    this.executions += 1;
    return work();
  }
}

function inTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
  return TenantScope.run({ state: 'available', tenantId }, work);
}

describe('Item Application Integration Lifecycle', () => {
  it('runs create -> duplicate confirm -> search/similar -> update -> deactivate -> lookup -> activate', async () => {
    const repository = new InMemoryItemRepository();
    const audit = new RecordingAuditTrail();
    const boundary = new RecordingTransactionBoundary();
    const auth = new RoleBasedItemAuthorizationPort();

    const createUc = new CreateItemUseCase(repository, auth, audit, boundary);
    const updateUc = new UpdateItemUseCase(repository, auth, audit, boundary);
    const deactivateUc = new DeactivateItemUseCase(repository, auth, audit, boundary);
    const activateUc = new ActivateItemUseCase(repository, auth, audit, boundary);
    const getByIdUc = new GetItemByIdUseCase(repository, auth);
    const searchUc = new SearchItemsUseCase(repository, auth);
    const similarUc = new FindSimilarItemsUseCase(repository, auth);
    const lookup = new ItemLookupService(repository);

    await inTenant(TENANT_A, () =>
      ActorScope.run(MANAGER.userId, async () => {
        const first = await createUc.execute(
          new CreateItemCommand({
            code: 'ITM-100',
            name: 'کاغذ A4',
            unit: 'pack',
            barcode: '100000000001',
            principal: MANAGER,
          }),
        );
        expect(first.isOk()).toBe(true);
        const firstOutcome = first.valueOrThrow();
        if (firstOutcome.status !== 'created') throw new Error('Expected created');
        const id = firstOutcome.item.id;

        const duplicate = await createUc.execute(
          new CreateItemCommand({
            code: 'ITM-101',
            name: 'كاغذ A4',
            unit: 'pack',
            principal: MANAGER,
          }),
        );
        expect(duplicate.valueOrThrow().status).toBe('possible_duplicates');

        const confirmed = await createUc.execute(
          new CreateItemCommand({
            code: 'ITM-101',
            name: 'كاغذ A4',
            unit: 'box',
            confirmDuplicate: true,
            principal: MANAGER,
          }),
        );
        expect(confirmed.valueOrThrow().status).toBe('created');

        const found = await searchUc.execute(
          new SearchItemsQuery({ query: 'کاغذ a4', principal: MANAGER }),
        );
        expect(found.valueOrThrow().total).toBe(2);

        const similar = await similarUc.execute(
          new FindSimilarItemsQuery({ query: 'کاغذ a4', principal: MANAGER }),
        );
        expect(similar.valueOrThrow().items).toHaveLength(2);
        expect(similar.valueOrThrow().items.every((item) => item.match === 'exact')).toBe(true);

        const updated = await updateUc.execute(
          new UpdateItemCommand({
            id,
            expectedRevision: 1,
            name: 'کاغذ A4 مرغوب',
            principal: MANAGER,
          }),
        );
        expect(updated.isOk()).toBe(true);
        expect(updated.valueOrThrow().revision).toBe(2);

        const deactivated = await deactivateUc.execute(
          new DeactivateItemCommand({ id, expectedRevision: 2, principal: MANAGER }),
        );
        expect(deactivated.isOk()).toBe(true);

        const inactiveLookup = await lookup.resolveActive(TENANT_A, id);
        expect(inactiveLookup.isFail()).toBe(true);
        expect(inactiveLookup.errorOrThrow().code).toBe('ITEM_INACTIVE');

        const foreignLookup = await lookup.resolveActive(TENANT_B, id);
        expect(foreignLookup.isFail()).toBe(true);
        expect(foreignLookup.errorOrThrow().code).toBe('ITEM_NOT_FOUND');

        const fetched = await getByIdUc.execute(new GetItemByIdQuery({ id, principal: MANAGER }));
        expect(fetched.valueOrThrow().status).toBe('inactive');

        const activated = await activateUc.execute(
          new ActivateItemCommand({ id, expectedRevision: 3, principal: MANAGER }),
        );
        expect(activated.valueOrThrow().status).toBe('active');
        expect(activated.valueOrThrow().revision).toBe(4);

        const activeLookup = await lookup.resolveActive(TENANT_A, id);
        expect(activeLookup.isOk()).toBe(true);
      }),
    );

    expect(boundary.executions).toBe(6);
    expect(audit.recorded.map((entry) => entry.action)).toEqual([
      'item.create',
      'item.create',
      'item.update',
      'item.deactivate',
      'item.activate',
    ]);
  });

  it('allows authorized writes and audits refused writes for a viewer', async () => {
    const repository = new InMemoryItemRepository();
    const audit = new RecordingAuditTrail();
    const boundary = new RecordingTransactionBoundary();
    const auth = new RoleBasedItemAuthorizationPort();
    const createUc = new CreateItemUseCase(repository, auth, audit, boundary);

    const denied = await inTenant(TENANT_A, () =>
      ActorScope.run(VIEWER.userId, () =>
        createUc.execute(
          new CreateItemCommand({
            code: 'ITM-200',
            name: 'کالای ممنوع',
            unit: 'piece',
            principal: VIEWER,
          }),
        ),
      ),
    );
    expect(denied.isFail()).toBe(true);
    expect(denied.errorOrThrow().code).toBe('ITEM_PERMISSION_DENIED');
    expect(audit.recorded).toHaveLength(1);
    expect(audit.recorded[0]).toMatchObject({
      action: 'item.create',
      outcome: 'denied',
      actorUserId: VIEWER.userId,
    });

    const allowed = await inTenant(TENANT_A, () =>
      ActorScope.run(MANAGER.userId, () =>
        createUc.execute(
          new CreateItemCommand({
            code: 'ITM-200',
            name: 'کالای مجاز',
            unit: 'piece',
            principal: MANAGER,
          }),
        ),
      ),
    );
    expect(allowed.isOk()).toBe(true);
    expect(audit.recorded).toHaveLength(2);
    expect(audit.recorded[1]).toMatchObject({
      action: 'item.create',
      outcome: 'success',
      actorUserId: MANAGER.userId,
    });
  });
});
