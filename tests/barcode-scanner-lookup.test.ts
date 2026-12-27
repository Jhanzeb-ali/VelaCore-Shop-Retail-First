import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { findProductByScannedCode, normalizeScannedCode } from '../src/lib/barcode.ts';

describe('POS Barcode Normalization & Product Lookup', () => {
  const sampleCatalog = [
    { id: 1, sku: 'MILK-1L-PK', barcode: '8961014251013' },
    { id: 2, sku: 'SOAP-01', barcode: '012345678905' },
    { id: 3, sku: 'LACE-ORG-01', barcode: null },
  ];

  it('strips whitespace and control characters from scanned payloads', () => {
    assert.equal(normalizeScannedCode('  8961014251013\r\n'), '8961014251013');
    assert.equal(normalizeScannedCode('\x02MILK-1L-PK\x03'), 'MILK-1L-PK');
    assert.equal(normalizeScannedCode('   '), '');
  });

  it('matches exact barcode, case-insensitive SKU, and UPC-A/EAN-13 leading-zero equivalents', () => {
    assert.equal(findProductByScannedCode(sampleCatalog, '8961014251013')?.id, 1);
    assert.equal(findProductByScannedCode(sampleCatalog, '  8961014251013\n')?.id, 1);
    assert.equal(findProductByScannedCode(sampleCatalog, 'milk-1l-pk')?.id, 1);
    assert.equal(findProductByScannedCode(sampleCatalog, 'lace-org-01')?.id, 3);
    // 13-digit EAN-13 representation of 12-digit UPC-A "012345678905"
    assert.equal(findProductByScannedCode(sampleCatalog, '0012345678905')?.id, 2);
    // Unpadded UPC-A representation
    assert.equal(findProductByScannedCode(sampleCatalog, '12345678905')?.id, 2);
  });

  it('returns null when code is empty or unmatched', () => {
    assert.equal(findProductByScannedCode(sampleCatalog, ''), null);
    assert.equal(findProductByScannedCode(sampleCatalog, '9999999999999'), null);
  });
});
