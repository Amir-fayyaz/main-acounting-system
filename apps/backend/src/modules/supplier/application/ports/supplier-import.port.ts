import type { DomainError } from '../../../../shared/errors/domain-error.js';
import type { Result } from '../../../../shared/errors/result.js';
import type { CreateSupplierInput } from '../commands/supplier.commands.js';

export const SUPPLIER_IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const SUPPLIER_IMPORT_MAX_ROWS = 1000;
export const SUPPLIER_IMPORT_HEADERS = [
  'code',
  'name',
  'identificationNumber',
  'phone',
  'email',
  'address',
  'postalCode',
] as const;

export interface SupplierImportFile {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

export interface SupplierImportRow {
  readonly rowNumber: number;
  readonly cells: readonly unknown[];
}

export interface SupplierImportReason {
  readonly code: string;
  readonly message: string;
  readonly field?: string;
  readonly duplicateOfRowNumber?: number;
}

export interface SupplierImportParser {
  parse(file: SupplierImportFile): Promise<Result<readonly SupplierImportRow[], DomainError>>;
}

/** Implemented at the API boundary using the same DTO as manual creation. */
export interface SupplierImportValidator {
  validate(
    row: SupplierImportRow,
  ): Promise<Result<CreateSupplierInput, readonly SupplierImportReason[]>>;
}

export type SupplierImportRowResult =
  | { readonly rowNumber: number; readonly status: 'created'; readonly supplierId: string }
  | {
      readonly rowNumber: number;
      readonly status: 'invalid' | 'duplicate_in_file' | 'duplicate_existing';
      readonly reasons: readonly SupplierImportReason[];
    };

export interface SupplierImportReport {
  readonly summary: {
    readonly total: number;
    readonly created: number;
    readonly invalid: number;
    readonly duplicateInFile: number;
    readonly duplicateExisting: number;
  };
  readonly rows: readonly SupplierImportRowResult[];
}
