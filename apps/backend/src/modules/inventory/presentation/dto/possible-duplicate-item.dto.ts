import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { PossibleDuplicateItemView } from '../../application/views/item.view.js';

/**
 * Summary of an existing item that matched a candidate's normalized name.
 */
export class PossibleDuplicateItemDto {
  @ApiProperty({
    description: 'Existing item unique identity (UUID)',
    example: '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70',
  })
  id!: string;

  @ApiProperty({
    description: 'Existing item code',
    example: 'ITM-001',
  })
  code!: string;

  @ApiProperty({
    description: 'Existing item display name',
    example: 'کاغذ A4',
  })
  name!: string;

  @ApiProperty({
    description: 'Normalized name matching the candidate',
    example: 'کاغذ a4',
  })
  normalizedName!: string;

  @ApiPropertyOptional({
    description: 'Existing item barcode, when present',
    example: '6260100123456',
    nullable: true,
  })
  barcode!: string | null;
}

/**
 * Response payload returned when a possible duplicate name is detected
 * (HTTP 200). This is an explicit review shape, not an error contract, and is
 * distinguishable from a duplicate code/barcode conflict (HTTP 409).
 */
export class PossibleDuplicatesResponseDto {
  @ApiProperty({
    description: 'Status indicator distinguishing from the created response',
    example: 'possible_duplicates',
  })
  status!: 'possible_duplicates';

  @ApiProperty({
    description: 'Existing items with a matching normalized name',
    type: () => [PossibleDuplicateItemDto],
  })
  duplicates!: PossibleDuplicateItemDto[];
}

/** Maps an application duplicate candidate view to the presentation DTO. */
export function toPossibleDuplicateDto(view: PossibleDuplicateItemView): PossibleDuplicateItemDto {
  return {
    id: view.id,
    code: view.code,
    name: view.name,
    normalizedName: view.normalizedName,
    barcode: view.barcode ?? null,
  };
}
