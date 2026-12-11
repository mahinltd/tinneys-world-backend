import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCsv, sanitizeCsvCell } from './csv';

test('escapes commas, quotes, newlines and neutralizes spreadsheet formula injection', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), '"\'=CMD(""calc"")"');
  assert.equal(sanitizeCsvCell('+1234'), "'+1234");
  assert.equal(sanitizeCsvCell('-500'), "'-500");
  assert.equal(sanitizeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(sanitizeCsvCell('Dhaka, Bangladesh'), '"Dhaka, Bangladesh"');
  assert.equal(sanitizeCsvCell('Hello "World"'), '"Hello ""World"""');
});

test('builds UTF-8 BOM CSV output with CRLF rows', () => {
  const csv = buildCsv(['OrderNo', 'Customer', 'Total'], [['TW-100', 'Tanvir, M.', 1250]]);
  assert.ok(csv.startsWith('\uFEFFOrderNo,Customer,Total\r\n'));
  assert.ok(csv.includes('TW-100,"Tanvir, M.",1250\r\n'));
});
