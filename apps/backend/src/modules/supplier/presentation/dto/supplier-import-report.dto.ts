import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class SupplierImportReasonDto {
  @ApiProperty({ example: 'SUPPLIER_CODE_DUPLICATE' }) code!: string;
  @ApiProperty({ example: 'Value repeats row 2; use a unique code.' }) message!: string;
  @ApiPropertyOptional({ example: 'code' }) field?: string;
  @ApiPropertyOptional({ example: 2 }) duplicateOfRowNumber?: number;
}

export class SupplierImportRowResultDto {
  @ApiProperty({ example: 3, minimum: 2 }) rowNumber!: number;
  @ApiProperty({ enum: ['created', 'invalid', 'duplicate_in_file', 'duplicate_existing'] })
  status!: string;
  @ApiPropertyOptional() supplierId?: string;
  @ApiPropertyOptional({ type: [SupplierImportReasonDto] }) reasons?: SupplierImportReasonDto[];
}

export class SupplierImportSummaryDto {
  @ApiProperty() total!: number;
  @ApiProperty() created!: number;
  @ApiProperty() invalid!: number;
  @ApiProperty() duplicateInFile!: number;
  @ApiProperty() duplicateExisting!: number;
}

export class SupplierImportReportDto {
  @ApiProperty({ type: SupplierImportSummaryDto }) summary!: SupplierImportSummaryDto;
  @ApiProperty({ type: [SupplierImportRowResultDto] }) rows!: SupplierImportRowResultDto[];
}
