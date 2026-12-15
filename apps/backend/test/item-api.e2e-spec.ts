import { randomUUID } from 'node:crypto';

import type { INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { configureApplication } from '../src/bootstrap.js';
import { AppConfigModule } from '../src/infrastructure/config/app-config.module.js';
import { TRANSACTION_BOUNDARY } from '../src/infrastructure/database/database.tokens.js';
import { AUDIT_RECORDER } from '../src/modules/audit/application/audit.tokens.js';
import {
  AUTHENTICATION_AUDIT_RECORDER,
  AUTH_SESSION_REPOSITORY,
  SESSION_TOKEN_SERVICE,
} from '../src/modules/identity/application/authentication.tokens.js';
import { AUTHORIZATION } from '../src/modules/identity/application/authorization/authorization.tokens.js';
import { MEMBERSHIP_REPOSITORY } from '../src/modules/identity/application/membership.tokens.js';
import {
  MEMBERSHIP_ROLE_REPOSITORY,
  ROLE_REPOSITORY,
} from '../src/modules/identity/application/role.tokens.js';
import { USER_REPOSITORY } from '../src/modules/identity/application/user.tokens.js';
import { AuthorizeActionUseCase } from '../src/modules/identity/application/use-cases/authorize-action.use-case.js';
import { MembershipTenantMembershipAdapter } from '../src/modules/identity/infrastructure/authorization/membership-tenant-membership.adapter.js';
import { GetAuthenticatedSessionUseCase } from '../src/modules/identity/application/use-cases/get-authenticated-session.use-case.js';
import { AuthSession } from '../src/modules/identity/domain/aggregates/auth-session.js';
import { Membership } from '../src/modules/identity/domain/aggregates/membership.js';
import { MembershipRole } from '../src/modules/identity/domain/aggregates/membership-role.js';
import { Role } from '../src/modules/identity/domain/aggregates/role.js';
import { User } from '../src/modules/identity/domain/aggregates/user.js';
import { PermissionKey } from '../src/modules/identity/domain/value-objects/permission-key.js';
import { RoleName } from '../src/modules/identity/domain/value-objects/role-name.js';
import { tenantReferenceFrom as identityTenantReference } from '../src/modules/identity/domain/value-objects/tenant-reference.js';
import { CryptoSessionTokenService } from '../src/modules/identity/infrastructure/security/crypto-session-token-service.js';
import { AuthorizationGuard } from '../src/modules/identity/presentation/guards/authorization.guard.js';
import {
  ITEM_AUTHORIZATION_PORT,
  ITEM_REPOSITORY,
} from '../src/modules/inventory/application/item.tokens.js';
import { AllowAllItemAuthorizationPort } from '../src/modules/inventory/application/ports/item-authorization.port.js';
import { ActivateItemUseCase } from '../src/modules/inventory/application/use-cases/activate-item.use-case.js';
import { CreateItemUseCase } from '../src/modules/inventory/application/use-cases/create-item.use-case.js';
import { DeactivateItemUseCase } from '../src/modules/inventory/application/use-cases/deactivate-item.use-case.js';
import { GetItemByIdUseCase } from '../src/modules/inventory/application/use-cases/get-item-by-id.use-case.js';
import { ListItemsUseCase } from '../src/modules/inventory/application/use-cases/list-items.use-case.js';
import { SearchItemsUseCase } from '../src/modules/inventory/application/use-cases/search-items.use-case.js';
import { UpdateItemUseCase } from '../src/modules/inventory/application/use-cases/update-item.use-case.js';
import { ItemsController } from '../src/modules/inventory/presentation/controllers/items.controller.js';
import { DateTime } from '../src/shared/time/date-time.js';
import { RecordingAuditTrail } from './support/audit-doubles.js';
import {
  InMemoryAuthSessionRepository,
  RecordingAuthenticationAudit,
} from './support/authentication-doubles.js';
import {
  InMemoryMembershipRepository,
  PassthroughTransactionBoundary,
} from './support/membership-doubles.js';
import {
  InMemoryMembershipRoleRepository,
  InMemoryRoleRepository,
} from './support/role-doubles.js';
import { InMemoryUserRepository } from './support/user-doubles.js';
import { InMemoryItemRepository } from './support/item-doubles.js';

/**
 * End-to-end integration test suite for the Item REST API (INV-001.4).
 *
 * Verifies over HTTP with the real Nest application, global authorization
 * guard, validation pipe and exception filter:
 * - create -> search with variant spellings -> read -> update -> deactivate -> activate;
 * - possible duplicate review response (200) vs duplicate code/barcode (409);
 * - invalid unit (400 ITEM_UNIT_INVALID) and unit change (422 ITEM_UNIT_IMMUTABLE);
 * - role guard on writes, tenant isolation, tenantId rejection in body/query;
 * - system units list and complete Swagger/OpenAPI documentation.
 */

const MANAGE = 'item.manage';
const READ = 'item.read';

interface Company {
  readonly tenantId: string;
  readonly userId: string;
  readonly token: string;
}

interface Harness {
  readonly app: INestApplication;
  readonly audit: RecordingAuditTrail;
  readonly items: InMemoryItemRepository;
  readonly users: InMemoryUserRepository;
  readonly memberships: InMemoryMembershipRepository;
  readonly assignments: InMemoryMembershipRoleRepository;
  readonly roles: InMemoryRoleRepository;
  readonly sessions: InMemoryAuthSessionRepository;
  readonly tokens: CryptoSessionTokenService;
}

async function createHarness(): Promise<Harness> {
  const users = new InMemoryUserRepository();
  const memberships = new InMemoryMembershipRepository();
  const assignments = new InMemoryMembershipRoleRepository();
  const roles = new InMemoryRoleRepository();
  const sessions = new InMemoryAuthSessionRepository();
  const tokens = new CryptoSessionTokenService();
  const authenticationAudit = new RecordingAuthenticationAudit();
  const audit = new RecordingAuditTrail();
  const boundary = new PassthroughTransactionBoundary();
  const items = new InMemoryItemRepository();

  const moduleRef = await Test.createTestingModule({
    imports: [AppConfigModule],
    controllers: [ItemsController],
    providers: [
      { provide: USER_REPOSITORY, useValue: users },
      { provide: MEMBERSHIP_REPOSITORY, useValue: memberships },
      { provide: MEMBERSHIP_ROLE_REPOSITORY, useValue: assignments },
      { provide: ROLE_REPOSITORY, useValue: roles },
      { provide: AUTH_SESSION_REPOSITORY, useValue: sessions },
      { provide: SESSION_TOKEN_SERVICE, useValue: tokens },
      { provide: AUTHENTICATION_AUDIT_RECORDER, useValue: authenticationAudit },
      { provide: AUDIT_RECORDER, useValue: audit },
      { provide: TRANSACTION_BOUNDARY, useValue: boundary },
      { provide: ITEM_REPOSITORY, useValue: items },
      {
        provide: AUTHORIZATION,
        useFactory: () =>
          new AuthorizeActionUseCase(
            users,
            memberships,
            new MembershipTenantMembershipAdapter(memberships),
            assignments,
            roles,
            audit,
          ),
      },
      {
        provide: ITEM_AUTHORIZATION_PORT,
        useFactory: () => new AllowAllItemAuthorizationPort(),
      },
      {
        provide: GetAuthenticatedSessionUseCase,
        useFactory: () =>
          new GetAuthenticatedSessionUseCase(users, sessions, tokens, authenticationAudit),
      },
      {
        provide: CreateItemUseCase,
        useFactory: (authorization: AllowAllItemAuthorizationPort) =>
          new CreateItemUseCase(items, authorization, audit, boundary),
        inject: [ITEM_AUTHORIZATION_PORT],
      },
      {
        provide: GetItemByIdUseCase,
        useFactory: () => new GetItemByIdUseCase(items),
      },
      {
        provide: UpdateItemUseCase,
        useFactory: (authorization: AllowAllItemAuthorizationPort) =>
          new UpdateItemUseCase(items, authorization, audit, boundary),
        inject: [ITEM_AUTHORIZATION_PORT],
      },
      {
        provide: DeactivateItemUseCase,
        useFactory: (authorization: AllowAllItemAuthorizationPort) =>
          new DeactivateItemUseCase(items, authorization, audit, boundary),
        inject: [ITEM_AUTHORIZATION_PORT],
      },
      {
        provide: ActivateItemUseCase,
        useFactory: (authorization: AllowAllItemAuthorizationPort) =>
          new ActivateItemUseCase(items, authorization, audit, boundary),
        inject: [ITEM_AUTHORIZATION_PORT],
      },
      {
        provide: ListItemsUseCase,
        useFactory: () => new ListItemsUseCase(items),
      },
      {
        provide: SearchItemsUseCase,
        useFactory: () => new SearchItemsUseCase(items),
      },
      AuthorizationGuard,
      { provide: APP_GUARD, useExisting: AuthorizationGuard },
    ],
  }).compile();

  const app = moduleRef.createNestApplication();
  configureApplication(app);
  await app.init();

  return { app, audit, items, users, memberships, assignments, roles, sessions, tokens };
}

describe('Item API (e2e)', () => {
  let harness: Harness;
  let app: INestApplication;

  beforeAll(async () => {
    harness = await createHarness();
    app = harness.app;
  });

  afterAll(async () => {
    await app.close();
  });

  function server(): ReturnType<INestApplication['getHttpServer']> {
    return app.getHttpServer();
  }

  function seedCompany(permissions: readonly string[] = [MANAGE, READ]): Company {
    const tenantId = randomUUID();
    const member = seedMember(tenantId, permissions);
    return { tenantId, userId: member.userId, token: member.token };
  }

  function seedMember(
    tenantId: string,
    permissions: readonly string[],
  ): { readonly userId: string; readonly token: string } {
    const user = User.create({
      displayName: 'Item Tester',
      email: `item.${randomUUID()}@example.com`,
      now: DateTime.now(),
    });
    harness.users.seed(user);

    const membership = Membership.create({
      userId: user.id,
      tenantId: identityTenantReference(tenantId),
      now: DateTime.now(),
    });
    harness.memberships.seed(membership);

    const role = Role.create({
      tenantId: identityTenantReference(tenantId),
      name: RoleName.from(`Item Role ${randomUUID().slice(0, 8)}`),
      now: DateTime.now(),
      permissions: permissions.map((key) => PermissionKey.from(key)),
    });
    harness.roles.seed(role);

    harness.assignments.seed(
      MembershipRole.assign({
        tenantId: identityTenantReference(tenantId),
        membershipId: membership.id,
        roleId: role.id,
        now: DateTime.now(),
      }),
    );

    const rawToken = `item-token-${randomUUID()}`;
    const now = DateTime.now();
    harness.sessions.seed(
      AuthSession.create({
        userId: user.id,
        tokenHash: harness.tokens.hash(rawToken),
        expiresAt: DateTime.fromEpochMillis(now.epochMillis + 3_600_000),
        now,
      }),
    );

    return { userId: user.id.value, token: rawToken };
  }

  describe('golden flow: create -> search variant spellings -> read -> update -> deactivate -> activate', () => {
    it('executes the full lifecycle over HTTP and records audit trail', async () => {
      const company = seedCompany();

      const createRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          code: 'ITM-A4-01',
          name: 'کاغذ A4',
          unit: 'pack',
          barcode: '6260100123456',
          description: 'کاغذ تحریر ۸۰ گرمی',
        })
        .expect(201);

      expect(createRes.body.status).toBe('created');
      const item = createRes.body.item;
      expect(item.id).toMatch(/^[0-9a-f-]{36}$/);
      expect(item.code).toBe('ITM-A4-01');
      expect(item.name).toBe('کاغذ A4');
      expect(item.normalizedName).toBe('کاغذ a4');
      expect(item.unit).toBe('pack');
      expect(item.barcode).toBe('6260100123456');
      expect(item.description).toBe('کاغذ تحریر ۸۰ گرمی');
      expect(item.status).toBe('active');
      expect(item.revision).toBe(1);
      expect(item.createdAt).toEqual(expect.any(String));
      expect(item.updatedAt).toEqual(expect.any(String));

      const itemId = item.id;

      const createAudit = harness.audit.recorded.find(
        (entry) => entry.action === 'item.create' && entry.outcome === 'success',
      );
      expect(createAudit).toBeDefined();
      expect(createAudit?.actorUserId).toBe(company.userId);

      // Search with Arabic letter variants and spacing/case differences.
      const searchArabic = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items?search=${encodeURIComponent('كاغذ A4')}`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(searchArabic.body.data).toHaveLength(1);
      expect(searchArabic.body.data[0].id).toBe(itemId);

      const searchLower = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items?search=${encodeURIComponent('كاغذ  a4')}`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(searchLower.body.data).toHaveLength(1);
      expect(searchLower.body.data[0].id).toBe(itemId);

      // Read single item by ID.
      const readRes = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items/${itemId}`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(readRes.body.id).toBe(itemId);
      expect(readRes.body.code).toBe('ITM-A4-01');

      // Update item.
      const updateRes = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${itemId}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          expectedRevision: 1,
          name: 'کاغذ A4 تحریر',
          description: 'کاغذ تحریر ۸۰ گرمی درجه یک',
          barcode: '6260100999999',
        })
        .expect(200);
      expect(updateRes.body.name).toBe('کاغذ A4 تحریر');
      expect(updateRes.body.normalizedName).toBe('کاغذ a4 تحریر');
      expect(updateRes.body.barcode).toBe('6260100999999');
      expect(updateRes.body.revision).toBe(2);

      const updateAudit = harness.audit.recorded.find(
        (entry) => entry.action === 'item.update' && entry.outcome === 'success',
      );
      expect(updateAudit).toBeDefined();
      expect(updateAudit?.actorUserId).toBe(company.userId);

      // Deactivate item.
      const deactivateRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 2 })
        .expect(200);
      expect(deactivateRes.body.status).toBe('inactive');
      expect(deactivateRes.body.revision).toBe(3);

      // An inactive item stays readable and is still listed with status filter.
      const inactiveList = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items?status=inactive`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(inactiveList.body.data).toHaveLength(1);
      expect(inactiveList.body.data[0].status).toBe('inactive');

      // Activate item again.
      const activateRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/activate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 3 })
        .expect(200);
      expect(activateRes.body.status).toBe('active');
      expect(activateRes.body.revision).toBe(4);

      expect(harness.audit.actions()).toEqual(
        expect.arrayContaining(['item.create', 'item.update', 'item.deactivate', 'item.activate']),
      );
    });
  });

  describe('duplicate detection and protection', () => {
    it('reports possible duplicates (200 with candidates) without creating, then creates with confirmation', async () => {
      const company = seedCompany();

      const first = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-DUP-01', name: 'کاغذ A4', unit: 'pack' })
        .expect(201);
      expect(first.body.status).toBe('created');

      const review = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-DUP-02', name: 'كاغذ A4', unit: 'box' })
        .expect(200);

      expect(review.body.status).toBe('possible_duplicates');
      expect(review.body.duplicates).toHaveLength(1);
      expect(review.body.duplicates[0].code).toBe('ITM-DUP-01');
      expect(review.body.duplicates[0].normalizedName).toBe('کاغذ a4');
      expect(review.body.duplicates[0].barcode).toBeNull();

      const listAfterReview = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(listAfterReview.body.data).toHaveLength(1);

      const confirmed = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          code: 'ITM-DUP-02',
          name: 'كاغذ A4',
          unit: 'box',
          confirmDuplicate: true,
        })
        .expect(201);
      expect(confirmed.body.status).toBe('created');
      expect(confirmed.body.item.code).toBe('ITM-DUP-02');

      const listAfterConfirm = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);
      expect(listAfterConfirm.body.data).toHaveLength(2);
    });

    it('refuses duplicate code with 409 ITEM_CODE_DUPLICATE', async () => {
      const company = seedCompany();

      await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-CODE-01', name: 'کالای نخست', unit: 'piece' })
        .expect(201);

      const conflict = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'itm-code-01', name: 'کالای دوم', unit: 'piece' })
        .expect(409);

      expect(conflict.body.error.code).toBe('ITEM_CODE_DUPLICATE');
      expect(conflict.body.error.category).toBe('domain');
    });

    it('refuses duplicate barcode with 409 ITEM_BARCODE_DUPLICATE', async () => {
      const company = seedCompany();

      await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          code: 'ITM-BAR-01',
          name: 'کالای بارکد اول',
          unit: 'piece',
          barcode: '001234567890',
        })
        .expect(201);

      const conflict = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          code: 'ITM-BAR-02',
          name: 'کالای بارکد دوم',
          unit: 'piece',
          barcode: '001234567890',
        })
        .expect(409);

      expect(conflict.body.error.code).toBe('ITEM_BARCODE_DUPLICATE');
      expect(conflict.body.error.category).toBe('domain');
    });

    it('refuses updating to another item barcode with 409 ITEM_BARCODE_DUPLICATE', async () => {
      const company = seedCompany();

      await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-B1', name: 'کالای ب۱', unit: 'piece', barcode: '111' })
        .expect(201);

      const second = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-B2', name: 'کالای ب۲', unit: 'piece', barcode: '222' })
        .expect(201);

      const conflict = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${second.body.item.id}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1, barcode: '111' })
        .expect(409);

      expect(conflict.body.error.code).toBe('ITEM_BARCODE_DUPLICATE');
    });
  });

  describe('unit validation and immutability', () => {
    it('refuses an invalid unit on create with 400 ITEM_UNIT_INVALID', async () => {
      const company = seedCompany();

      const res = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-UNIT-01', name: 'کالای واحد نامعتبر', unit: 'crate' })
        .expect(400);

      expect(res.body.error.code).toBe('ITEM_UNIT_INVALID');
      expect(res.body.error.category).toBe('domain');
    });

    it('refuses changing the unit after creation with 422 ITEM_UNIT_IMMUTABLE', async () => {
      const company = seedCompany();

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-UNIT-02', name: 'کالای واحد ثابت', unit: 'pack' })
        .expect(201);

      const res = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${created.body.item.id}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1, unit: 'box' })
        .expect(422);

      expect(res.body.error.code).toBe('ITEM_UNIT_IMMUTABLE');
      expect(res.body.error.category).toBe('domain');

      // Sending the same unit remains a harmless no-op.
      const sameUnit = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${created.body.item.id}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1, unit: 'pack', name: 'نام تازه' })
        .expect(200);
      expect(sameUnit.body.unit).toBe('pack');
      expect(sameUnit.body.name).toBe('نام تازه');
    });

    it('refuses an invalid unit on update with 400 ITEM_UNIT_INVALID', async () => {
      const company = seedCompany();

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-UNIT-03', name: 'کالای واحد سوم', unit: 'piece' })
        .expect(201);

      const res = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${created.body.item.id}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1, unit: 'crate' })
        .expect(400);

      expect(res.body.error.code).toBe('ITEM_UNIT_INVALID');
    });

    it('lists the system units of measure in the pagination envelope', async () => {
      const company = seedCompany();

      const res = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items/units`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(200);

      expect(res.body.data.map((unit: { code: string }) => unit.code)).toEqual([
        'piece',
        'kilogram',
        'gram',
        'meter',
        'liter',
        'box',
        'pack',
      ]);
      expect(res.body.meta).toEqual({ page: 1, limit: 20, total: 7, totalPages: 1 });
    });
  });

  describe('optimistic concurrency and lifecycle rules', () => {
    it('refuses stale update, deactivation and activation with 409 CONFLICT', async () => {
      const company = seedCompany();

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-REV-01', name: 'کالای بازنگری', unit: 'piece' })
        .expect(201);
      const itemId = created.body.item.id;

      const staleUpdate = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${itemId}`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 99, name: 'نام جدید' })
        .expect(409);
      expect(staleUpdate.body.error.code).toBe('CONFLICT');

      const staleDeactivate = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 99 })
        .expect(409);
      expect(staleDeactivate.body.error.code).toBe('CONFLICT');

      await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1 })
        .expect(200);

      const staleActivate = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/activate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1 })
        .expect(409);
      expect(staleActivate.body.error.code).toBe('CONFLICT');
    });

    it('refuses activating an already active item and deactivating an already inactive item with 422', async () => {
      const company = seedCompany();

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-STATE-01', name: 'کالای وضعیت', unit: 'piece' })
        .expect(201);
      const itemId = created.body.item.id;

      const alreadyActive = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/activate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1 })
        .expect(422);
      expect(alreadyActive.body.error.code).toBe('ITEM_ALREADY_ACTIVE');

      await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 1 })
        .expect(200);

      const alreadyInactive = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ expectedRevision: 2 })
        .expect(422);
      expect(alreadyInactive.body.error.code).toBe('ITEM_ALREADY_INACTIVE');
    });

    it('returns 404 ITEM_NOT_FOUND for an unknown item id', async () => {
      const company = seedCompany();

      const res = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items/${randomUUID()}`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(404);
      expect(res.body.error.code).toBe('ITEM_NOT_FOUND');
    });
  });

  describe('role guard and authorization enforcement', () => {
    it('refuses write operations for a user without item.manage (403 AUTHORIZATION_DENIED)', async () => {
      const company = seedCompany();
      const readOnlyUser = seedMember(company.tenantId, [READ]);

      const createRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .send({ code: 'ITM-FORBIDDEN', name: 'غیرمجاز', unit: 'piece' })
        .expect(403);
      expect(createRes.body.error.code).toBe('AUTHORIZATION_DENIED');

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-ALLOWED', name: 'کالای مجاز', unit: 'piece' })
        .expect(201);
      const itemId = created.body.item.id;

      const updateRes = await request(server())
        .patch(`/api/v1/tenants/${company.tenantId}/items/${itemId}`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .send({ expectedRevision: 1, name: 'دستکاری' })
        .expect(403);
      expect(updateRes.body.error.code).toBe('AUTHORIZATION_DENIED');

      const deactivateRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/deactivate`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .send({ expectedRevision: 1 })
        .expect(403);
      expect(deactivateRes.body.error.code).toBe('AUTHORIZATION_DENIED');

      const activateRes = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items/${itemId}/activate`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .send({ expectedRevision: 1 })
        .expect(403);
      expect(activateRes.body.error.code).toBe('AUTHORIZATION_DENIED');
    });

    it('allows read operations for a user with item.read', async () => {
      const company = seedCompany();
      const readOnlyUser = seedMember(company.tenantId, [READ]);

      const created = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: 'ITM-READABLE', name: 'کالای قابل خواندن', unit: 'piece' })
        .expect(201);
      const itemId = created.body.item.id;

      const listRes = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .expect(200);
      expect(listRes.body.data).toHaveLength(1);

      const getRes = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items/${itemId}`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .expect(200);
      expect(getRes.body.id).toBe(itemId);

      const unitsRes = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items/units`)
        .set('authorization', `Bearer ${readOnlyUser.token}`)
        .expect(200);
      expect(unitsRes.body.data).toHaveLength(7);
    });

    it('refuses unauthenticated requests with 401 AUTHENTICATION_REQUIRED', async () => {
      const company = seedCompany();

      const res = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items`)
        .expect(401);
      expect(res.body.error.code).toBe('AUTHENTICATION_REQUIRED');
    });
  });

  describe('multi-tenant isolation', () => {
    it('prevents cross-tenant read, search, update and deactivate (404 ITEM_NOT_FOUND)', async () => {
      const companyA = seedCompany();
      const companyB = seedCompany();

      const itemA = await request(server())
        .post(`/api/v1/tenants/${companyA.tenantId}/items`)
        .set('authorization', `Bearer ${companyA.token}`)
        .send({ code: 'ITM-A-01', name: 'کالای شرکت الف', unit: 'pack' })
        .expect(201);
      const itemIdA = itemA.body.item.id;

      const readRes = await request(server())
        .get(`/api/v1/tenants/${companyB.tenantId}/items/${itemIdA}`)
        .set('authorization', `Bearer ${companyB.token}`)
        .expect(404);
      expect(readRes.body.error.code).toBe('ITEM_NOT_FOUND');

      const updateRes = await request(server())
        .patch(`/api/v1/tenants/${companyB.tenantId}/items/${itemIdA}`)
        .set('authorization', `Bearer ${companyB.token}`)
        .send({ expectedRevision: 1, name: 'تغییر غیرمجاز' })
        .expect(404);
      expect(updateRes.body.error.code).toBe('ITEM_NOT_FOUND');

      const deactivateRes = await request(server())
        .post(`/api/v1/tenants/${companyB.tenantId}/items/${itemIdA}/deactivate`)
        .set('authorization', `Bearer ${companyB.token}`)
        .send({ expectedRevision: 1 })
        .expect(404);
      expect(deactivateRes.body.error.code).toBe('ITEM_NOT_FOUND');

      const listB = await request(server())
        .get(`/api/v1/tenants/${companyB.tenantId}/items`)
        .set('authorization', `Bearer ${companyB.token}`)
        .expect(200);
      expect(listB.body.data).toHaveLength(0);

      const searchB = await request(server())
        .get(
          `/api/v1/tenants/${companyB.tenantId}/items?search=${encodeURIComponent('کالای شرکت الف')}`,
        )
        .set('authorization', `Bearer ${companyB.token}`)
        .expect(200);
      expect(searchB.body.data).toHaveLength(0);

      // Another company may hold identical item data.
      const sameInB = await request(server())
        .post(`/api/v1/tenants/${companyB.tenantId}/items`)
        .set('authorization', `Bearer ${companyB.token}`)
        .send({ code: 'ITM-A-01', name: 'کالای شرکت الف', unit: 'pack' })
        .expect(201);
      expect(sameInB.body.status).toBe('created');
    });

    it('refuses a conflicting x-tenant-id header and another tenant route path (403)', async () => {
      const companyA = seedCompany();
      const companyB = seedCompany();

      const headerRes = await request(server())
        .get(`/api/v1/tenants/${companyA.tenantId}/items`)
        .set('authorization', `Bearer ${companyA.token}`)
        .set('x-tenant-id', companyB.tenantId)
        .expect(403);
      expect(headerRes.body.error.code).toBe('TENANT_ACCESS_DENIED');

      const routeRes = await request(server())
        .get(`/api/v1/tenants/${companyB.tenantId}/items`)
        .set('authorization', `Bearer ${companyA.token}`)
        .expect(403);
      expect(routeRes.body.error.code).toBe('TENANT_ACCESS_DENIED');
    });
  });

  describe('boundary DTO validation and tenant isolation guardrails', () => {
    it('rejects tenantId in the request body as an unknown property (400 VALIDATION_FAILED)', async () => {
      const company = seedCompany();
      const otherTenant = seedCompany();

      const res = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({
          code: 'ITM-SNEAKY',
          name: 'کالای متقلب',
          unit: 'piece',
          tenantId: otherTenant.tenantId,
        })
        .expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const fields = res.body.error.details.map((detail: { field: string }) => detail.field);
      expect(fields).toContain('tenantId');
    });

    it('rejects tenantId in query parameters as an unknown property (400 VALIDATION_FAILED)', async () => {
      const company = seedCompany();
      const otherTenant = seedCompany();

      const res = await request(server())
        .get(`/api/v1/tenants/${company.tenantId}/items?tenantId=${otherTenant.tenantId}`)
        .set('authorization', `Bearer ${company.token}`)
        .expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
      const fields = res.body.error.details.map((detail: { field: string }) => detail.field);
      expect(fields).toContain('tenantId');
    });

    it('rejects missing or empty required fields with 400 VALIDATION_FAILED', async () => {
      const company = seedCompany();

      const res = await request(server())
        .post(`/api/v1/tenants/${company.tenantId}/items`)
        .set('authorization', `Bearer ${company.token}`)
        .send({ code: '', name: '', unit: '' })
        .expect(400);

      expect(res.body.error.code).toBe('VALIDATION_FAILED');
    });
  });

  describe('OpenAPI / Swagger documentation contract', () => {
    const operations: {
      readonly method: 'get' | 'post' | 'patch';
      readonly path: string;
      readonly success: string;
      readonly body?: string;
      readonly errors: readonly string[];
    }[] = [
      {
        method: 'post',
        path: '/api/v1/tenants/{tenantId}/items',
        success: '201',
        body: 'CreateItemDto',
        errors: ['400', '401', '403', '409'],
      },
      {
        method: 'get',
        path: '/api/v1/tenants/{tenantId}/items',
        success: '200',
        errors: ['400', '401', '403'],
      },
      {
        method: 'get',
        path: '/api/v1/tenants/{tenantId}/items/units',
        success: '200',
        errors: ['400', '401', '403'],
      },
      {
        method: 'get',
        path: '/api/v1/tenants/{tenantId}/items/{itemId}',
        success: '200',
        errors: ['401', '403', '404'],
      },
      {
        method: 'patch',
        path: '/api/v1/tenants/{tenantId}/items/{itemId}',
        success: '200',
        body: 'UpdateItemDto',
        errors: ['400', '401', '403', '404', '409', '422'],
      },
      {
        method: 'post',
        path: '/api/v1/tenants/{tenantId}/items/{itemId}/deactivate',
        success: '200',
        body: 'DeactivateItemDto',
        errors: ['400', '401', '403', '404', '409', '422'],
      },
      {
        method: 'post',
        path: '/api/v1/tenants/{tenantId}/items/{itemId}/activate',
        success: '200',
        body: 'ActivateItemDto',
        errors: ['400', '401', '403', '404', '409', '422'],
      },
    ];

    it('documents all item operations with bearer security, request, response and error examples', async () => {
      const document = await request(server()).get('/api/docs-json').expect(200);

      for (const operation of operations) {
        const entry = document.body.paths[operation.path]?.[operation.method];
        expect(entry, `${operation.method.toUpperCase()} ${operation.path}`).toBeDefined();
        expect(entry.security).toEqual([{ bearer: [] }]);

        const success = entry.responses[operation.success];
        expect(success, `${operation.path} ${operation.success}`).toBeDefined();
        const successContent = success.content['application/json'];
        expect(
          successContent.examples ?? successContent.example,
          `${operation.path} success example`,
        ).toBeDefined();

        if (operation.body !== undefined) {
          expect(JSON.stringify(entry.requestBody.content['application/json'].schema)).toContain(
            operation.body,
          );
        }

        for (const status of operation.errors) {
          const errorResponse = entry.responses[status];
          expect(errorResponse, `${operation.path} ${status}`).toBeDefined();
          const content = errorResponse.content['application/json'];
          expect(
            content.examples ?? content.example,
            `${operation.path} ${status} example`,
          ).toBeDefined();
        }
      }

      // Possible-duplicate response is documented as a 200 success shape.
      const createEntry = document.body.paths['/api/v1/tenants/{tenantId}/items'].post;
      expect(createEntry.responses['200']).toBeDefined();
    });
  });
});
