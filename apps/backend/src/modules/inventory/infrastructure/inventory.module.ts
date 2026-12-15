import { Module } from '@nestjs/common';

import { DatabaseModule, type Database } from '../../../infrastructure/database/database.module.js';
import {
  DATABASE,
  TRANSACTION_BOUNDARY,
} from '../../../infrastructure/database/database.tokens.js';
import type { TransactionBoundary } from '../../../shared/transaction/transaction-boundary.js';
import { AUDIT_RECORDER } from '../../audit/application/audit.tokens.js';
import type { AuditRecorder } from '../../audit/application/ports/audit-recorder.port.js';
import {
  ITEM_AUTHORIZATION_PORT,
  ITEM_LOOKUP_PORT,
  ITEM_REPOSITORY,
} from '../application/item.tokens.js';
import {
  AllowAllItemAuthorizationPort,
  type ItemAuthorizationPort,
} from '../application/ports/item-authorization.port.js';
import type { ItemLookupPort } from '../application/ports/item-lookup.port.js';
import type { ItemRepository } from '../application/ports/item-repository.port.js';
import { ItemLookupService } from '../application/services/item-lookup.service.js';
import { ActivateItemUseCase } from '../application/use-cases/activate-item.use-case.js';
import { CreateItemUseCase } from '../application/use-cases/create-item.use-case.js';
import { DeactivateItemUseCase } from '../application/use-cases/deactivate-item.use-case.js';
import { FindSimilarItemsUseCase } from '../application/use-cases/find-similar-items.use-case.js';
import { GetItemByIdUseCase } from '../application/use-cases/get-item-by-id.use-case.js';
import { ListItemsUseCase } from '../application/use-cases/list-items.use-case.js';
import { SearchItemsUseCase } from '../application/use-cases/search-items.use-case.js';
import { UpdateItemUseCase } from '../application/use-cases/update-item.use-case.js';
import { ItemsController } from '../presentation/controllers/items.controller.js';
import { DrizzleItemRepository } from './persistence/drizzle-item.repository.js';

/**
 * The Inventory module's item register (INV-001).
 *
 * Wires the item REST resource and use cases to the Drizzle repository,
 * transaction boundary and central audit trail. HTTP capability checks happen
 * at the authorization boundary (`@Authorize` on every route); the use-case
 * authorization port is therefore the allow-all adapter, matching Accounting.
 * The cross-module contracts (`ITEM_LOOKUP_PORT`, similar-items) are exported
 * for INV-003, PUR-002 and AGT-003.
 */
@Module({
  imports: [DatabaseModule],
  controllers: [ItemsController],
  providers: [
    {
      provide: ITEM_REPOSITORY,
      useFactory: (database: Database): ItemRepository => new DrizzleItemRepository(database),
      inject: [DATABASE],
    },
    {
      provide: ITEM_AUTHORIZATION_PORT,
      useClass: AllowAllItemAuthorizationPort,
    },
    {
      provide: ITEM_LOOKUP_PORT,
      useFactory: (repository: ItemRepository): ItemLookupPort => new ItemLookupService(repository),
      inject: [ITEM_REPOSITORY],
    },
    {
      provide: CreateItemUseCase,
      useFactory: (
        repository: ItemRepository,
        authorization: ItemAuthorizationPort,
        audit: AuditRecorder,
        boundary: TransactionBoundary,
      ) => new CreateItemUseCase(repository, authorization, audit, boundary),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT, AUDIT_RECORDER, TRANSACTION_BOUNDARY],
    },
    {
      provide: UpdateItemUseCase,
      useFactory: (
        repository: ItemRepository,
        authorization: ItemAuthorizationPort,
        audit: AuditRecorder,
        boundary: TransactionBoundary,
      ) => new UpdateItemUseCase(repository, authorization, audit, boundary),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT, AUDIT_RECORDER, TRANSACTION_BOUNDARY],
    },
    {
      provide: DeactivateItemUseCase,
      useFactory: (
        repository: ItemRepository,
        authorization: ItemAuthorizationPort,
        audit: AuditRecorder,
        boundary: TransactionBoundary,
      ) => new DeactivateItemUseCase(repository, authorization, audit, boundary),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT, AUDIT_RECORDER, TRANSACTION_BOUNDARY],
    },
    {
      provide: ActivateItemUseCase,
      useFactory: (
        repository: ItemRepository,
        authorization: ItemAuthorizationPort,
        audit: AuditRecorder,
        boundary: TransactionBoundary,
      ) => new ActivateItemUseCase(repository, authorization, audit, boundary),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT, AUDIT_RECORDER, TRANSACTION_BOUNDARY],
    },
    {
      provide: GetItemByIdUseCase,
      useFactory: (repository: ItemRepository, authorization: ItemAuthorizationPort) =>
        new GetItemByIdUseCase(repository, authorization),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT],
    },
    {
      provide: ListItemsUseCase,
      useFactory: (repository: ItemRepository, authorization: ItemAuthorizationPort) =>
        new ListItemsUseCase(repository, authorization),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT],
    },
    {
      provide: SearchItemsUseCase,
      useFactory: (repository: ItemRepository, authorization: ItemAuthorizationPort) =>
        new SearchItemsUseCase(repository, authorization),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT],
    },
    {
      provide: FindSimilarItemsUseCase,
      useFactory: (repository: ItemRepository, authorization: ItemAuthorizationPort) =>
        new FindSimilarItemsUseCase(repository, authorization),
      inject: [ITEM_REPOSITORY, ITEM_AUTHORIZATION_PORT],
    },
  ],
  exports: [ITEM_LOOKUP_PORT, FindSimilarItemsUseCase],
})
export class InventoryModule {}
