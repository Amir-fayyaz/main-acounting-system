import { Module } from '@nestjs/common';
import { DatabaseModule, type Database } from '../../../infrastructure/database/database.module.js';
import {
  DATABASE,
  TRANSACTION_BOUNDARY,
} from '../../../infrastructure/database/database.tokens.js';
import type { TransactionBoundary } from '../../../shared/transaction/transaction-boundary.js';
import { AUDIT_RECORDER } from '../../audit/application/audit.tokens.js';
import type { AuditRecorder } from '../../audit/application/ports/audit-recorder.port.js';
import { AUTHORIZATION } from '../../identity/application/authorization/authorization.tokens.js';
import type { Authorization } from '../../identity/application/ports/authorization.port.js';
import {
  SUPPLIER_AUTHORIZATION_PORT,
  SUPPLIER_REPOSITORY,
} from '../application/supplier.tokens.js';
import type { SupplierAuthorizationPort } from '../application/ports/supplier-authorization.port.js';
import type { SupplierRepository } from '../application/ports/supplier-repository.port.js';
import { CreateSupplierUseCase } from '../application/use-cases/create-supplier.use-case.js';
import { ImportSuppliersUseCase } from '../application/use-cases/import-suppliers.use-case.js';
import { SupplierImportController } from '../presentation/controllers/supplier-import.controller.js';
import { ManualSupplierImportValidator } from '../presentation/import/supplier-import.validator.js';
import { ExcelJsSupplierImportParser } from './import/exceljs-supplier-import.parser.js';
import { DrizzleSupplierRepository } from './persistence/drizzle-supplier.repository.js';
import { SupplierIdentityAuthorizationAdapter } from './supplier-identity-authorization.adapter.js';

/** S6 composition: only the import endpoint is introduced by this slice. */
@Module({
  imports: [DatabaseModule],
  controllers: [SupplierImportController],
  providers: [
    {
      provide: SUPPLIER_REPOSITORY,
      useFactory: (database: Database) => new DrizzleSupplierRepository(database),
      inject: [DATABASE],
    },
    {
      provide: SUPPLIER_AUTHORIZATION_PORT,
      useFactory: (authorization: Authorization) =>
        new SupplierIdentityAuthorizationAdapter(authorization),
      inject: [AUTHORIZATION],
    },
    {
      provide: CreateSupplierUseCase,
      useFactory: (
        repository: SupplierRepository,
        authorization: SupplierAuthorizationPort,
        audit: AuditRecorder,
        boundary: TransactionBoundary,
      ) => new CreateSupplierUseCase(repository, authorization, audit, boundary),
      inject: [
        SUPPLIER_REPOSITORY,
        SUPPLIER_AUTHORIZATION_PORT,
        AUDIT_RECORDER,
        TRANSACTION_BOUNDARY,
      ],
    },
    {
      provide: ImportSuppliersUseCase,
      useFactory: (create: CreateSupplierUseCase, authorization: SupplierAuthorizationPort) =>
        new ImportSuppliersUseCase(
          new ExcelJsSupplierImportParser(),
          new ManualSupplierImportValidator(),
          create,
          authorization,
        ),
      inject: [CreateSupplierUseCase, SUPPLIER_AUTHORIZATION_PORT],
    },
  ],
})
export class SupplierModule {}
