import { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { InvalidPrimitiveError } from '../../../../shared/primitives/invalid-primitive-error.js';
import { TenantScope } from '../../../../shared/tenant/tenant-scope.js';
import { normalizePersianSearch } from '../../../../shared/text/persian-search.js';
import { TransactionContext } from '../../../../shared/transaction/transaction-context.js';
import { SupplierCode } from '../../domain/value-objects/supplier-code.js';
import { SupplierName } from '../../domain/value-objects/supplier-name.js';
import { SupplierIdentificationNumber } from '../../domain/value-objects/supplier-identification-number.js';
import { CreateSupplierCommand, type CreateSupplierInput } from '../commands/supplier.commands.js';
import type {
  SupplierActorPrincipal,
  SupplierAuthorizationPort,
} from '../ports/supplier-authorization.port.js';
import {
  SUPPLIER_IMPORT_MAX_ROWS,
  type SupplierImportFile,
  type SupplierImportParser,
  type SupplierImportReport,
  type SupplierImportRowResult,
  type SupplierImportReason,
  type SupplierImportValidator,
} from '../ports/supplier-import.port.js';
import { SupplierImportError } from '../supplier-import.error.js';
import type { CreateSupplierUseCase } from './create-supplier.use-case.js';

export class ImportSuppliersUseCase {
  public constructor(
    private readonly parser: SupplierImportParser,
    private readonly validator: SupplierImportValidator,
    private readonly createSupplier: Pick<CreateSupplierUseCase, 'execute'>,
    private readonly authorization: SupplierAuthorizationPort,
  ) {}

  public async execute(
    file: SupplierImportFile,
    principal?: SupplierActorPrincipal,
  ): Promise<Result<SupplierImportReport, DomainError>> {
    const tenantId = TenantScope.requireTenantId();
    const permission = await this.authorization.authorizeWrite(tenantId, principal);
    if (permission.isFail()) return Result.fail(permission.errorOrThrow());
    // Nested boundaries join their parent. Refuse rather than silently make an
    // import all-or-nothing when called by another application operation.
    if (TransactionContext.current() !== undefined) {
      return Result.fail(
        new SupplierImportError(
          'SUPPLIER_IMPORT_TRANSACTION_ACTIVE',
          'Run imports outside an existing transaction.',
        ),
      );
    }
    const parsed = await this.parser.parse(file);
    if (parsed.isFail()) return Result.fail(parsed.errorOrThrow());
    const sourceRows = parsed.valueOrThrow();
    if (sourceRows.length === 0 || sourceRows.length > SUPPLIER_IMPORT_MAX_ROWS) {
      return Result.fail(
        new SupplierImportError(
          'SUPPLIER_IMPORT_ROW_LIMIT',
          'Provide between 1 and 1,000 supplier rows.',
        ),
      );
    }
    // Finish all file parsing and boundary validation before the first write.
    const validated = [];
    for (const row of sourceRows) {
      validated.push({ rowNumber: row.rowNumber, outcome: await this.validator.validate(row) });
    }
    const seen = {
      code: new Map<string, number>(),
      identificationNumber: new Map<string, number>(),
      name: new Map<string, number>(),
    };
    const rows: SupplierImportRowResult[] = [];
    for (const { rowNumber, outcome } of validated) {
      if (outcome.isFail()) {
        rows.push({ rowNumber, status: 'invalid', reasons: outcome.errorOrThrow() });
        continue;
      }
      const input = outcome.valueOrThrow();
      const keys = canonicalKeys(input);
      if (keys.isFail()) {
        rows.push({ rowNumber, status: 'invalid', reasons: keys.errorOrThrow() });
        continue;
      }
      const entries = keys.valueOrThrow();
      const duplicates: SupplierImportReason[] = [];
      for (const [field, value] of entries) {
        const earlier = seen[field].get(value);
        if (earlier !== undefined)
          duplicates.push({
            field,
            duplicateOfRowNumber: earlier,
            code:
              field === 'name'
                ? 'SUPPLIER_NAME_CONFIRMATION_REQUIRED'
                : field === 'code'
                  ? 'SUPPLIER_CODE_DUPLICATE'
                  : 'SUPPLIER_IDENTIFICATION_DUPLICATE',
            message:
              field === 'name'
                ? `Name matches row ${earlier}; review and create manually with confirmation.`
                : `Value repeats row ${earlier}; use a unique ${field}.`,
          });
      }
      // Every valid occurrence reserves its keys, including skipped duplicates.
      for (const [field, value] of entries) {
        if (!seen[field].has(value)) seen[field].set(value, rowNumber);
      }
      if (duplicates.length > 0) {
        rows.push({ rowNumber, status: 'duplicate_in_file', reasons: duplicates });
        continue;
      }
      try {
        // This call owns exactly one row transaction, including its success audit.
        const created = await this.createSupplier.execute(
          new CreateSupplierCommand({
            code: input.code,
            name: input.name,
            identificationNumber: input.identificationNumber,
            contactInfo: input.contactInfo,
            principal,
            confirmDuplicate: false,
          }),
        );
        if (created.isFail()) {
          rows.push(failedRow(rowNumber, created.errorOrThrow()));
          continue;
        }
        const result = created.valueOrThrow();
        rows.push(
          result.status === 'created'
            ? {
                rowNumber,
                status: 'created',
                supplierId: result.supplier.id,
              }
            : {
                rowNumber,
                status: 'duplicate_existing',
                reasons: [
                  {
                    code: 'SUPPLIER_NAME_CONFIRMATION_REQUIRED',
                    field: 'name',
                    message:
                      'A supplier has this normalized name; review and create manually with confirmation.',
                  },
                ],
              },
        );
      } catch (error) {
        // The boundary has already rolled back the failed row. Never expose
        // driver/audit error messages, and keep processing independent rows.
        rows.push(
          error instanceof DomainError
            ? failedRow(rowNumber, error)
            : {
                rowNumber,
                status: 'invalid',
                reasons: [
                  {
                    code: 'SUPPLIER_IMPORT_ROW_FAILED',
                    message: 'Creation failed. Check the supplier list before retrying this row.',
                  },
                ],
              },
        );
      }
    }
    return Result.ok({
      summary: {
        total: rows.length,
        created: rows.filter((row) => row.status === 'created').length,
        invalid: rows.filter((row) => row.status === 'invalid').length,
        duplicateInFile: rows.filter((row) => row.status === 'duplicate_in_file').length,
        duplicateExisting: rows.filter((row) => row.status === 'duplicate_existing').length,
      },
      rows,
    });
  }
}

type CanonicalKey = readonly ['code' | 'name' | 'identificationNumber', string];

function canonicalKeys(
  input: CreateSupplierInput,
): Result<readonly CanonicalKey[], readonly SupplierImportReason[]> {
  const keys: CanonicalKey[] = [];
  const reasons: SupplierImportReason[] = [];
  for (const [field, convert] of [
    ['code', () => SupplierCode.from(input.code).value.toLowerCase()],
    [
      'identificationNumber',
      () =>
        input.identificationNumber === undefined
          ? undefined
          : SupplierIdentificationNumber.from(input.identificationNumber).value,
    ],
    ['name', () => normalizePersianSearch(SupplierName.from(input.name).value)],
  ] as const) {
    try {
      const value = convert();
      if (value !== undefined && value !== '') keys.push([field, value]);
      else if (field === 'name')
        reasons.push({
          field,
          code: 'SUPPLIER_IMPORT_INVALID_VALUE',
          message: 'Provide a name containing searchable characters.',
        });
    } catch (error) {
      if (!(error instanceof InvalidPrimitiveError)) throw error;
      reasons.push({
        field,
        code: 'SUPPLIER_IMPORT_INVALID_VALUE',
        message: `Provide a valid ${field}; identification numbers must contain digits only.`,
      });
    }
  }
  return reasons.length > 0 ? Result.fail(reasons) : Result.ok(keys);
}

function failedRow(rowNumber: number, error: DomainError): SupplierImportRowResult {
  const duplicate =
    error.code === 'SUPPLIER_CODE_DUPLICATE' || error.code === 'SUPPLIER_IDENTIFICATION_DUPLICATE';
  return {
    rowNumber,
    status: duplicate ? 'duplicate_existing' : 'invalid',
    reasons:
      error.details.length > 0
        ? error.details.map(({ field, code, message }) => ({ field, code, message }))
        : [{ code: error.code, message: error.message }],
  };
}
