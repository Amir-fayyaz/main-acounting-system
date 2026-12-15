import {
  Injectable,
  PayloadTooLargeException,
  type CallHandler,
  type ExecutionContext,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiErrorException } from '../../../../infrastructure/api/errors/api-error.exception.js';
import { SUPPLIER_IMPORT_MAX_BYTES } from '../../application/ports/supplier-import.port.js';
import { XLSX_MIME_TYPE } from '../../infrastructure/import/exceljs-supplier-import.parser.js';

export function importUploadError(
  status: number,
  code: string,
  message: string,
): ApiErrorException {
  return new ApiErrorException(status, code, 'validation', message);
}

@Injectable()
export class SupplierImportUploadInterceptor extends FileInterceptor('file', {
  limits: { fileSize: SUPPLIER_IMPORT_MAX_BYTES, files: 1, fields: 0, parts: 2 },
  fileFilter: (
    _request,
    file: { originalname: string; mimetype: string },
    callback: (error: Error | null, accept: boolean) => void,
  ) => {
    if (!/\.xlsx$/i.test(file.originalname) || file.mimetype !== XLSX_MIME_TYPE) {
      callback(
        importUploadError(
          415,
          'SUPPLIER_IMPORT_UNSUPPORTED_TYPE',
          'Upload an .xlsx file with the XLSX content type.',
        ),
        false,
      );
      return;
    }
    callback(null, true);
  },
}) {
  public override async intercept(context: ExecutionContext, next: CallHandler) {
    try {
      return await super.intercept(context, next);
    } catch (error) {
      if (error instanceof PayloadTooLargeException)
        throw importUploadError(
          413,
          'SUPPLIER_IMPORT_FILE_TOO_LARGE',
          'Upload a file no larger than 2 MiB.',
        );
      throw error;
    }
  }
}
