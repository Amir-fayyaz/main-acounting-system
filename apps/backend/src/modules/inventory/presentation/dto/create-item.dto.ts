import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsNotEmpty, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

import { ITEM_UNITS } from '../../domain/value-objects/unit-of-measure.js';

/**
 * Request payload for creating an item (INV-001.4; 13-api-conventions).
 *
 * Tenant identity comes from the route and the verified membership only; a
 * `tenantId` in the body is rejected by the global validation whitelist.
 *
 * `unit` is intentionally validated as text at the boundary rather than with
 * `@IsIn`: an unknown unit must reach the domain and keep its own stable code
 * `ITEM_UNIT_INVALID` (400) instead of becoming a generic validation failure.
 */
export class CreateItemDto {
  @ApiProperty({
    description: 'Unique item code within the company tenant',
    example: 'ITM-001',
    maxLength: 50,
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(50)
  code!: string;

  @ApiProperty({
    description: 'Item display name',
    example: 'کاغذ A4',
    maxLength: 200,
  })
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @ApiProperty({
    description: 'Unit of measure code from the system unit list',
    enum: ITEM_UNITS,
    example: 'pack',
  })
  @IsString()
  @IsNotEmpty()
  unit!: string;

  @ApiPropertyOptional({
    description: 'Optional barcode, unique within the tenant when present',
    example: '6260100123456',
    maxLength: 100,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  barcode?: string | null;

  @ApiPropertyOptional({
    description: 'Optional free-text description',
    example: 'کاغذ تحریر ۸۰ گرمی',
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Confirmation flag to proceed when another item has the same normalized name',
    example: false,
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  confirmDuplicate?: boolean;
}
