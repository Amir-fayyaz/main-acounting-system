import ExcelJS from 'exceljs';
import { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import {
  SUPPLIER_IMPORT_HEADERS,
  SUPPLIER_IMPORT_MAX_BYTES,
  SUPPLIER_IMPORT_MAX_ROWS,
  type SupplierImportFile,
  type SupplierImportParser,
  type SupplierImportRow,
} from '../../application/ports/supplier-import.port.js';
import { SupplierImportError } from '../../application/supplier-import.error.js';
import { inspectXlsxArchive } from './xlsx-archive.js';

export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export class ExcelJsSupplierImportParser implements SupplierImportParser {
  public async parse(
    file: SupplierImportFile,
  ): Promise<Result<readonly SupplierImportRow[], DomainError>> {
    if (file.bytes.byteLength > SUPPLIER_IMPORT_MAX_BYTES)
      return Result.fail(
        new SupplierImportError(
          'SUPPLIER_IMPORT_FILE_TOO_LARGE',
          'Upload a file no larger than 2 MiB.',
        ),
      );
    if (!/\.xlsx$/i.test(file.name) || file.mimeType !== XLSX_MIME_TYPE)
      return Result.fail(
        new SupplierImportError(
          'SUPPLIER_IMPORT_UNSUPPORTED_TYPE',
          'Upload an .xlsx file with the XLSX content type.',
        ),
      );
    try {
      const bytes = Buffer.from(file.bytes);
      inspectXlsxArchive(bytes);
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(Uint8Array.from(bytes).buffer, {
        ignoreNodes: [
          'dimension',
          'cols',
          'sheetViews',
          'conditionalFormatting',
          'dataValidations',
          'extLst',
        ],
      });
      if (workbook.worksheets.length !== 1)
        return Result.fail(
          new SupplierImportError(
            'SUPPLIER_IMPORT_INVALID_LAYOUT',
            'Provide exactly one worksheet.',
          ),
        );
      const sheet = workbook.worksheets[0]!;
      if (sheet.rowCount > SUPPLIER_IMPORT_MAX_ROWS + 1)
        return Result.fail(
          new SupplierImportError('SUPPLIER_IMPORT_ROW_LIMIT', 'Provide at most 1,000 data rows.'),
        );
      if (
        sheet.columnCount !== SUPPLIER_IMPORT_HEADERS.length ||
        SUPPLIER_IMPORT_HEADERS.some(
          (header, index) => sheet.getRow(1).getCell(index + 1).value !== header,
        )
      )
        return Result.fail(
          new SupplierImportError(
            'SUPPLIER_IMPORT_INVALID_LAYOUT',
            `Use these exact headers: ${SUPPLIER_IMPORT_HEADERS.join(', ')}.`,
          ),
        );
      const rows: SupplierImportRow[] = [];
      sheet.eachRow((row, rowNumber) => {
        if (rowNumber === 1) return;
        const cells = SUPPLIER_IMPORT_HEADERS.map((_, index) => row.getCell(index + 1).value);
        if (cells.some((cell) => cell !== null && cell !== undefined && cell !== ''))
          rows.push({ rowNumber, cells });
      });
      if (rows.length === 0)
        return Result.fail(
          new SupplierImportError(
            'SUPPLIER_IMPORT_EMPTY_FILE',
            'Add at least one supplier data row below the headers.',
          ),
        );
      return Result.ok(rows);
    } catch (error) {
      return Result.fail(
        error instanceof DomainError
          ? error
          : new SupplierImportError(
              'SUPPLIER_IMPORT_INVALID_WORKBOOK',
              'Workbook cannot be read. Save a plain, unencrypted XLSX file using the sample.',
            ),
      );
    }
  }
}
