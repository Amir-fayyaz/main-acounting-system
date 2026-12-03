import { DomainError } from '../../../shared/errors/domain-error.js';
import { ErrorCategory } from '../../../shared/errors/error-category.js';

export class SupplierImportError extends DomainError {
  public constructor(code: string, message: string) {
    super(code, message, { category: ErrorCategory.VALIDATION });
  }
}
