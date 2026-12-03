import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { supplierWorkbook } from '../../../../../test/support/supplier-import-workbook.js';
import { ExcelJsSupplierImportParser, XLSX_MIME_TYPE } from './exceljs-supplier-import.parser.js';

describe('supplier XLSX parser', () => {
  const parser = new ExcelJsSupplierImportParser();
  const parse = (bytes: Uint8Array, name = 'suppliers.xlsx', mimeType = XLSX_MIME_TYPE) =>
    parser.parse({ name, mimeType, bytes });

  it('imports the documented sample workbook with the canonical headers', async () => {
    const sample = await readFile(
      new URL('../../../../../../../docs/samples/supplier-import.xlsx', import.meta.url),
    );
    expect((await parse(sample)).valueOrThrow()).toHaveLength(2);
  });

  it('reads exact text and original row numbers, including gaps', async () => {
    const outcome = await parse(
      await supplierWorkbook([
        ['001', 'شرکت یک', '۰۰۱۲', '0210000', null, null, '001122'],
        [],
        ['002', 'شرکت دو'],
      ]),
    );
    expect(outcome.valueOrThrow()).toEqual([
      { rowNumber: 2, cells: ['001', 'شرکت یک', '۰۰۱۲', '0210000', null, null, '001122'] },
      { rowNumber: 4, cells: ['002', 'شرکت دو', null, null, null, null, null] },
    ]);
  });

  it('rejects size/type before attempting archive parsing', async () => {
    expect((await parse(new Uint8Array(2 * 1024 * 1024 + 1))).errorOrThrow().code).toBe(
      'SUPPLIER_IMPORT_FILE_TOO_LARGE',
    );
    for (const [name, mime] of [
      ['x.csv', XLSX_MIME_TYPE],
      ['x.xlsx', 'text/csv'],
      ['x.xls', 'application/vnd.ms-excel'],
    ]) {
      expect((await parse(new Uint8Array(), name, mime)).errorOrThrow().code).toBe(
        'SUPPLIER_IMPORT_UNSUPPORTED_TYPE',
      );
    }
  });

  it('rejects corrupt files and header-only workbooks', async () => {
    expect((await parse(Buffer.from('not a zip'))).errorOrThrow().code).toBe(
      'SUPPLIER_IMPORT_INVALID_WORKBOOK',
    );
    expect((await parse(await supplierWorkbook([]))).errorOrThrow().code).toBe(
      'SUPPLIER_IMPORT_EMPTY_FILE',
    );
  });

  it('rejects every malformed layout before returning rows', async () => {
    for (const configure of [
      (book: import('exceljs').Workbook) => {
        book.addWorksheet('Second');
      },
      (book: import('exceljs').Workbook) => {
        book.worksheets[0]!.getCell('A1').value = 'tenantId';
      },
      (book: import('exceljs').Workbook) => {
        book.worksheets[0]!.getCell('H2').value = 'tenant';
      },
      (book: import('exceljs').Workbook) => {
        book.worksheets[0]!.getCell('B3').value = { formula: '1+1', result: 2 };
      },
      (book: import('exceljs').Workbook) => {
        book.worksheets[0]!.mergeCells('A3:B3');
      },
    ]) {
      expect(
        (await parse(await supplierWorkbook([['one', 'First valid']], configure))).isFail(),
      ).toBe(true);
    }
  });

  it('accepts the row limit and rejects one extra row', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => [`C${index}`, `Supplier ${index}`]);
    expect((await parse(await supplierWorkbook(rows))).valueOrThrow()).toHaveLength(1000);
    expect(
      (await parse(await supplierWorkbook([...rows, ['EXTRA', 'Extra']]))).errorOrThrow().code,
    ).toBe('SUPPLIER_IMPORT_ROW_LIMIT');
  });

  it('rejects excessive expanded bytes even in a small compressed upload', async () => {
    const rows = Array.from({ length: 600 }, (_, index) => [
      `C${index}`,
      `${index}${'A'.repeat(30000)}`,
    ]);
    const bytes = await supplierWorkbook(rows);
    expect(bytes.length).toBeLessThan(2 * 1024 * 1024);
    expect((await parse(bytes)).errorOrThrow().code).toBe('SUPPLIER_IMPORT_EXPANSION_LIMIT');
  });
});
