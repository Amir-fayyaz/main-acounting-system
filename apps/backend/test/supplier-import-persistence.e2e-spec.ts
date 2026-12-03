import { randomUUID } from 'node:crypto';
import { env } from 'node:process';
import { inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/mysql2';
import { createPool, type Pool } from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppConfigService } from '../src/infrastructure/config/app-config.service.js';
import { loadConfiguration } from '../src/infrastructure/config/configuration.js';
import { loadDotEnvFiles } from '../src/infrastructure/config/dotenv.js';
import type { Database } from '../src/infrastructure/database/database.types.js';
import { DrizzleTransactionRunner } from '../src/infrastructure/database/drizzle-transaction-runner.js';
import { RecordAuditEntryUseCase } from '../src/modules/audit/application/use-cases/record-audit-entry.use-case.js';
import type { AuditRecorder } from '../src/modules/audit/application/ports/audit-recorder.port.js';
import { DrizzleAuditRecordRepository } from '../src/modules/audit/infrastructure/persistence/drizzle-audit-record.repository.js';
import { auditRecords } from '../src/modules/audit/infrastructure/persistence/audit-record.schema.js';
import { AllowAllSupplierAuthorizationPort } from '../src/modules/supplier/application/ports/supplier-authorization.port.js';
import { CreateSupplierUseCase } from '../src/modules/supplier/application/use-cases/create-supplier.use-case.js';
import { ImportSuppliersUseCase } from '../src/modules/supplier/application/use-cases/import-suppliers.use-case.js';
import {
  ExcelJsSupplierImportParser,
  XLSX_MIME_TYPE,
} from '../src/modules/supplier/infrastructure/import/exceljs-supplier-import.parser.js';
import { DrizzleSupplierRepository } from '../src/modules/supplier/infrastructure/persistence/drizzle-supplier.repository.js';
import { suppliers } from '../src/modules/supplier/infrastructure/persistence/supplier.schema.js';
import { ManualSupplierImportValidator } from '../src/modules/supplier/presentation/import/supplier-import.validator.js';
import { TenantScope } from '../src/shared/tenant/tenant-scope.js';
import { createTenantContext } from '../src/shared/tenant/tenant-context.js';
import { createTransactionBoundary } from '../src/shared/transaction/transaction-boundary.js';
import { supplierWorkbook } from './support/supplier-import-workbook.js';

const tenantIds = [randomUUID(), randomUUID()];

describe.skipIf(env.MYSQL_INTEGRATION !== '1')('S6 import persistence (real MySQL)', () => {
  let pool: Pool;
  let database: Database;
  let repository: DrizzleSupplierRepository;
  let recorder: AuditRecorder;
  let importer: ImportSuppliersUseCase;
  const scope = <T>(tenantId: string, work: () => Promise<T>): Promise<T> =>
    TenantScope.run(createTenantContext(tenantId), work);
  const importFile = async (
    tenantId: string,
    rows: Parameters<typeof supplierWorkbook>[0],
    useCase = importer,
  ) => {
    const bytes = await supplierWorkbook(rows);
    return scope(tenantId, () =>
      useCase.execute({ name: 'suppliers.xlsx', mimeType: XLSX_MIME_TYPE, bytes }),
    );
  };
  const makeImporter = (audit: AuditRecorder) => {
    const boundary = createTransactionBoundary(new DrizzleTransactionRunner(database));
    const authorization = new AllowAllSupplierAuthorizationPort();
    return new ImportSuppliersUseCase(
      new ExcelJsSupplierImportParser(),
      new ManualSupplierImportValidator(),
      new CreateSupplierUseCase(repository, authorization, audit, boundary),
      authorization,
    );
  };
  const cleanup = async () => {
    await database.delete(auditRecords).where(inArray(auditRecords.tenantId, tenantIds));
    await database.delete(suppliers).where(inArray(suppliers.tenantId, tenantIds));
  };

  beforeAll(() => {
    loadDotEnvFiles();
    const config = new AppConfigService(loadConfiguration({ ...env, NODE_ENV: 'test' }));
    pool = createPool({
      host: config.database.host,
      port: config.database.port,
      user: config.database.user,
      password: config.database.password,
      database: config.database.name,
      timezone: 'Z',
      connectionLimit: 4,
    });
    database = drizzle(pool);
    repository = new DrizzleSupplierRepository(database);
    recorder = new RecordAuditEntryUseCase(
      new DrizzleAuditRecordRepository(database),
      createTransactionBoundary(new DrizzleTransactionRunner(database)),
    );
    importer = makeImporter(recorder);
  });
  beforeEach(cleanup);
  afterAll(async () => {
    if (pool !== undefined) {
      try {
        await cleanup();
      } finally {
        await pool.end();
      }
    }
  });

  it('persists full and mixed files with exactly one audit per created row', async () => {
    const tenantId = tenantIds[0]!;
    expect(
      (
        await importFile(tenantId, [
          ['001', 'First', '۱۰۰'],
          ['002', 'Second', '200'],
        ])
      ).valueOrThrow().summary.created,
    ).toBe(2);
    const mixed = (
      await importFile(tenantId, [
        ['003', 'Third', '300'],
        ['BAD', ' ', 'bad'],
        ['003', 'In file'],
        ['004', 'Existing identification', '١٠٠'],
        ['005', 'First'],
        ['006', 'Last'],
      ])
    ).valueOrThrow();
    expect(mixed.summary).toEqual({
      total: 6,
      created: 2,
      invalid: 1,
      duplicateInFile: 1,
      duplicateExisting: 2,
    });
    const stored = await scope(tenantId, () => repository.findByTenant(tenantId));
    const audits = await database
      .select()
      .from(auditRecords)
      .where(inArray(auditRecords.tenantId, [tenantId]));
    expect(stored).toHaveLength(4);
    expect(audits).toHaveLength(4);
    expect(new Set(audits.map((row) => row.targetId))).toEqual(
      new Set(stored.map((row) => row.aggregate.id.value)),
    );
    expect(
      audits.every((row) => row.action === 'supplier.create' && row.outcome === 'success'),
    ).toBe(true);
  });

  it('rolls back both real supplier and audit writes for a failed row, preserving before/after commits', async () => {
    const tenantId = tenantIds[0]!;
    const failing = makeImporter({
      record: async (entry) => {
        await recorder.record(entry);
        const metadata = entry.metadata as { code?: string } | undefined;
        if (metadata?.code === 'FAIL') throw new Error('Injected failure after audit INSERT');
      },
    });
    const report = (
      await importFile(
        tenantId,
        [
          ['BEFORE', 'Before'],
          ['FAIL', 'Fail'],
          ['AFTER', 'After'],
        ],
        failing,
      )
    ).valueOrThrow();
    expect(report.rows.map((row) => row.status)).toEqual(['created', 'invalid', 'created']);
    const stored = await scope(tenantId, () => repository.findByTenant(tenantId));
    expect(stored.map((row) => row.aggregate.code.value).sort()).toEqual(['AFTER', 'BEFORE']);
    const audits = await database
      .select()
      .from(auditRecords)
      .where(inArray(auditRecords.tenantId, [tenantId]));
    expect(audits).toHaveLength(2);
    expect(new Set(audits.map((row) => row.targetId))).toEqual(
      new Set(stored.map((row) => row.aggregate.id.value)),
    );
  });

  it('isolates existing duplicates and audit ownership by tenant', async () => {
    for (const tenantId of tenantIds) {
      expect(
        (await importFile(tenantId, [['SHARED', 'Same name', '001']])).valueOrThrow().summary
          .created,
      ).toBe(1);
    }
    expect(
      (await importFile(tenantIds[0]!, [['SHARED', 'Another name']])).valueOrThrow().summary
        .duplicateExisting,
    ).toBe(1);
    const audits = await database
      .select()
      .from(auditRecords)
      .where(inArray(auditRecords.tenantId, tenantIds));
    expect(audits).toHaveLength(2);
    expect(new Set(audits.map((row) => row.tenantId))).toEqual(new Set(tenantIds));
  });

  it('writes neither suppliers nor audits when a later row breaks file structure', async () => {
    const tenantId = tenantIds[0]!;
    const bytes = await supplierWorkbook([['FIRST', 'Valid first']], (book) => {
      book.worksheets[0]!.getCell('B3').value = { formula: '1+1' };
    });
    const outcome = await scope(tenantId, () =>
      importer.execute({ name: 'suppliers.xlsx', mimeType: XLSX_MIME_TYPE, bytes }),
    );
    expect(outcome.isFail()).toBe(true);
    expect(await scope(tenantId, () => repository.findByTenant(tenantId))).toHaveLength(0);
    expect(
      await database
        .select()
        .from(auditRecords)
        .where(inArray(auditRecords.tenantId, [tenantId])),
    ).toHaveLength(0);
  });
});
