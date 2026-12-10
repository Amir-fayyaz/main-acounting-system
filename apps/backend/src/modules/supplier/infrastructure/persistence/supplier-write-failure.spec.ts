import { describe, expect, it } from 'vitest';
import { aSupplier } from '../../../../../test/support/supplier-fixture.js';
import {
  PersistenceError,
  PersistenceFailureKind,
} from '../../../../shared/persistence/persistence-error.js';
import {
  SupplierCodeDuplicateError,
  SupplierIdentificationDuplicateError,
} from '../../domain/errors/supplier.errors.js';
import { supplierWriteFailure } from './supplier-write-failure.js';

describe('supplier driver failure translation', () => {
  const supplier = aSupplier({ identificationNumber: '1234567890' });
  it.each([
    ['suppliers_tenant_code_unique', SupplierCodeDuplicateError, 'SUPPLIER_CODE_DUPLICATE'],
    [
      'suppliers_tenant_identification_unique',
      SupplierIdentificationDuplicateError,
      'SUPPLIER_IDENTIFICATION_DUPLICATE',
    ],
  ])('translates wrapped %s by class and code without disclosing SQL', (key, ErrorType, code) => {
    const error = {
      cause: {
        cause: {
          code: 'ER_DUP_ENTRY',
          sqlMessage: `Duplicate entry 'private driver payload' for key 'suppliers.${key}'`,
        },
      },
    };
    const translated = supplierWriteFailure(error, supplier, 'SupplierRepository.add');
    expect(translated).toBeInstanceOf(ErrorType);
    expect(translated).toMatchObject({ code });
    expect(JSON.stringify(translated)).not.toContain('private driver payload');
    expect(translated.cause).toBeUndefined();
  });

  it('does not mistake a constraint name inside the duplicate value for the reported key', () => {
    const translated = supplierWriteFailure(
      {
        code: 'ER_DUP_ENTRY',
        message: "Duplicate entry 'suppliers_tenant_code_unique' for key 'PRIMARY'",
      },
      supplier,
      'SupplierRepository.add',
    );
    expect(translated).toBeInstanceOf(PersistenceError);
    expect(translated).toMatchObject({ kind: PersistenceFailureKind.CONFLICT });
  });

  it('bounds cycles and deep wrappers and sanitizes unknown errors', () => {
    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    let deep: unknown = {
      code: 'ER_DUP_ENTRY',
      message: "Duplicate entry 'x' for key 'suppliers_tenant_code_unique'",
    };
    for (let i = 0; i < 5; i += 1) deep = { cause: deep };
    for (const error of [cycle, deep, new Error('SELECT secrets FROM credentials'), null]) {
      const translated = supplierWriteFailure(error, supplier, 'SupplierRepository.add');
      expect(translated).toMatchObject({ kind: PersistenceFailureKind.UNKNOWN });
      expect(translated.cause).toBeUndefined();
    }
  });
});
