import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import type { ItemView } from '../../application/views/item.view.js';

/**
 * Standard response representation of an item (INV-001.4; 13-api-conventions).
 */
export class ItemResponseDto {
  @ApiProperty({
    description: 'Unique item identifier (UUID)',
    example: '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70',
  })
  id!: string;

  @ApiProperty({
    description: 'Unique item code within the tenant',
    example: 'ITM-001',
  })
  code!: string;

  @ApiProperty({
    description: 'Item display name',
    example: 'کاغذ A4',
  })
  name!: string;

  @ApiProperty({
    description: 'Normalized name used for duplicate detection and search',
    example: 'کاغذ a4',
  })
  normalizedName!: string;

  @ApiProperty({
    description: 'Unit of measure code from the system list',
    example: 'pack',
  })
  unit!: string;

  @ApiPropertyOptional({
    description: 'Optional barcode',
    example: '6260100123456',
    nullable: true,
  })
  barcode!: string | null;

  @ApiPropertyOptional({
    description: 'Optional description',
    example: 'کاغذ تحریر ۸۰ گرمی',
    nullable: true,
  })
  description!: string | null;

  @ApiProperty({
    description: 'Lifecycle status of the item',
    enum: ['active', 'inactive'],
    example: 'active',
  })
  status!: 'active' | 'inactive';

  @ApiProperty({
    description: 'Aggregate revision for optimistic concurrency control',
    example: 1,
  })
  revision!: number;

  @ApiProperty({
    description: 'ISO-8601 creation timestamp in UTC',
    example: '2026-11-01T09:30:00.000Z',
  })
  createdAt!: string;

  @ApiProperty({
    description: 'ISO-8601 last update timestamp in UTC',
    example: '2026-11-01T09:30:00.000Z',
  })
  updatedAt!: string;
}

/** Maps an item application view to the HTTP presentation DTO. */
export function toItemResponse(view: ItemView): ItemResponseDto {
  return {
    id: view.id,
    code: view.code,
    name: view.name,
    normalizedName: view.normalizedName,
    unit: view.unit,
    barcode: view.barcode ?? null,
    description: view.description ?? null,
    status: view.status,
    revision: view.revision,
    createdAt: view.createdAt,
    updatedAt: view.updatedAt,
  };
}
