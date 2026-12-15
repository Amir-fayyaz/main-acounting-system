import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiForbiddenResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
  ApiUnauthorizedResponse,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';

import { Authorize } from '../../../../infrastructure/api/authorization/authorization-policy.js';
import { ApiErrorResponseDto } from '../../../../infrastructure/api/errors/api-error.dto.js';
import { ApiErrorException } from '../../../../infrastructure/api/errors/api-error.exception.js';
import {
  Paginated,
  paginationMeta,
  paginate,
} from '../../../../infrastructure/api/pagination/pagination.js';
import { PaginationQueryDto } from '../../../../infrastructure/api/pagination/pagination-query.dto.js';
import {
  type AuthenticatedPrincipal,
  CurrentPrincipal,
} from '../../../../infrastructure/api/principal/current-principal.decorator.js';
import type { DomainError } from '../../../../shared/errors/domain-error.js';
import { Result } from '../../../../shared/errors/result.js';
import { EntityId } from '../../../../shared/id/entity-id.js';
import {
  ActivateItemCommand,
  CreateItemCommand,
  DeactivateItemCommand,
  UpdateItemCommand,
} from '../../application/commands/item.commands.js';
import {
  ITEM_MANAGE_PERMISSION,
  ITEM_READ_PERMISSION,
} from '../../application/ports/item-authorization.port.js';
import {
  GetItemByIdQuery,
  ListItemsQuery,
  SearchItemsQuery,
} from '../../application/queries/item.queries.js';
import { ActivateItemUseCase } from '../../application/use-cases/activate-item.use-case.js';
import { CreateItemUseCase } from '../../application/use-cases/create-item.use-case.js';
import { DeactivateItemUseCase } from '../../application/use-cases/deactivate-item.use-case.js';
import { GetItemByIdUseCase } from '../../application/use-cases/get-item-by-id.use-case.js';
import { ListItemsUseCase } from '../../application/use-cases/list-items.use-case.js';
import { SearchItemsUseCase } from '../../application/use-cases/search-items.use-case.js';
import { UpdateItemUseCase } from '../../application/use-cases/update-item.use-case.js';
import { ITEM_UNITS } from '../../domain/value-objects/unit-of-measure.js';
import { ActivateItemDto } from '../dto/activate-item.dto.js';
import { CreateItemSuccessResponseDto } from '../dto/create-item-response.dto.js';
import { CreateItemDto } from '../dto/create-item.dto.js';
import { DeactivateItemDto } from '../dto/deactivate-item.dto.js';
import { ItemResponseDto, toItemResponse } from '../dto/item-response.dto.js';
import { ListItemsQueryDto } from '../dto/list-items-query.dto.js';
import { PaginatedItemsDto } from '../dto/paginated-items.dto.js';
import {
  PossibleDuplicatesResponseDto,
  toPossibleDuplicateDto,
} from '../dto/possible-duplicate-item.dto.js';
import { PaginatedUnitsDto } from '../dto/unit-of-measure.dto.js';
import { UpdateItemDto } from '../dto/update-item.dto.js';

interface StatusCapableResponse {
  status(code: number): void;
}

const CORRELATION_ID = '2f0a4b1c-9c3d-4f2a-8b7e-0d1c2a3b4c5d';

const UNAUTHENTICATED_EXAMPLE = {
  unauthenticated: {
    summary: 'No valid bearer token',
    value: {
      error: {
        code: 'AUTHENTICATION_REQUIRED',
        category: 'client',
        message: 'Authentication is required.',
        correlationId: CORRELATION_ID,
      },
    },
  },
};

const FORBIDDEN_MANAGE_EXAMPLE = {
  missingPermission: {
    summary: 'Caller lacks "item.manage" capability',
    value: {
      error: {
        code: 'AUTHORIZATION_DENIED',
        category: 'client',
        message: 'The authenticated principal is not authorized to perform this operation.',
        correlationId: CORRELATION_ID,
      },
    },
  },
};

const FORBIDDEN_READ_EXAMPLE = {
  missingPermission: {
    summary: 'Caller lacks "item.read" capability',
    value: {
      error: {
        code: 'AUTHORIZATION_DENIED',
        category: 'client',
        message: 'The authenticated principal is not authorized to perform this operation.',
        correlationId: CORRELATION_ID,
      },
    },
  },
};

const VALIDATION_FAILED_EXAMPLE = {
  invalidInput: {
    summary: 'Invalid request input or forbidden property',
    value: {
      error: {
        code: 'VALIDATION_FAILED',
        category: 'validation',
        message: 'The request contains invalid values.',
        correlationId: CORRELATION_ID,
        details: [
          {
            field: 'expectedRevision',
            code: 'isInt',
            message: 'expectedRevision must be an integer number',
          },
        ],
      },
    },
  },
};

const NOT_FOUND_EXAMPLE = {
  notFound: {
    summary: 'Item not found in current tenant',
    value: {
      error: {
        code: 'ITEM_NOT_FOUND',
        category: 'domain',
        message: 'No item was found for the requested identity.',
        correlationId: CORRELATION_ID,
      },
    },
  },
};

const STALE_REVISION_EXAMPLE = {
  staleRevision: {
    summary: 'Concurrent modification collision',
    value: {
      error: {
        code: 'CONFLICT',
        category: 'domain',
        message: 'The record was modified by another transaction.',
        correlationId: CORRELATION_ID,
      },
    },
  },
};

const ITEM_RESPONSE_EXAMPLE = {
  item: {
    summary: 'Item details representation',
    value: {
      id: '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70',
      code: 'ITM-001',
      name: 'کاغذ A4',
      normalizedName: 'کاغذ a4',
      unit: 'pack',
      barcode: '6260100123456',
      description: 'کاغذ تحریر ۸۰ گرمی',
      status: 'active',
      revision: 1,
      createdAt: '2026-11-01T09:30:00.000Z',
      updatedAt: '2026-11-01T09:30:00.000Z',
    },
  },
};

const PAGINATED_ITEMS_EXAMPLE = {
  page: {
    summary: 'First page of items',
    value: {
      data: [
        {
          id: '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70',
          code: 'ITM-001',
          name: 'کاغذ A4',
          normalizedName: 'کاغذ a4',
          unit: 'pack',
          barcode: '6260100123456',
          description: 'کاغذ تحریر ۸۰ گرمی',
          status: 'active',
          revision: 1,
          createdAt: '2026-11-01T09:30:00.000Z',
          updatedAt: '2026-11-01T09:30:00.000Z',
        },
      ],
      meta: {
        page: 1,
        limit: 20,
        total: 1,
        totalPages: 1,
      },
    },
  },
};

const PAGINATED_UNITS_EXAMPLE = {
  units: {
    summary: 'System units of measure',
    value: {
      data: [{ code: 'piece' }, { code: 'kilogram' }, { code: 'pack' }],
      meta: { page: 1, limit: 20, total: 7, totalPages: 1 },
    },
  },
};

/**
 * The Item REST resource (INV-001.4; 13-api-conventions; ADR-013).
 *
 * Exposes item management nested under the tenant (`/tenants/:tenantId/items`).
 *
 * - Tenant identity comes from the route and verified membership only; a body
 *   or query `tenantId` is rejected by the global validation whitelist.
 * - Writes require `item.manage`; reads require `item.read`.
 * - Possible duplicate names produce an explicit 200 review response with the
 *   matching items; duplicate code/barcode is 409 with its own error code.
 * - Optimistic concurrency is enforced by `expectedRevision`; a stale revision
 *   is 409 `CONFLICT`.
 * - Domain errors are rethrown and mapped by the global exception filter.
 */
@ApiBearerAuth()
@ApiTags('items')
@Controller('tenants/:tenantId/items')
export class ItemsController {
  public constructor(
    private readonly createItem: CreateItemUseCase,
    private readonly getItemById: GetItemByIdUseCase,
    private readonly updateItem: UpdateItemUseCase,
    private readonly deactivateItem: DeactivateItemUseCase,
    private readonly activateItem: ActivateItemUseCase,
    private readonly listItems: ListItemsUseCase,
    private readonly searchItems: SearchItemsUseCase,
  ) {}

  @Post()
  @Authorize({ permission: ITEM_MANAGE_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'Create a new item',
    description:
      'Creates an item in the tenant scope with duplicate protection. If another item has ' +
      'the same normalized name and confirmDuplicate is false, returns 200 OK with the ' +
      'possible duplicate candidates. If confirmDuplicate is true or no name matches, creates ' +
      'the item and returns 201 Created. Duplicate code or barcode always returns 409. ' +
      'Requires "item.manage".',
  })
  @ApiCreatedResponse({
    type: CreateItemSuccessResponseDto,
    description: 'The item was successfully created.',
    examples: {
      created: {
        summary: 'Newly created item',
        value: {
          status: 'created',
          item: ITEM_RESPONSE_EXAMPLE.item.value,
        },
      },
    },
  })
  @ApiOkResponse({
    type: PossibleDuplicatesResponseDto,
    description:
      'Possible duplicates detected with matching normalized names. Requires confirmDuplicate=true to proceed.',
    examples: {
      possibleDuplicates: {
        summary: 'Matching duplicate candidates found',
        value: {
          status: 'possible_duplicates',
          duplicates: [
            {
              id: '018f0d3c-6d0f-7a4b-9d4e-2b3c4d5e6f70',
              code: 'ITM-001',
              name: 'کاغذ A4',
              normalizedName: 'کاغذ a4',
              barcode: '6260100123456',
            },
          ],
        },
      },
    },
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Validation failed, forbidden properties provided, or invalid unit.',
    examples: {
      missingField: {
        summary: 'Missing required code or name',
        value: {
          error: {
            code: 'VALIDATION_FAILED',
            category: 'validation',
            message: 'The request contains invalid values.',
            correlationId: CORRELATION_ID,
            details: [{ field: 'code', code: 'isNotEmpty', message: 'code should not be empty' }],
          },
        },
      },
      bodyTenantId: {
        summary: 'Attempt to supply tenantId in body',
        value: {
          error: {
            code: 'VALIDATION_FAILED',
            category: 'validation',
            message: 'The request contains invalid values.',
            correlationId: CORRELATION_ID,
            details: [
              {
                field: 'tenantId',
                code: 'whitelistValidation',
                message: 'property tenantId should not exist',
              },
            ],
          },
        },
      },
      invalidUnit: {
        summary: 'Unit not in the system list',
        value: {
          error: {
            code: 'ITEM_UNIT_INVALID',
            category: 'domain',
            message: 'Choose a unit from the system unit list.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiConflictResponse({
    type: ApiErrorResponseDto,
    description: 'Code or barcode collides with an existing item in the tenant.',
    examples: {
      codeDuplicate: {
        summary: 'Item code already exists in tenant',
        value: {
          error: {
            code: 'ITEM_CODE_DUPLICATE',
            category: 'domain',
            message: 'Another item of this company already uses that code.',
            correlationId: CORRELATION_ID,
          },
        },
      },
      barcodeDuplicate: {
        summary: 'Item barcode already exists in tenant',
        value: {
          error: {
            code: 'ITEM_BARCODE_DUPLICATE',
            category: 'domain',
            message: 'Another item of this company already uses that barcode.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.manage" capability or tenant membership.',
    examples: FORBIDDEN_MANAGE_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async create(
    @Param('tenantId') tenantId: string,
    @Body() body: CreateItemDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Res({ passthrough: true }) response: StatusCapableResponse,
  ): Promise<CreateItemSuccessResponseDto | PossibleDuplicatesResponseDto> {
    const outcome = await this.inTenantScope(tenantId, () =>
      this.createItem.execute(
        new CreateItemCommand({
          code: body.code,
          name: body.name,
          unit: body.unit,
          barcode: body.barcode,
          description: body.description,
          confirmDuplicate: body.confirmDuplicate,
          principal,
        }),
      ),
    );

    return outcome.match<CreateItemSuccessResponseDto | PossibleDuplicatesResponseDto>({
      ok: (result) => {
        if (result.status === 'possible_duplicates') {
          response.status(HttpStatus.OK);
          return {
            status: 'possible_duplicates',
            duplicates: result.duplicates.map(toPossibleDuplicateDto),
          };
        }
        response.status(HttpStatus.CREATED);
        return {
          status: 'created',
          item: toItemResponse(result.item),
        };
      },
      fail: (error) => this.raise(error),
    });
  }

  @Get('units')
  @Authorize({ permission: ITEM_READ_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'List the system units of measure',
    description:
      'Returns the fixed v1 system unit codes in the standard pagination envelope. ' +
      'Requires "item.read".',
  })
  @ApiOkResponse({
    type: PaginatedUnitsDto,
    description: 'System units of measure.',
    examples: PAGINATED_UNITS_EXAMPLE,
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Invalid pagination query parameters.',
    examples: VALIDATION_FAILED_EXAMPLE,
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.read" capability.',
    examples: FORBIDDEN_READ_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async listUnits(
    @Param('tenantId') tenantId: string,
    @Query() query: PaginationQueryDto,
  ): Promise<Paginated<{ code: string }>> {
    return this.inTenantScope(tenantId, async () =>
      paginate(
        ITEM_UNITS.map((code) => ({ code })),
        query,
      ),
    );
  }

  @Get(':itemId')
  @Authorize({ permission: ITEM_READ_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'Get an item by ID',
    description:
      'Retrieves item details by itemId for the verified tenant. Requires "item.read". ' +
      'Returns 404 ITEM_NOT_FOUND if not found or belonging to another tenant.',
  })
  @ApiOkResponse({
    type: ItemResponseDto,
    description: 'The requested item representation.',
    examples: ITEM_RESPONSE_EXAMPLE,
  })
  @ApiNotFoundResponse({
    type: ApiErrorResponseDto,
    description: 'No item with that ID exists in this tenant.',
    examples: NOT_FOUND_EXAMPLE,
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.read" capability.',
    examples: FORBIDDEN_READ_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async findOne(
    @Param('tenantId') tenantId: string,
    @Param('itemId') itemId: string,
  ): Promise<ItemResponseDto> {
    const outcome = await this.inTenantScope(tenantId, () =>
      this.getItemById.execute(new GetItemByIdQuery({ id: itemId })),
    );

    return outcome.match<ItemResponseDto>({
      ok: toItemResponse,
      fail: (error) => this.raise(error),
    });
  }

  @Patch(':itemId')
  @Authorize({ permission: ITEM_MANAGE_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'Update an existing item',
    description:
      'Updates item name, description or barcode. Requires "item.manage" and ' +
      'expectedRevision for optimistic concurrency. The unit of measure is immutable; ' +
      'sending a different unit is refused with 422 ITEM_UNIT_IMMUTABLE. A duplicate ' +
      'barcode is 409 ITEM_BARCODE_DUPLICATE.',
  })
  @ApiOkResponse({
    type: ItemResponseDto,
    description: 'The updated item representation.',
    examples: ITEM_RESPONSE_EXAMPLE,
  })
  @ApiNotFoundResponse({
    type: ApiErrorResponseDto,
    description: 'No item with that ID exists in this tenant.',
    examples: NOT_FOUND_EXAMPLE,
  })
  @ApiConflictResponse({
    type: ApiErrorResponseDto,
    description: 'Stale revision or duplicate barcode.',
    examples: {
      ...STALE_REVISION_EXAMPLE,
      barcodeDuplicate: {
        summary: 'Barcode already exists in tenant',
        value: {
          error: {
            code: 'ITEM_BARCODE_DUPLICATE',
            category: 'domain',
            message: 'Another item of this company already uses that barcode.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorResponseDto,
    description: 'Attempt to change the unit of measure.',
    examples: {
      unitImmutable: {
        summary: 'Unit change refused',
        value: {
          error: {
            code: 'ITEM_UNIT_IMMUTABLE',
            category: 'domain',
            message: 'The unit of an existing item cannot be changed.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Validation failed or invalid unit.',
    examples: {
      ...VALIDATION_FAILED_EXAMPLE,
      invalidUnit: {
        summary: 'Unit not in the system list',
        value: {
          error: {
            code: 'ITEM_UNIT_INVALID',
            category: 'domain',
            message: 'Choose a unit from the system unit list.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.manage" capability.',
    examples: FORBIDDEN_MANAGE_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async update(
    @Param('tenantId') tenantId: string,
    @Param('itemId') itemId: string,
    @Body() body: UpdateItemDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<ItemResponseDto> {
    const outcome = await this.inTenantScope(tenantId, () =>
      this.updateItem.execute(
        new UpdateItemCommand({
          id: itemId,
          expectedRevision: body.expectedRevision,
          name: body.name,
          description: body.description,
          barcode: body.barcode,
          unit: body.unit,
          principal,
        }),
      ),
    );

    return outcome.match<ItemResponseDto>({
      ok: toItemResponse,
      fail: (error) => this.raise(error),
    });
  }

  @Post(':itemId/deactivate')
  @HttpCode(HttpStatus.OK)
  @Authorize({ permission: ITEM_MANAGE_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'Deactivate an item',
    description:
      'Marks an item inactive. Inactive items cannot be chosen for new purchases or stock ' +
      'movements but remain readable and are never deleted. Requires "item.manage" and ' +
      'expectedRevision; returns 422 if already inactive.',
  })
  @ApiOkResponse({
    type: ItemResponseDto,
    description: 'The deactivated item representation.',
    examples: ITEM_RESPONSE_EXAMPLE,
  })
  @ApiNotFoundResponse({
    type: ApiErrorResponseDto,
    description: 'No item with that ID exists in this tenant.',
    examples: NOT_FOUND_EXAMPLE,
  })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorResponseDto,
    description: 'Item is already inactive.',
    examples: {
      alreadyInactive: {
        summary: 'Item already inactive',
        value: {
          error: {
            code: 'ITEM_ALREADY_INACTIVE',
            category: 'domain',
            message: 'The item is already inactive.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiConflictResponse({
    type: ApiErrorResponseDto,
    description: 'Revision collision (stale revision).',
    examples: STALE_REVISION_EXAMPLE,
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Validation failed.',
    examples: VALIDATION_FAILED_EXAMPLE,
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.manage" capability.',
    examples: FORBIDDEN_MANAGE_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async deactivate(
    @Param('tenantId') tenantId: string,
    @Param('itemId') itemId: string,
    @Body() body: DeactivateItemDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<ItemResponseDto> {
    const outcome = await this.inTenantScope(tenantId, () =>
      this.deactivateItem.execute(
        new DeactivateItemCommand({
          id: itemId,
          expectedRevision: body.expectedRevision,
          principal,
        }),
      ),
    );

    return outcome.match<ItemResponseDto>({
      ok: toItemResponse,
      fail: (error) => this.raise(error),
    });
  }

  @Post(':itemId/activate')
  @HttpCode(HttpStatus.OK)
  @Authorize({ permission: ITEM_MANAGE_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'Activate an item',
    description:
      'Re-activates an inactive item. Requires "item.manage" and expectedRevision; ' +
      'returns 422 if already active.',
  })
  @ApiOkResponse({
    type: ItemResponseDto,
    description: 'The activated item representation.',
    examples: ITEM_RESPONSE_EXAMPLE,
  })
  @ApiNotFoundResponse({
    type: ApiErrorResponseDto,
    description: 'No item with that ID exists in this tenant.',
    examples: NOT_FOUND_EXAMPLE,
  })
  @ApiUnprocessableEntityResponse({
    type: ApiErrorResponseDto,
    description: 'Item is already active.',
    examples: {
      alreadyActive: {
        summary: 'Item already active',
        value: {
          error: {
            code: 'ITEM_ALREADY_ACTIVE',
            category: 'domain',
            message: 'The item is already active.',
            correlationId: CORRELATION_ID,
          },
        },
      },
    },
  })
  @ApiConflictResponse({
    type: ApiErrorResponseDto,
    description: 'Revision collision (stale revision).',
    examples: STALE_REVISION_EXAMPLE,
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Validation failed.',
    examples: VALIDATION_FAILED_EXAMPLE,
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.manage" capability.',
    examples: FORBIDDEN_MANAGE_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async activate(
    @Param('tenantId') tenantId: string,
    @Param('itemId') itemId: string,
    @Body() body: ActivateItemDto,
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
  ): Promise<ItemResponseDto> {
    const outcome = await this.inTenantScope(tenantId, () =>
      this.activateItem.execute(
        new ActivateItemCommand({
          id: itemId,
          expectedRevision: body.expectedRevision,
          principal,
        }),
      ),
    );

    return outcome.match<ItemResponseDto>({
      ok: toItemResponse,
      fail: (error) => this.raise(error),
    });
  }

  @Get()
  @Authorize({ permission: ITEM_READ_PERMISSION, tenantParam: 'tenantId' })
  @ApiOperation({
    summary: 'List and search items',
    description:
      'Returns items of the verified tenant in the standard pagination envelope. Supports ' +
      'Persian-normalized text search over the item name and status filtering. Requires "item.read".',
  })
  @ApiOkResponse({
    type: PaginatedItemsDto,
    description: 'Paginated collection of items matching criteria.',
    examples: PAGINATED_ITEMS_EXAMPLE,
  })
  @ApiBadRequestResponse({
    type: ApiErrorResponseDto,
    description: 'Invalid pagination or filter query parameters.',
    examples: VALIDATION_FAILED_EXAMPLE,
  })
  @ApiForbiddenResponse({
    type: ApiErrorResponseDto,
    description: 'Caller lacks "item.read" capability.',
    examples: FORBIDDEN_READ_EXAMPLE,
  })
  @ApiUnauthorizedResponse({
    type: ApiErrorResponseDto,
    description: 'Authentication required.',
    examples: UNAUTHENTICATED_EXAMPLE,
  })
  async list(
    @Param('tenantId') tenantId: string,
    @Query() query: ListItemsQueryDto,
  ): Promise<Paginated<ItemResponseDto>> {
    const outcome = await this.inTenantScope(tenantId, async () => {
      const searchTerm = query.search?.trim();
      if (searchTerm && searchTerm.length > 0) {
        const searchOutcome = await this.searchItems.execute(
          new SearchItemsQuery({
            query: searchTerm,
            status: query.status,
            page: query.page,
            pageSize: query.limit,
          }),
        );
        if (searchOutcome.isFail()) {
          return Result.fail(searchOutcome.errorOrThrow());
        }
        const pageView = searchOutcome.valueOrThrow();
        const paginated: Paginated<ItemResponseDto> = {
          data: pageView.items.map(toItemResponse),
          meta: paginationMeta(pageView.total, query),
        };
        return Result.ok(paginated);
      }

      const listOutcome = await this.listItems.execute(
        new ListItemsQuery({
          status: query.status,
          page: query.page,
          pageSize: query.limit,
        }),
      );
      if (listOutcome.isFail()) {
        return Result.fail(listOutcome.errorOrThrow());
      }
      const pageView = listOutcome.valueOrThrow();
      const paginated: Paginated<ItemResponseDto> = {
        data: pageView.items.map(toItemResponse),
        meta: paginationMeta(pageView.total, query),
      };
      return Result.ok(paginated);
    });

    return outcome.match<Paginated<ItemResponseDto>>({
      ok: (result) => result,
      fail: (error) => this.raise(error),
    });
  }

  private async inTenantScope<T>(rawTenantId: string, work: () => Promise<T>): Promise<T> {
    if (!EntityId.isValid(rawTenantId)) {
      throw ApiErrorException.notFound();
    }
    return work();
  }

  private raise(error: DomainError): never {
    throw error;
  }
}
