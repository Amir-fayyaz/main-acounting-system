import { plainToInstance } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import { Result } from '../../../../shared/errors/result.js';
import type { CreateSupplierInput } from '../../application/commands/supplier.commands.js';
import type {
  SupplierImportReason,
  SupplierImportRow,
  SupplierImportValidator,
} from '../../application/ports/supplier-import.port.js';
import { SUPPLIER_IMPORT_HEADERS } from '../../application/ports/supplier-import.port.js';
import { CreateSupplierDto } from '../dto/create-supplier.dto.js';

export class ManualSupplierImportValidator implements SupplierImportValidator {
  public async validate(
    row: SupplierImportRow,
  ): Promise<Result<CreateSupplierInput, readonly SupplierImportReason[]>> {
    const reasons: SupplierImportReason[] = [];
    for (const [index, value] of row.cells.entries()) {
      if (value !== null && value !== undefined && typeof value !== 'string') {
        reasons.push({
          field: SUPPLIER_IMPORT_HEADERS[index],
          code: 'SUPPLIER_IMPORT_TEXT_REQUIRED',
          message: 'Format this cell as text to preserve its value and leading zeroes.',
        });
      }
    }
    if (reasons.length > 0) return Result.fail(reasons);
    const text = (index: number): string | undefined => {
      const value = row.cells[index];
      return typeof value === 'string' && value.trim() !== '' ? value : undefined;
    };
    const dto = plainToInstance(CreateSupplierDto, {
      code: text(0),
      name: text(1),
      identificationNumber: text(2),
      contactInfo: { phone: text(3), email: text(4), address: text(5), postalCode: text(6) },
    });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    const flatten = (items: ValidationError[], prefix = ''): void => {
      for (const item of items) {
        const field = prefix + item.property;
        for (const [constraint, message] of Object.entries(item.constraints ?? {})) {
          reasons.push({
            field,
            code: `SUPPLIER_IMPORT_${constraint.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}`,
            message,
          });
        }
        flatten(item.children ?? [], `${field}.`);
      }
    };
    flatten(errors);
    return reasons.length > 0 ? Result.fail(reasons) : Result.ok(dto);
  }
}
