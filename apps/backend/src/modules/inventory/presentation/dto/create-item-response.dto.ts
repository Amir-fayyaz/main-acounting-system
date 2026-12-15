import { ApiProperty } from '@nestjs/swagger';
import { ItemResponseDto } from './item-response.dto.js';

/**
 * Successful response returned when an item is created (HTTP 201).
 */
export class CreateItemSuccessResponseDto {
  @ApiProperty({
    description: 'Creation status indicator',
    example: 'created',
  })
  status!: 'created';

  @ApiProperty({
    description: 'The newly created item representation',
    type: () => ItemResponseDto,
  })
  item!: ItemResponseDto;
}
