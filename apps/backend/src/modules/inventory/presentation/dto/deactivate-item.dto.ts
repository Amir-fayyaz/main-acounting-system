import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

/**
 * Request payload for deactivating an active item (INV-001.4; SHR-008).
 */
export class DeactivateItemDto {
  @ApiProperty({
    description: 'The aggregate revision the client last read for optimistic concurrency',
    minimum: 1,
    example: 1,
  })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
}
