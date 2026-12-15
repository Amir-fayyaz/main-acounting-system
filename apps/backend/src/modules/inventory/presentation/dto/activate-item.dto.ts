import { ApiProperty } from '@nestjs/swagger';
import { IsInt, Min } from 'class-validator';

/**
 * Request payload for reactivating an inactive item (INV-001.4; SHR-008).
 */
export class ActivateItemDto {
  @ApiProperty({
    description: 'The aggregate revision the client last read for optimistic concurrency',
    minimum: 1,
    example: 2,
  })
  @IsInt()
  @Min(1)
  expectedRevision!: number;
}
