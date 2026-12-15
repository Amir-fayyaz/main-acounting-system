import { ApiProperty } from '@nestjs/swagger';
import { PaginationMetaDto } from '../../../../infrastructure/api/pagination/pagination.js';
import { ItemResponseDto } from './item-response.dto.js';

/**
 * The pagination envelope for item collections (INV-001.4; 13-api-conventions).
 */
export class PaginatedItemsDto {
  @ApiProperty({
    description: 'Array of items for the current page',
    type: () => [ItemResponseDto],
  })
  data!: ItemResponseDto[];

  @ApiProperty({
    description: 'Pagination metadata',
    type: () => PaginationMetaDto,
  })
  meta!: PaginationMetaDto;
}
