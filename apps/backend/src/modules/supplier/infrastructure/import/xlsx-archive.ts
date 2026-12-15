import { inflateRawSync } from 'node:zlib';
import { SaxesParser } from 'saxes';
import { SupplierImportError } from '../../application/supplier-import.error.js';
import { SUPPLIER_IMPORT_MAX_ROWS } from '../../application/ports/supplier-import.port.js';

const MAX_EXPANDED_BYTES = 16 * 1024 * 1024;
const MAX_ENTRIES = 64;
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  let value = byte;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
// ExcelJS uses unanchored path patterns for some parts. Only canonical paths
// may reach it, so an alias cannot evade worksheet preflight.
const ALLOWED_PART =
  /^(?:\[Content_Types\]\.xml|_rels\/\.rels|docProps\/(?:app|core)\.xml|xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|theme\/theme\d+\.xml|worksheets\/sheet\d+\.xml|worksheets\/_rels\/sheet\d+\.xml\.rels))$/;
const ALLOWED_DIRECTORY =
  /^(?:_rels|docProps|xl|xl\/_rels|xl\/theme|xl\/worksheets|xl\/worksheets\/_rels)\/$/;

/** Inspect the same central-directory entries ExcelJS/JSZip will consume.
 * Inflate with a hard output cap before handing any XML to the workbook parser.
 * No archive entry is ever written to disk. ZIP64/encryption are unsupported.
 */
export function inspectXlsxArchive(buffer: Buffer): void {
  const invalid = () =>
    new SupplierImportError(
      'SUPPLIER_IMPORT_INVALID_WORKBOOK',
      'Provide a valid, unencrypted, single-sheet XLSX workbook using the sample layout.',
    );
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw invalid();
  // A comment can contain a second end signature and make ZIP readers disagree
  // about the directory. Plain XLSX uploads need no archive comments/trailers.
  const end = buffer.length - 22;
  if (
    buffer.readUInt32LE(end) !== 0x06054b50 ||
    buffer.readUInt16LE(end + 20) !== 0 ||
    buffer.readUInt32LE(end + 4) !== 0
  )
    throw invalid();
  const count = buffer.readUInt16LE(end + 10);
  let cursor = buffer.readUInt32LE(end + 16);
  const directoryEnd = cursor + buffer.readUInt32LE(end + 12);
  if (
    count === 0 ||
    count > MAX_ENTRIES ||
    buffer.readUInt16LE(end + 8) !== count ||
    directoryEnd !== end
  )
    throw invalid();
  const names = new Set<string>();
  let expanded = 0;
  let worksheets = 0;
  for (let index = 0; index < count; index++) {
    if (cursor + 46 > directoryEnd || buffer.readUInt32LE(cursor) !== 0x02014b50) throw invalid();
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressed = buffer.readUInt32LE(cursor + 20);
    const size = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const next =
      cursor +
      46 +
      nameLength +
      buffer.readUInt16LE(cursor + 30) +
      buffer.readUInt16LE(cursor + 32);
    if (
      next > directoryEnd ||
      flags & 0x41 ||
      (method !== 0 && method !== 8) ||
      size === 0xffffffff ||
      compressed === 0xffffffff
    )
      throw invalid();
    const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength);
    if ((!ALLOWED_PART.test(name) && !ALLOWED_DIRECTORY.test(name)) || names.has(name))
      throw invalid();
    names.add(name);
    inspectExtraFields(buffer, cursor + 46 + nameLength, buffer.readUInt16LE(cursor + 30));
    if (expanded + size > MAX_EXPANDED_BYTES)
      throw new SupplierImportError(
        'SUPPLIER_IMPORT_EXPANSION_LIMIT',
        'Workbook expands beyond 16 MiB. Remove formatting and unused content.',
      );
    const local = buffer.readUInt32LE(cursor + 42);
    if (local + 30 > directoryEnd || buffer.readUInt32LE(local) !== 0x04034b50) throw invalid();
    const localNameLength = buffer.readUInt16LE(local + 26);
    const start = local + 30 + localNameLength + buffer.readUInt16LE(local + 28);
    if (
      start + compressed > buffer.readUInt32LE(end + 16) ||
      buffer.toString('utf8', local + 30, local + 30 + localNameLength) !== name ||
      buffer.readUInt16LE(local + 8) !== method
    )
      throw invalid();
    const compressedData = buffer.subarray(start, start + compressed);
    inspectExtraFields(buffer, local + 30 + localNameLength, buffer.readUInt16LE(local + 28));
    let data: Buffer;
    try {
      data =
        method === 0
          ? compressedData
          : inflateRawSync(compressedData, {
              maxOutputLength: Math.max(1, Math.min(size, MAX_EXPANDED_BYTES - expanded)),
            });
    } catch {
      throw invalid();
    }
    let crc = 0xffffffff;
    for (const byte of data) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff]!;
    if (data.length !== size || (crc ^ 0xffffffff) >>> 0 !== buffer.readUInt32LE(cursor + 16))
      throw invalid();
    expanded += data.length;
    if (name.endsWith('.xml') || name.endsWith('.rels')) {
      const sheet = /^xl\/worksheets\/sheet\d+\.xml$/.test(name);
      if (sheet) worksheets++;
      inspectXml(data.toString('utf8'), sheet);
      if (
        name === '[Content_Types].xml' &&
        !data.includes(
          Buffer.from('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'),
        )
      )
        throw invalid();
    } else if (!name.endsWith('/')) throw invalid();
    cursor = next;
  }
  if (
    cursor !== directoryEnd ||
    worksheets !== 1 ||
    !names.has('[Content_Types].xml') ||
    !names.has('xl/workbook.xml') ||
    !names.has('xl/_rels/workbook.xml.rels')
  )
    throw invalid();
}

function inspectExtraFields(buffer: Buffer, start: number, length: number): void {
  const end = start + length;
  let cursor = start;
  while (cursor < end) {
    if (cursor + 4 > end)
      throw new SupplierImportError(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'Invalid ZIP metadata. Save a new XLSX file.',
      );
    const type = buffer.readUInt16LE(cursor);
    const size = buffer.readUInt16LE(cursor + 2);
    // ZIP64 changes sizes/offsets; Unicode path fields change the name JSZip
    // consumes. Neither may override the values that were preflighted.
    if (type === 0x0001 || type === 0x7075 || cursor + 4 + size > end)
      throw new SupplierImportError(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'ZIP64 and alternate ZIP paths are not supported. Save a plain XLSX file.',
      );
    cursor += 4 + size;
  }
}

function inspectXml(xml: string, worksheet: boolean): void {
  const refuse = (code: string, message: string): never => {
    throw new SupplierImportError(code, message);
  };
  const parser = new SaxesParser({ xmlns: false });
  let nodes = 0;
  let depth = 0;
  let lastRow = 0;
  let rowNumber = 0;
  const cells = new Set<string>();
  parser.on('doctype', () =>
    refuse('SUPPLIER_IMPORT_INVALID_WORKBOOK', 'XML document types and entities are not allowed.'),
  );
  parser.on('opentag', (tag) => {
    if (++nodes > 100000 || ++depth > 32)
      refuse(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'Workbook XML is too complex. Use the plain sample layout.',
      );
    const name = tag.name.split(':').pop();
    if (name === 'sheet') {
      const id = Number(tag.attributes.sheetId);
      if (!Number.isInteger(id) || id < 1 || id > MAX_ENTRIES)
        refuse(
          'SUPPLIER_IMPORT_INVALID_WORKBOOK',
          'Invalid worksheet identity. Copy the data into the sample workbook.',
        );
    }
    if (name === 'Relationship' && tag.attributes.TargetMode === 'External')
      refuse(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'External workbook relationships are not allowed.',
      );
    if (name === 'definedName')
      refuse(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'Defined names are not supported. Use the plain sample layout.',
      );
    if (!worksheet) return;
    if (name === 'f' || name === 'mergeCell' || name === 'hyperlink')
      refuse(
        'SUPPLIER_IMPORT_INVALID_WORKBOOK',
        'Formulas, merged cells and hyperlinks are not allowed. Paste plain text values.',
      );
    if (name === 'row') {
      const value = String(tag.attributes.r ?? '');
      rowNumber = Number(value);
      if (
        !/^\d+$/.test(value) ||
        rowNumber < 1 ||
        rowNumber <= lastRow ||
        rowNumber > SUPPLIER_IMPORT_MAX_ROWS + 1
      )
        refuse('SUPPLIER_IMPORT_ROW_LIMIT', 'Use sequential worksheet rows within rows 1–1,001.');
      lastRow = rowNumber;
    }
    if (name === 'c') {
      const ref = String(tag.attributes.r ?? '');
      if (!/^[A-G][1-9]\d{0,3}$/.test(ref) || Number(ref.slice(1)) !== rowNumber || cells.has(ref))
        refuse(
          'SUPPLIER_IMPORT_INVALID_LAYOUT',
          'Use only columns A–G and unique cells within their worksheet row.',
        );
      cells.add(ref);
    }
    if (name === 'col') {
      const min = Number(tag.attributes.min);
      const max = Number(tag.attributes.max);
      if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max < min || max > 16384)
        refuse('SUPPLIER_IMPORT_INVALID_LAYOUT', 'Invalid worksheet column range.');
    }
  });
  parser.on('closetag', () => {
    depth--;
  });
  parser.write(xml).close();
}
