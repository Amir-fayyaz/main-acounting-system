import ExcelJS from 'exceljs';
import { SUPPLIER_IMPORT_HEADERS } from '../../src/modules/supplier/application/ports/supplier-import.port.js';

export async function supplierWorkbook(
  rows: readonly (readonly ExcelJS.CellValue[])[],
  configure?: (workbook: ExcelJS.Workbook) => void,
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Suppliers');
  sheet.addRow([...SUPPLIER_IMPORT_HEADERS]);
  for (const row of rows) sheet.addRow([...row]);
  configure?.(workbook);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}
