import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// ExcelJS is owned by the backend, not by the root documentation workspace.
const require = createRequire(new URL('../../apps/backend/package.json', import.meta.url));
const ExcelJS = require('exceljs');
const workbook = new ExcelJS.Workbook();
const sheet = workbook.addWorksheet('Suppliers');
sheet.addRow(['code', 'name', 'identificationNumber', 'phone', 'email', 'address', 'postalCode']);
sheet.addRow([
  'SUP-001',
  'شرکت نمونه پارس',
  '00123456789',
  '02188776655',
  'pars@example.com',
  'تهران',
  '0011223344',
]);
sheet.addRow(['SUP-002', 'بازرگانی نمونه البرز']);
sheet.columns.forEach((column) => {
  column.numFmt = '@';
  column.width = 24;
});
sheet.getRow(1).font = { bold: true };
sheet.views = [{ state: 'frozen', ySplit: 1, rightToLeft: true }];
await workbook.xlsx.writeFile(fileURLToPath(new URL('./supplier-import.xlsx', import.meta.url)));
