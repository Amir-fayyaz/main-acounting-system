import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString } from 'class-validator';

import { PaginationQueryDto } from '../../../../infrastructure/api/pagination/pagination-query.dto.js';

/**
 * Query parameters for listing and searching items (INV-001.4; 13-api-conventions).
 *
 * Inherits `page` and `limit` (defaults 1 and 20, max 100). `status=all` means
 * no status filter.
 */
export class ListItemsQueryDto extends PaginationQueryDto {
  @ApiPropertyOptional({
    description: 'Filter items by status (active, inactive, or all)',
    enum: ['active', 'inactive', 'all'],
    example: 'active',
  })
  @IsOptional()
  @IsIn(['active', 'inactive', 'all'])
  status?: 'active' | 'inactive' | 'all';

  @ApiPropertyOptional({
    description:
      'Search text matched against the normalized Persian name (letter, digit and spacing variants).',
    example: 'کاغذ a4',
  })
  @IsOptional()
  @IsString()
  search?: string;
}
