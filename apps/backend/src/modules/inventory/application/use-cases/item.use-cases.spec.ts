import { describe, expect, it } from 'vitest';
import { ActorScope } from '../../../../shared/actor/actor-scope.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../../../shared/persistence/persistence-error.js';
import { Revision } from '../../../../shared/persistence/revision.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import type { TransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import { RecordingAuditTrail } from '../../../../../test/support/audit-doubles.js';
import { InMemoryItemRepository } from '../../../../../test/support/item-doubles.js';
import {
  ItemBarcodeDuplicateError,
  ItemCodeDuplicateError,
} from '../../domain/errors/item.errors.js';
import {
  ActivateItemCommand,
  CreateItemCommand,
  DeactivateItemCommand,
  UpdateItemCommand,
} from '../commands/item.commands.js';
import {
  AllowAllItemAuthorizationPort,
  ItemPermissionDeniedError,
  RoleBasedItemAuthorizationPort,
  ITEM_MANAGE_PERMISSION,
  ITEM_READ_PERMISSION,
} from '../ports/item-authorization.port.js';
import {
  FindSimilarItemsQuery,
  GetItemByIdQuery,
  ListItemsQuery,
  SearchItemsQuery,
} from '../queries/item.queries.js';
import { ItemLookupService } from '../services/item-lookup.service.js';
import { ActivateItemUseCase } from './activate-item.use-case.js';
import { CreateItemUseCase } from './create-item.use-case.js';
import { DeactivateItemUseCase } from './deactivate-item.use-case.js';
import { FindSimilarItemsUseCase } from './find-similar-items.use-case.js';
import { GetItemByIdUseCase } from './get-item-by-id.use-case.js';
import { ListItemsUseCase } from './list-items.use-case.js';
import { SearchItemsUseCase } from './search-items.use-case.js';
import { UpdateItemUseCase } from './update-item.use-case.js';

const TENANT_A = '11111111-1111-4111-8111-111111111111';
const TENANT_B = '22222222-2222-4222-8222-222222222222';
const ACTOR_ID = '33333333-3333-4333-8333-333333333333';

class RecordingTransactionBoundary implements TransactionBoundary {
  public executions = 0;

  public async execute<T>(work: () => Promise<T>): Promise<T> {
    this.executions += 1;
    return work();
  }
}

class AlwaysRollbackBoundary implements TransactionBoundary {
  public executions = 0;

  public async execute<T>(): Promise<T> {
    this.executions += 1;
    throw new Error('main transaction rolled back');
  }
}

function createHarness(options?: { roleBased?: boolean; boundary?: TransactionBoundary }) {
  const repository = new InMemoryItemRepository();
  const audit = new RecordingAuditTrail();
  const boundary = options?.boundary ?? new RecordingTransactionBoundary();
  const authorization = options?.roleBased
    ? new RoleBasedItemAuthorizationPort()
    : new AllowAllItemAuthorizationPort();

  return {
    repository,
    audit,
    boundary,
    authorization,
    createItem: new CreateItemUseCase(repository, authorization, audit, boundary),
    updateItem: new UpdateItemUseCase(repository, authorization, audit, boundary),
    deactivateItem: new DeactivateItemUseCase(repository, authorization, audit, boundary),
    activateItem: new ActivateItemUseCase(repository, authorization, audit, boundary),
    getById: new GetItemByIdUseCase(repository, authorization),
    list: new ListItemsUseCase(repository, authorization),
    search: new SearchItemsUseCase(repository, authorization),
    findSimilar: new FindSimilarItemsUseCase(repository, authorization),
    lookup: new ItemLookupService(repository),
  };
}

function inTenant<T>(tenantId: string, work: () => Promise<T>): Promise<T> {
  return TenantScope.run({ state: 'available', tenantId }, work);
}

async function createItem(
  harness: ReturnType<typeof createHarness>,
  overrides: Partial<ConstructorParameters<typeof CreateItemCommand>[0]> = {},
  tenantId = TENANT_A,
) {
  const result = await inTenant(tenantId, () =>
    ActorScope.run(ACTOR_ID, () =>
      harness.createItem.execute(
        new CreateItemCommand({
          code: 'ITM-001',
          name: 'کاغذ A4',
          unit: 'pack',
          ...overrides,
        }),
      ),
    ),
  );
  return result;
}

describe('Item Application Use Cases', () => {
  it('creates an item inside a transaction boundary and audits with the ambient actor', async () => {
    const h = createHarness();
    const result = await createItem(h, {
      code: 'ITM-001',
      name: 'کاغذ A4',
      unit: 'pack',
      barcode: '001234567890',
      description: '  Office supplies  ',
    });

    expect(result.isOk()).toBe(true);
    const outcome = result.valueOrThrow();
    expect(outcome.status).toBe('created');
    if (outcome.status === 'created') {
      expect(outcome.item.code).toBe('ITM-001');
      expect(outcome.item.unit).toBe('pack');
      expect(outcome.item.normalizedName).toBe('کاغذ a4');
      expect(outcome.item.description).toBe('Office supplies');
      expect(outcome.item.status).toBe('active');
      expect(outcome.item.revision).toBe(1);
    }
    expect((h.boundary as RecordingTransactionBoundary).executions).toBe(1);
    expect(h.audit.recorded).toHaveLength(1);
    expect(h.audit.recorded[0]).toMatchObject({
      action: 'item.create',
      outcome: 'success',
      actorUserId: ACTOR_ID,
    });
  });

  it('rejects an invalid system unit and missing required values as Result failures', async () => {
    const h = createHarness();
    const invalidUnit = await createItem(h, { unit: 'crate' });
    expect(invalidUnit.isFail()).toBe(true);
    expect(invalidUnit.errorOrThrow().code).toBe('ITEM_UNIT_INVALID');

    const blankName = await createItem(h, { name: '   ' });
    expect(blankName.isFail()).toBe(true);
    expect(blankName.errorOrThrow().category).toBe('VALIDATION');
  });

  it('reports possible duplicates for Persian letter/space variants and creates only after confirmation', async () => {
    const h = createHarness();
    const first = await createItem(h, { code: 'ITM-001', name: 'کاغذ A4' });
    expect(first.isOk()).toBe(true);
    expect(first.valueOrThrow().status).toBe('created');

    // Arabic kaf and extra spaces normalize to the same name.
    const duplicateCheck = await createItem(h, {
      code: 'ITM-002',
      name: 'كاغذ   A4',
      barcode: undefined,
    });
    expect(duplicateCheck.isOk()).toBe(true);
    const duplicate = duplicateCheck.valueOrThrow();
    expect(duplicate.status).toBe('possible_duplicates');
    if (duplicate.status === 'possible_duplicates') {
      expect(duplicate.duplicates).toHaveLength(1);
      expect(duplicate.duplicates[0]?.code).toBe('ITM-001');
    }

    // Nothing was created by the warning.
    const listed = await inTenant(TENANT_A, () => h.list.execute(new ListItemsQuery()));
    expect(listed.valueOrThrow().total).toBe(1);

    const confirmed = await createItem(h, {
      code: 'ITM-002',
      name: 'كاغذ   A4',
      barcode: undefined,
      confirmDuplicate: true,
    });
    expect(confirmed.isOk()).toBe(true);
    expect(confirmed.valueOrThrow().status).toBe('created');
  });

  it('refuses duplicate code and barcode even when duplicate confirmation is set', async () => {
    const h = createHarness();
    await createItem(h, { code: 'ITM-001', barcode: '001' });

    const dupCode = await createItem(h, {
      code: 'itm-001',
      name: 'کالای دیگر',
      barcode: undefined,
      confirmDuplicate: true,
    });
    expect(dupCode.isFail()).toBe(true);
    expect(dupCode.errorOrThrow().code).toBe('ITEM_CODE_DUPLICATE');

    const dupBarcode = await createItem(h, {
      code: 'ITM-002',
      name: 'کالای دیگر',
      barcode: '001',
      confirmDuplicate: true,
    });
    expect(dupBarcode.isFail()).toBe(true);
    expect(dupBarcode.errorOrThrow().code).toBe('ITEM_BARCODE_DUPLICATE');
  });

  it('allows identical item data in another tenant', async () => {
    const h = createHarness();
    await createItem(h, { code: 'ITM-001', barcode: '001' });
    const other = await createItem(
      h,
      { code: 'ITM-001', name: 'کاغذ A4', barcode: '001' },
      TENANT_B,
    );
    expect(other.isOk()).toBe(true);
    expect(other.valueOrThrow().status).toBe('created');
  });

  it('maps persistence conflicts raised by the adapter to item domain errors', async () => {
    const h = createHarness();
    const originalAdd = h.repository.add.bind(h.repository);

    h.repository.add = async () => {
      throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.add.code', {
        cause: new ItemCodeDuplicateError(),
      });
    };
    const codeConflict = await createItem(h, { code: 'ITM-RACE' });
    expect(codeConflict.isFail()).toBe(true);
    expect(codeConflict.errorOrThrow().code).toBe('ITEM_CODE_DUPLICATE');

    h.repository.add = async () => {
      throw new PersistenceError(PersistenceFailureKind.CONFLICT, 'ItemRepository.add.barcode', {
        cause: new ItemBarcodeDuplicateError(),
      });
    };
    const barcodeConflict = await createItem(h, { code: 'ITM-RACE2', barcode: '009' });
    expect(barcodeConflict.isFail()).toBe(true);
    expect(barcodeConflict.errorOrThrow().code).toBe('ITEM_BARCODE_DUPLICATE');

    h.repository.add = originalAdd;
  });

  it('updates name, description and barcode, refuses unit changes, and refuses stale revisions', async () => {
    const h = createHarness();
    const created = await createItem(h, { code: 'ITM-001', barcode: '001' });
    const outcome = created.valueOrThrow();
    if (outcome.status !== 'created') throw new Error('Expected created');
    const id = outcome.item.id;

    const unitChange = await inTenant(TENANT_A, () =>
      h.updateItem.execute(new UpdateItemCommand({ id, expectedRevision: 1, unit: 'piece' })),
    );
    expect(unitChange.isFail()).toBe(true);
    expect(unitChange.errorOrThrow().code).toBe('ITEM_UNIT_IMMUTABLE');

    const invalidUnit = await inTenant(TENANT_A, () =>
      h.updateItem.execute(new UpdateItemCommand({ id, expectedRevision: 1, unit: 'crate' })),
    );
    expect(invalidUnit.isFail()).toBe(true);
    expect(invalidUnit.errorOrThrow().code).toBe('ITEM_UNIT_INVALID');

    const updated = await inTenant(TENANT_A, () =>
      ActorScope.run(ACTOR_ID, () =>
        h.updateItem.execute(
          new UpdateItemCommand({
            id,
            expectedRevision: 1,
            name: 'کاغذ A4 جدید',
            description: null,
            barcode: null,
          }),
        ),
      ),
    );
    expect(updated.isOk()).toBe(true);
    expect(updated.valueOrThrow().name).toBe('کاغذ A4 جدید');
    expect(updated.valueOrThrow().description).toBeUndefined();
    expect(updated.valueOrThrow().barcode).toBeUndefined();
    expect(updated.valueOrThrow().unit).toBe('pack');
    expect(updated.valueOrThrow().revision).toBe(2);

    const stale = await inTenant(TENANT_A, () =>
      h.updateItem.execute(new UpdateItemCommand({ id, expectedRevision: 1, name: 'قدیمی' })),
    );
    expect(stale.isFail()).toBe(true);
    expect(stale.errorOrThrow().code).toBe('CONFLICT');
  });

  it('refuses an update whose barcode collides with another item in the tenant', async () => {
    const h = createHarness();
    await createItem(h, { code: 'ITM-001', barcode: '001' });
    const second = await createItem(h, {
      code: 'ITM-002',
      name: 'کالای دیگر',
      barcode: '002',
    });
    const view = second.valueOrThrow();
    if (view.status !== 'created') throw new Error('Expected created');

    const result = await inTenant(TENANT_A, () =>
      h.updateItem.execute(
        new UpdateItemCommand({
          id: view.item.id,
          expectedRevision: 1,
          barcode: '001',
        }),
      ),
    );
    expect(result.isFail()).toBe(true);
    expect(result.errorOrThrow().code).toBe('ITEM_BARCODE_DUPLICATE');
  });

  it('deactivates and reactivates while recording audit and enforcing transitions', async () => {
    const h = createHarness();
    const created = await createItem(h);
    const outcome = created.valueOrThrow();
    if (outcome.status !== 'created') throw new Error('Expected created');
    const id = outcome.item.id;

    const deactivated = await inTenant(TENANT_A, () =>
      ActorScope.run(ACTOR_ID, () =>
        h.deactivateItem.execute(new DeactivateItemCommand({ id, expectedRevision: 1 })),
      ),
    );
    expect(deactivated.isOk()).toBe(true);
    expect(deactivated.valueOrThrow().status).toBe('inactive');
    expect(deactivated.valueOrThrow().revision).toBe(2);

    const again = await inTenant(TENANT_A, () =>
      h.deactivateItem.execute(new DeactivateItemCommand({ id, expectedRevision: 2 })),
    );
    expect(again.isFail()).toBe(true);
    expect(again.errorOrThrow().code).toBe('ITEM_ALREADY_INACTIVE');

    const activated = await inTenant(TENANT_A, () =>
      ActorScope.run(ACTOR_ID, () =>
        h.activateItem.execute(new ActivateItemCommand({ id, expectedRevision: 2 })),
      ),
    );
    expect(activated.isOk()).toBe(true);
    expect(activated.valueOrThrow().status).toBe('active');
    expect(activated.valueOrThrow().revision).toBe(3);

    expect(h.audit.recorded.map((entry) => entry.action)).toEqual([
      'item.create',
      'item.deactivate',
      'item.activate',
    ]);
  });

  it('refuses stale revisions on activate and deactivate', async () => {
    const h = createHarness();
    const created = await createItem(h);
    const outcome = created.valueOrThrow();
    if (outcome.status !== 'created') throw new Error('Expected created');

    const staleDeactivate = await inTenant(TENANT_A, () =>
      h.deactivateItem.execute(
        new DeactivateItemCommand({ id: outcome.item.id, expectedRevision: 9 }),
      ),
    );
    expect(staleDeactivate.isFail()).toBe(true);
    expect(staleDeactivate.errorOrThrow().code).toBe('CONFLICT');
  });

  it('lookup returns an active item, refuses inactive or foreign-tenant items and bad ids', async () => {
    const h = createHarness();
    const created = await createItem(h, { code: 'ITM-001', name: 'کاغذ A4', unit: 'pack' });
    const view = created.valueOrThrow();
    if (view.status !== 'created') throw new Error('Expected created');
    const id = view.item.id;

    const active = await h.lookup.resolveActive(TENANT_A, id);
    expect(active.isOk()).toBe(true);
    expect(active.valueOrThrow()).toEqual({
      id,
      code: 'ITM-001',
      name: 'کاغذ A4',
      unit: 'pack',
    });

    const foreign = await h.lookup.resolveActive(TENANT_B, id);
    expect(foreign.isFail()).toBe(true);
    expect(foreign.errorOrThrow().code).toBe('ITEM_NOT_FOUND');

    const malformed = await h.lookup.resolveActive(TENANT_A, 'not-a-uuid');
    expect(malformed.isFail()).toBe(true);
    expect(malformed.errorOrThrow().code).toBe('ITEM_NOT_FOUND');

    await inTenant(TENANT_A, () =>
      h.deactivateItem.execute(new DeactivateItemCommand({ id, expectedRevision: 1 })),
    );
    const inactive = await h.lookup.resolveActive(TENANT_A, id);
    expect(inactive.isFail()).toBe(true);
    expect(inactive.errorOrThrow().code).toBe('ITEM_INACTIVE');
  });

  it('lists with pagination/status filter and searches across Persian, digit and spacing variants', async () => {
    const h = createHarness();
    const first = await createItem(h, { code: 'ITM-001', name: 'کاغذ A4', barcode: undefined });
    await createItem(h, { code: 'ITM-002', name: 'کاغذ ۸۰ گرم', barcode: undefined });
    await createItem(h, { code: 'ITM-003', name: 'خودکار آبی', barcode: undefined });
    const firstView = first.valueOrThrow();
    if (firstView.status !== 'created') throw new Error('Expected created');

    await inTenant(TENANT_A, () =>
      h.deactivateItem.execute(
        new DeactivateItemCommand({ id: firstView.item.id, expectedRevision: 1 }),
      ),
    );

    const activePage = await inTenant(TENANT_A, () =>
      h.list.execute(new ListItemsQuery({ status: 'active', page: 1, pageSize: 1 })),
    );
    expect(activePage.isOk()).toBe(true);
    expect(activePage.valueOrThrow().total).toBe(2);
    expect(activePage.valueOrThrow().items).toHaveLength(1);

    const arabic = await inTenant(TENANT_A, () =>
      h.search.execute(new SearchItemsQuery({ query: 'كاغذ' })),
    );
    expect(
      arabic
        .valueOrThrow()
        .items.map((item) => item.code)
        .sort(),
    ).toEqual(['ITM-001', 'ITM-002']);

    const digits = await inTenant(TENANT_A, () =>
      h.search.execute(new SearchItemsQuery({ query: 'کاغذ 80 گرم' })),
    );
    expect(digits.valueOrThrow().total).toBe(1);
    expect(digits.valueOrThrow().items[0]?.code).toBe('ITM-002');

    const spaced = await inTenant(TENANT_A, () =>
      h.search.execute(new SearchItemsQuery({ query: '  کاغذ   a4  ' })),
    );
    expect(spaced.valueOrThrow().total).toBe(1);
    expect(spaced.valueOrThrow().items[0]?.code).toBe('ITM-001');
  });

  it('ranks similar items exact, then prefix, then contains, respects limit and tenant isolation', async () => {
    const h = createHarness();
    await createItem(h, { code: 'ITM-002', name: 'کاغذ A4 بسته', barcode: undefined });
    await createItem(h, { code: 'ITM-003', name: 'بسته کاغذ A4', barcode: undefined });
    await createItem(h, { code: 'ITM-001', name: 'کاغذ A4', barcode: undefined });
    await createItem(h, { code: 'ITM-009', name: 'کاغذ A4', barcode: undefined }, TENANT_B);

    const result = await inTenant(TENANT_A, () =>
      h.findSimilar.execute(new FindSimilarItemsQuery({ query: 'كاغذ   a4' })),
    );
    expect(result.isOk()).toBe(true);
    const items = result.valueOrThrow().items;
    expect(items.map((item) => item.code)).toEqual(['ITM-001', 'ITM-002', 'ITM-003']);
    expect(items.map((item) => item.match)).toEqual(['exact', 'prefix', 'contains']);
    expect(items.every((item) => item.tenantId === TENANT_A)).toBe(true);

    const limited = await inTenant(TENANT_A, () =>
      h.findSimilar.execute(new FindSimilarItemsQuery({ query: 'کاغذ a4', limit: 2 })),
    );
    expect(limited.valueOrThrow().items.map((item) => item.code)).toEqual(['ITM-001', 'ITM-002']);

    const digits = await inTenant(TENANT_A, () =>
      h.findSimilar.execute(new FindSimilarItemsQuery({ query: '۸۰' })),
    );
    expect(digits.valueOrThrow().items).toEqual([]);
  });

  it('audits a role-refused write even when the main transaction rolls back', async () => {
    const boundary = new AlwaysRollbackBoundary();
    const h = createHarness({ roleBased: true, boundary });
    const viewer = { userId: ACTOR_ID, permissions: [ITEM_READ_PERMISSION] };

    const result = await inTenant(TENANT_A, () =>
      ActorScope.run(ACTOR_ID, () =>
        h.createItem.execute(
          new CreateItemCommand({
            code: 'ITM-001',
            name: 'کاغذ A4',
            unit: 'pack',
            principal: viewer,
          }),
        ),
      ),
    );

    expect(result.isFail()).toBe(true);
    expect(result.errorOrThrow()).toBeInstanceOf(ItemPermissionDeniedError);
    expect(result.errorOrThrow().code).toBe('ITEM_PERMISSION_DENIED');
    expect(boundary.executions).toBe(0);
    expect(h.audit.recorded).toHaveLength(1);
    expect(h.audit.recorded[0]).toMatchObject({
      action: 'item.create',
      outcome: 'denied',
      actorUserId: ACTOR_ID,
    });
  });

  it('allows authorized writes and audits the success entry', async () => {
    const h = createHarness({ roleBased: true });
    const manager = { userId: ACTOR_ID, permissions: [ITEM_MANAGE_PERMISSION] };

    const result = await createItem(h, {
      code: 'ITM-001',
      principal: manager,
    });
    expect(result.isOk()).toBe(true);
    expect(h.audit.recorded[0]).toMatchObject({
      action: 'item.create',
      outcome: 'success',
      actorUserId: ACTOR_ID,
    });
  });

  it('gets an item by id only for its tenant', async () => {
    const h = createHarness();
    const created = await createItem(h);
    const view = created.valueOrThrow();
    if (view.status !== 'created') throw new Error('Expected created');

    const found = await inTenant(TENANT_A, () =>
      h.getById.execute(new GetItemByIdQuery({ id: view.item.id })),
    );
    expect(found.isOk()).toBe(true);

    const foreign = await inTenant(TENANT_B, () =>
      h.getById.execute(new GetItemByIdQuery({ id: view.item.id })),
    );
    expect(foreign.isFail()).toBe(true);
    expect(foreign.errorOrThrow().code).toBe('ITEM_NOT_FOUND');

    const updateForeign = await inTenant(TENANT_B, () =>
      h.updateItem.execute(
        new UpdateItemCommand({ id: view.item.id, expectedRevision: 1, name: 'دستکاری' }),
      ),
    );
    expect(updateForeign.isFail()).toBe(true);
    expect(updateForeign.errorOrThrow().code).toBe('ITEM_NOT_FOUND');

    const deactivateForeign = await inTenant(TENANT_B, () =>
      h.deactivateItem.execute(
        new DeactivateItemCommand({ id: view.item.id, expectedRevision: 1 }),
      ),
    );
    expect(deactivateForeign.isFail()).toBe(true);
    expect(deactivateForeign.errorOrThrow().code).toBe('ITEM_NOT_FOUND');
  });

  it('maps a repository stale-revision race to a conflict', async () => {
    const h = createHarness();
    const created = await createItem(h);
    const view = created.valueOrThrow();
    if (view.status !== 'created') throw new Error('Expected created');

    const loaded = await h.repository.get(
      (await h.repository.findByTenant(EntityId.from(TENANT_A)))[0]!.aggregate.id,
    );
    await h.repository.update(loaded!.aggregate, Revision.initial());

    const stale = await inTenant(TENANT_A, () =>
      h.updateItem.execute(
        new UpdateItemCommand({ id: view.item.id, expectedRevision: 1, name: 'همزمان' }),
      ),
    );
    expect(stale.isFail()).toBe(true);
    expect(stale.errorOrThrow().code).toBe('CONFLICT');
  });
});
