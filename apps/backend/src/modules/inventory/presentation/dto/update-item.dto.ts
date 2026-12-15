import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Request payload for updating an item (INV-001.4; SHR-008; 13-api-conventions).
 *
 * Only `name`, `description` and `barcode` are mutable. `unit` is accepted by
 * the DTO only so an attempted change can be refused by the application with
 * the stable `ITEM_UNIT_IMMUTABLE` (422) code rather than an unknown-property
 * validation error.
 */
export class UpdateItemDto {
  @ApiProperty({
    description: 'The aggregate revision the client last read',
    minimum: 1,
    example: 1,
  })
  @IsInt()
  @Min(1)
  expectedRevision!: number;

  @ApiPropertyOptional({
    description: 'Updated item display name',
    example: 'کاغذ A4 تحریر',
    maxLength: 200,
  })
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @ApiPropertyOptional({
    description: 'Updated description (set to null to clear)',
    example: 'کاغذ تحریر ۸۰ گرمی',
    maxLength: 2000,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({
    description: 'Updated barcode (set to null to clear), unique within the tenant',
    example: '6260100999999',
    maxLength: 100,
    nullable: true,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(100)
  barcode?: string | null;

  @ApiPropertyOptional({
    description:
      'The unit is immutable after creation; sending a different unit is refused with ' +
      'ITEM_UNIT_IMMUTABLE (422)',
    example: 'pack',
  })
  @IsOptional()
  @IsString()
  unit?: string;
}
