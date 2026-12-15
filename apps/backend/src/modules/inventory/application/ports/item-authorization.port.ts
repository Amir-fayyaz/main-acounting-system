import { DomainError } from '../../../../shared/errors/domain-error.js';
import { ErrorCategory } from '../../../../shared/errors/error-category.js';
import { Result } from '../../../../shared/errors/result.js';

export class ItemPermissionDeniedError extends DomainError {
  public constructor(
    message = 'Insufficient permissions for this item operation.',
    requiredPermission?: string,
  ) {
    super('ITEM_PERMISSION_DENIED', message, {
      category: ErrorCategory.BUSINESS_RULE,
      details: requiredPermission
        ? [
            {
              code: 'ITEM_PERMISSION_DENIED',
              field: 'permission',
              message: `Missing required permission: ${requiredPermission}`,
            },
          ]
        : undefined,
    });
  }
}

export interface ItemActorPrincipal {
  readonly userId?: string;
  readonly permissions?: readonly string[];
  readonly roles?: readonly string[];
}

export const ITEM_MANAGE_PERMISSION = 'item.manage';
export const ITEM_READ_PERMISSION = 'item.read';

export interface ItemAuthorizationPort {
  authorizeWrite(
    tenantId: string,
    principal?: ItemActorPrincipal,
  ): Promise<Result<void, DomainError>>;
  authorizeRead(
    tenantId: string,
    principal?: ItemActorPrincipal,
  ): Promise<Result<void, DomainError>>;
}

export class AllowAllItemAuthorizationPort implements ItemAuthorizationPort {
  public async authorizeWrite(): Promise<Result<void, DomainError>> {
    return Result.ok(undefined);
  }

  public async authorizeRead(): Promise<Result<void, DomainError>> {
    return Result.ok(undefined);
  }
}

export class RoleBasedItemAuthorizationPort implements ItemAuthorizationPort {
  public async authorizeWrite(
    _tenantId: string,
    principal?: ItemActorPrincipal,
  ): Promise<Result<void, DomainError>> {
    if (!hasAnyPermission(principal, MANAGE_PERMISSIONS)) {
      return Result.fail(
        new ItemPermissionDeniedError(
          'Insufficient permissions to manage items.',
          ITEM_MANAGE_PERMISSION,
        ),
      );
    }
    return Result.ok(undefined);
  }

  public async authorizeRead(
    _tenantId: string,
    principal?: ItemActorPrincipal,
  ): Promise<Result<void, DomainError>> {
    if (!hasAnyPermission(principal, READ_PERMISSIONS)) {
      return Result.fail(
        new ItemPermissionDeniedError(
          'Insufficient permissions to view items.',
          ITEM_READ_PERMISSION,
        ),
      );
    }
    return Result.ok(undefined);
  }
}

const MANAGE_PERMISSIONS = [
  ITEM_MANAGE_PERMISSION,
  'inventory.manage',
  'inventory.item.manage',
] as const;

const READ_PERMISSIONS = [
  ITEM_READ_PERMISSION,
  ITEM_MANAGE_PERMISSION,
  'inventory.read',
  'inventory.manage',
  'inventory.item.read',
  'inventory.item.manage',
] as const;

function hasAnyPermission(
  principal: ItemActorPrincipal | undefined,
  permissions: readonly string[],
): boolean {
  if (!principal) {
    return false;
  }
  if (permissions.some((permission) => principal.permissions?.includes(permission) === true)) {
    return true;
  }
  if (principal.permissions?.includes('*') === true) {
    return true;
  }
  return (
    principal.roles?.includes('admin') === true ||
    principal.roles?.includes('owner') === true ||
    principal.roles?.includes('accountant') === true ||
    principal.roles?.includes('warehouse_keeper') === true ||
    principal.roles?.includes('warehouseKeeper') === true
  );
}
