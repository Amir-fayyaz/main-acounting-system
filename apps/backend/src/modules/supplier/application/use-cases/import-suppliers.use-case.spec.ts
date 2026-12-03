import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  InMemorySupplierRepository,
  RecordingTransactionBoundary,
} from '../../../../../test/support/supplier-doubles.js';
import { RecordingAuditTrail } from '../../../../../test/support/audit-doubles.js';
import { supplierWorkbook } from '../../../../../test/support/supplier-import-workbook.js';
import { Result } from '../../../../shared/errors/result.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { createTenantContext } from '../../../../shared/tenant/tenant-context.js';
import { createTransactionBoundary } from '../../../../shared/transaction/transaction-boundary.js';
import { TransactionContext } from '../../../../shared/transaction/transaction-context.js';
import { SupplierCodeDuplicateError } from '../../domain/errors/supplier.errors.js';
import {
  ExcelJsSupplierImportParser,
  XLSX_MIME_TYPE,
} from '../../infrastructure/import/exceljs-supplier-import.parser.js';
import { ManualSupplierImportValidator } from '../../presentation/import/supplier-import.validator.js';
import {
  AllowAllSupplierAuthorizationPort,
  RoleBasedSupplierAuthorizationPort,
} from '../ports/supplier-authorization.port.js';
import type { SupplierRepository } from '../ports/supplier-repository.port.js';
import { CreateSupplierUseCase } from './create-supplier.use-case.js';
import { ImportSuppliersUseCase } from './import-suppliers.use-case.js';

describe('supplier import application', () => {
  const validator = new ManualSupplierImportValidator();
  const auth = new AllowAllSupplierAuthorizationPort();
  const tenantId = randomUUID();
  const inTenant = <T>(work: () => Promise<T>) =>
    TenantScope.run(createTenantContext(tenantId), work);
  const file = async (rows: Parameters<typeof supplierWorkbook>[0]) => ({
    name: 'suppliers.xlsx',
    mimeType: XLSX_MIME_TYPE,
    bytes: await supplierWorkbook(rows),
  });
  const setup = () => {
    const repository = new InMemorySupplierRepository();
    const audit = new RecordingAuditTrail();
    const boundary = new RecordingTransactionBoundary();
    const create = new CreateSupplierUseCase(repository, auth, audit, boundary);
    const importer = new ImportSuppliersUseCase(
      new ExcelJsSupplierImportParser(),
      validator,
      create,
      auth,
    );
    return { repository, audit, boundary, importer };
  };

  it('uses manual DTO field limits and text-only cells', async () => {
    for (const cells of [
      [],
      ['A'.repeat(51), 'Name'],
      ['C', 'Name', null, 'x'.repeat(51)],
      ['C', 'Name', null, null, 'x'.repeat(101)],
      [123, 'Name'],
    ]) {
      expect((await validator.validate({ rowNumber: 2, cells })).isFail()).toBe(true);
    }
    expect(
      (
        await validator.validate({ rowNumber: 2, cells: ['001', 'Name', null, '0010'] })
      ).valueOrThrow().contactInfo?.phone,
    ).toBe('0010');
  });

  it('validates each row and detects canonical code, identification, and Persian name duplicates', async () => {
    const { importer, repository, boundary } = setup();
    const report = await inTenant(async () =>
      (
        await importer.execute(
          await file([
            ['same', ' ', '1'], // invalid does not reserve code/ID
            ['same', 'بازرگانی یک', '۱۲۳'],
            ['SAME', 'Different', '456'],
            ['other', 'Different name', '١٢٣'],
            ['name', 'بازرگاني یک', '789'],
            ['last', 'Final', 'not-digits'],
            ['success', 'Valid final', '007'],
          ]),
        )
      ).valueOrThrow(),
    );
    expect(report.rows.map((row) => [row.rowNumber, row.status])).toEqual([
      [2, 'invalid'],
      [3, 'created'],
      [4, 'duplicate_in_file'],
      [5, 'duplicate_in_file'],
      [6, 'duplicate_in_file'],
      [7, 'invalid'],
      [8, 'created'],
    ]);
    expect(report.rows[2]).toMatchObject({
      reasons: [{ code: 'SUPPLIER_CODE_DUPLICATE', duplicateOfRowNumber: 3 }],
    });
    expect(report.rows[3]).toMatchObject({
      reasons: [{ code: 'SUPPLIER_IDENTIFICATION_DUPLICATE', duplicateOfRowNumber: 3 }],
    });
    expect(report.rows[4]).toMatchObject({
      reasons: [{ code: 'SUPPLIER_NAME_CONFIRMATION_REQUIRED', duplicateOfRowNumber: 3 }],
    });
    expect(report.summary).toEqual({
      total: 7,
      created: 2,
      invalid: 2,
      duplicateInFile: 3,
      duplicateExisting: 0,
    });
    expect(await repository.findByTenant(tenantId)).toHaveLength(2);
    expect(boundary.executions).toBe(2);
  });

  it('maps racing hard conflicts and unexpected failures to sanitized row results and continues', async () => {
    let attempt = 0;
    const importer = new ImportSuppliersUseCase(
      new ExcelJsSupplierImportParser(),
      validator,
      {
        execute: async () => {
          attempt++;
          if (attempt === 1) throw new SupplierCodeDuplicateError('C1');
          if (attempt === 2) throw new Error('secret SQL audit failure');
          return Result.fail(new SupplierCodeDuplicateError('C3'));
        },
      },
      auth,
    );
    const report = await inTenant(async () =>
      (
        await importer.execute(
          await file([
            ['C1', 'One'],
            ['C2', 'Two'],
            ['C3', 'Three'],
          ]),
        )
      ).valueOrThrow(),
    );
    expect(report.rows.map((row) => row.status)).toEqual([
      'duplicate_existing',
      'invalid',
      'duplicate_existing',
    ]);
    expect(JSON.stringify(report)).not.toContain('secret');
    expect(report.rows[1]).toMatchObject({ reasons: [{ code: 'SUPPLIER_IMPORT_ROW_FAILED' }] });
  });

  it('refuses unauthorized callers and an ambient outer transaction before parsing or writing', async () => {
    const { importer } = setup();
    const denied = new ImportSuppliersUseCase(
      new ExcelJsSupplierImportParser(),
      validator,
      {
        execute: async () => {
          throw new Error('must not run');
        },
      },
      new RoleBasedSupplierAuthorizationPort(),
    );
    const input = await file([['C', 'Name']]);
    expect((await inTenant(() => denied.execute(input))).errorOrThrow().code).toBe(
      'SUPPLIER_PERMISSION_DENIED',
    );
    const boundary = createTransactionBoundary({ run: (work) => work({ handle: {} }) });
    const result = await inTenant(() => boundary.execute(() => importer.execute(input)));
    expect(result.errorOrThrow().code).toBe('SUPPLIER_IMPORT_TRANSACTION_ACTIVE');
  });

  it('commits rows independently and atomically rolls back supplier and audit on audit failure', async () => {
    type Store = { suppliers: InMemorySupplierRepository; audits: string[] };
    let committed: Store = { suppliers: new InMemorySupplierRepository(), audits: [] };
    const current = () => TransactionContext.currentHandle<Store>() ?? committed;
    const repository: SupplierRepository = {
      get: (...args) => current().suppliers.get(...args),
      findByTenant: (...args) => current().suppliers.findByTenant(...args),
      add: (...args) => current().suppliers.add(...args),
      update: (...args) => current().suppliers.update(...args),
      list: (...args) => current().suppliers.list(...args),
      search: (...args) => current().suppliers.search(...args),
    };
    let begun = 0;
    const boundary = createTransactionBoundary({
      run: async (work) => {
        begun++;
        const staged: Store = {
          suppliers: new InMemorySupplierRepository(),
          audits: [...committed.audits],
        };
        for (const supplier of await committed.suppliers.findByTenant(tenantId))
          staged.suppliers.seed(supplier.aggregate, supplier.revision);
        const outcome = await work({ handle: staged });
        committed = staged;
        return outcome;
      },
    });
    const create = new CreateSupplierUseCase(
      repository,
      auth,
      {
        record: async (entry) => {
          current().audits.push(entry.target!.id);
          const stored = await current().suppliers.findByTenant(tenantId);
          if (stored.some((row) => row.aggregate.code.value === 'FAIL'))
            throw new Error('Audit storage failed');
        },
      },
      boundary,
    );
    const importer = new ImportSuppliersUseCase(
      new ExcelJsSupplierImportParser(),
      validator,
      create,
      auth,
    );
    const report = await inTenant(async () =>
      (
        await importer.execute(
          await file([
            ['BEFORE', 'First'],
            ['FAIL', 'Second'],
            ['AFTER', 'Third'],
          ]),
        )
      ).valueOrThrow(),
    );
    expect(report.rows.map((row) => row.status)).toEqual(['created', 'invalid', 'created']);
    expect(
      (await committed.suppliers.findByTenant(tenantId)).map((row) => row.aggregate.code.value),
    ).toEqual(['BEFORE', 'AFTER']);
    expect(committed.audits).toHaveLength(2);
    expect(begun).toBe(3);
  });
});
