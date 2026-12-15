import { ApiProperty } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../../infrastructure/api/pagination/pagination.js';

/** One system-defined unit of measure code. */
export class UnitOfMeasureDto {
  @ApiProperty({
    description: 'System unit of measure code',
    example: 'pack',
  })
  code!: string;
}

/**
 * Paginated list of the fixed system unit codes (INV-001.4).
 */
export class PaginatedUnitsDto {
  @ApiProperty({
    description: 'Array of system units of measure',
    type: () => [UnitOfMeasureDto],
  })
  data!: UnitOfMeasureDto[];

  @ApiProperty({
    description: 'Pagination metadata',
    type: () => PaginationMetaDto,
  })
  meta!: PaginationMetaDto;
}
