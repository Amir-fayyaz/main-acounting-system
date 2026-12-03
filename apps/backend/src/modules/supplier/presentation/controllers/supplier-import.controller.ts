import { Controller, HttpCode, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiForbiddenResponse,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Authorize } from '../../../../infrastructure/api/authorization/authorization-policy.js';
import { ApiErrorException } from '../../../../infrastructure/api/errors/api-error.exception.js';
import { ApiErrorResponseDto } from '../../../../infrastructure/api/errors/api-error.dto.js';
import {
  CurrentPrincipal,
  type AuthenticatedPrincipal,
} from '../../../../infrastructure/api/principal/current-principal.decorator.js';
import type { SupplierImportReport } from '../../application/ports/supplier-import.port.js';
import { ImportSuppliersUseCase } from '../../application/use-cases/import-suppliers.use-case.js';
import { SupplierImportReportDto } from '../dto/supplier-import-report.dto.js';
import {
  SupplierImportUploadInterceptor,
  importUploadError,
} from '../import/supplier-import-upload.interceptor.js';

@ApiTags('Suppliers')
@ApiBearerAuth()
@Controller('tenants/:tenantId/suppliers/import')
export class SupplierImportController {
  public constructor(private readonly importer: ImportSuppliersUseCase) {}

  @Post()
  @HttpCode(200)
  @Authorize({ permission: 'supplier.manage', tenantParam: 'tenantId' })
  @UseInterceptors(SupplierImportUploadInterceptor)
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      additionalProperties: false,
      properties: { file: { type: 'string', format: 'binary' } },
    },
  })
  @ApiOperation({
    summary: 'Import suppliers from XLSX',
    description:
      'Synchronous independent row transactions with atomic supplier and audit writes. Plain text cells; exact sample headers; one worksheet; at most 2 MiB compressed, 16 MiB expanded, 1,000 data rows within worksheet rows 2–1,001. Validate the complete structure before writes. Hard duplicates are row errors; name matches require manual confirmation. Never updates existing suppliers. Retrying a file reports earlier creations as duplicates; inspect suppliers before retrying operational failures.',
  })
  @ApiOkResponse({
    type: SupplierImportReportDto,
    description:
      'Complete ordered report with original worksheet row numbers. Counts include all nonblank data rows.',
  })
  @ApiUnauthorizedResponse({ type: ApiErrorResponseDto })
  @ApiForbiddenResponse({ type: ApiErrorResponseDto })
  @ApiResponse({
    status: 400,
    type: ApiErrorResponseDto,
    description: 'Invalid multipart upload or unexpected form fields.',
  })
  @ApiResponse({
    status: 413,
    type: ApiErrorResponseDto,
    description: 'SUPPLIER_IMPORT_FILE_TOO_LARGE',
  })
  @ApiResponse({
    status: 415,
    type: ApiErrorResponseDto,
    description: 'SUPPLIER_IMPORT_UNSUPPORTED_TYPE',
  })
  @ApiResponse({
    status: 422,
    type: ApiErrorResponseDto,
    description:
      'Invalid workbook, headers, row limit, expansion limit, or empty file. No supplier writes.',
  })
  public async import(
    @UploadedFile() file: { originalname: string; mimetype: string; buffer: Buffer } | undefined,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<SupplierImportReport> {
    if (file === undefined)
      throw importUploadError(
        422,
        'SUPPLIER_IMPORT_FILE_REQUIRED',
        'Attach one XLSX file in the file form field.',
      );
    const outcome = await this.importer.execute(
      { name: file.originalname, mimeType: file.mimetype, bytes: file.buffer },
      principal,
    );
    if (outcome.isFail()) {
      const error = outcome.errorOrThrow();
      if (!error.code.startsWith('SUPPLIER_IMPORT_')) throw error;
      const status =
        error.code === 'SUPPLIER_IMPORT_FILE_TOO_LARGE'
          ? 413
          : error.code === 'SUPPLIER_IMPORT_UNSUPPORTED_TYPE'
            ? 415
            : 422;
      throw new ApiErrorException(status, error.code, 'validation', error.message);
    }
    return outcome.valueOrThrow();
  }
}
