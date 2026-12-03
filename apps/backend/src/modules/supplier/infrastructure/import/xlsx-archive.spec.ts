import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { inspectXlsxArchive } from './xlsx-archive.js';

/** Minimal ZIP fixtures; this preflight never relies on a ZIP library's writer. */
function zip(
  entries: readonly (readonly [string, string])[],
  declaredSize?: number,
  extra = Buffer.alloc(0),
): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [name, xml] of entries) {
    const filename = Buffer.from(name);
    const input = Buffer.from(xml);
    const compressed = deflateRawSync(input);
    // Independent bitwise fixture checksum (production uses a lookup table).
    let crc = 0xffffffff;
    for (const byte of input) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declaredSize ?? input.length, 22);
    local.writeUInt16LE(filename.length, 26);
    local.writeUInt16LE(extra.length, 28);
    locals.push(local, filename, extra, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declaredSize ?? input.length, 24);
    central.writeUInt16LE(filename.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(offset, 42);
    directory.push(central, filename, extra);
    offset += local.length + filename.length + extra.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const base: readonly (readonly [string, string])[] = [
  [
    '[Content_Types].xml',
    '<Types><Override ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
  ],
  ['xl/workbook.xml', '<workbook/>'],
  ['xl/_rels/workbook.xml.rels', '<Relationships/>'],
];
const archive = (xml: string) => zip([...base, ['xl/worksheets/sheet1.xml', xml]]);

describe('XLSX archive preflight', () => {
  it('accepts bounded plain XML and rejects corrupt ZIP directories', () => {
    const valid = archive(
      '<worksheet><sheetData><row r="1"><c r="A1"/></row></sheetData></worksheet>',
    );
    expect(() => inspectXlsxArchive(valid)).not.toThrow();
    for (const bytes of [
      valid.subarray(0, valid.length - 1),
      Buffer.from('bad'),
      Buffer.alloc(0),
    ]) {
      expect(() => inspectXlsxArchive(bytes)).toThrow();
    }
    const commented = Buffer.concat([valid, Buffer.from('PK\x05\x06')]);
    commented.writeUInt16LE(4, valid.length - 2);
    expect(() => inspectXlsxArchive(commented)).toThrow();
  });

  it('bounds actual inflation even if the archive lies about expanded sizes', () => {
    expect(() =>
      inspectXlsxArchive(zip([['xl/sharedStrings.xml', 'A'.repeat(100000)]], 1)),
    ).toThrow();
  });

  it('rejects alternate Unicode ZIP paths, ZIP64 overrides, and checksum corruption', () => {
    const entries = [...base, ['xl/worksheets/sheet1.xml', '<worksheet/>']] as const;
    for (const extra of [Buffer.from([0x75, 0x70, 1, 0, 1]), Buffer.from([1, 0, 1, 0, 0])]) {
      expect(() => inspectXlsxArchive(zip(entries, undefined, extra))).toThrow();
    }
    const corrupt = zip(entries);
    const central = corrupt.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    corrupt.writeUInt32LE(0, central + 16);
    expect(() => inspectXlsxArchive(corrupt)).toThrow();
  });

  it('rejects entity/DTD, coordinate, row-count, formula, and XML depth attacks', () => {
    for (const xml of [
      '<!DOCTYPE worksheet [<!ENTITY bomb "boom">]><worksheet>&bomb;</worksheet>',
      '<worksheet><row r="1000000000"><c r="A1000000000"/></row></worksheet>',
      '<worksheet><row r="&#49;000000000"/></worksheet>',
      '<worksheet><row r="2"><c r="XFD2"/></row></worksheet>',
      '<worksheet><row r="2"><c r="A2"/><c r="A2"/></row></worksheet>',
      '<worksheet><row r="2"/><row r="2"/></worksheet>',
      '<worksheet><row r="2"><c r="A3"/></row></worksheet>',
      '<worksheet><row r="2"><c r="A2"><f>1+1</f></c></row></worksheet>',
      '<a>'.repeat(33) + '</a>'.repeat(33),
      '<worksheet><unclosed></worksheet>',
    ])
      expect(() => inspectXlsxArchive(archive(xml))).toThrow();
  });

  it('rejects ambiguous archives, macro/embedded parts, and external relationships', () => {
    for (const entries of [
      [
        ...base,
        ['xl/worksheets/sheet1.xml', '<worksheet/>'],
        ['xl/worksheets/sheet1.xml', '<worksheet/>'],
      ],
      [...base, ['xl/worksheets/sheet1.xml', '<worksheet/>'], ['xl/vbaProject.bin', 'macro']],
      [...base, ['xl/worksheets/sheet1.xml', '<worksheet/>'], ['../outside.xml', '<x/>']],
      [
        ...base,
        ['xl/worksheets/sheet1.xml', '<worksheet/>'],
        ['alias/xl/worksheets/sheet2.xml', '<worksheet><row r="1000000000"/></worksheet>'],
      ],
      [
        ...base,
        ['xl/worksheets/sheet1.xml', '<worksheet/>'],
        [
          'xl/worksheets/_rels/sheet1.xml.rels',
          '<Relationships><Relationship TargetMode="External" Target="http://localhost"/></Relationships>',
        ],
      ],
    ])
      expect(() => inspectXlsxArchive(zip(entries as [string, string][]))).toThrow();
  });
});
