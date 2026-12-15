import { describe, expect, it } from 'vitest';
import {
  SupplierCodeDuplicateError,
  SupplierIdentificationDuplicateError,
} from '../../src/modules/supplier/domain/errors/supplier.errors.js';
import { Revision } from '../../src/shared/persistence/revision.js';
import { aSupplier } from './supplier-fixture.js';
import { InMemorySupplierRepository } from './supplier-doubles.js';

describe('supplier in-memory persistence double', () => {
  it('matches insert/update duplicate errors and keeps tenants separate', async () => {
    const repository = new InMemorySupplierRepository();
    const first = aSupplier({ identificationNumber: '123' });
    const second = aSupplier({ code: 'SUP-002' });
    await repository.add(first);
    await repository.add(second);
    await repository.add(aSupplier({ tenantId: 'supplier-test-b', identificationNumber: '123' }));
    await expect(repository.add(aSupplier({ code: 'sup-001' }))).rejects.toBeInstanceOf(
      SupplierCodeDuplicateError,
    );
    await expect(
      repository.add(aSupplier({ code: 'SUP-003', identificationNumber: '123' })),
    ).rejects.toBeInstanceOf(SupplierIdentificationDuplicateError);
    await expect(
      repository.update(
        aSupplier({ ...second.snapshot(), identificationNumber: '123' }),
        Revision.initial(),
      ),
    ).rejects.toBeInstanceOf(SupplierIdentificationDuplicateError);
    expect(await repository.get('supplier-test-b', first.id)).toBeUndefined();
    expect(await repository.findByTenant('supplier-test-a')).toHaveLength(2);
  });
});
