import { Result } from '../../../shared/errors/result.js';
import type { DomainError } from '../../../shared/errors/domain-error.js';
import type { Authorization } from '../../identity/application/ports/authorization.port.js';
import { PermissionKey } from '../../identity/domain/value-objects/permission-key.js';
import {
  SupplierPermissionDeniedError,
  type SupplierActorPrincipal,
  type SupplierAuthorizationPort,
} from '../application/ports/supplier-authorization.port.js';

/** Delegates to Identity's published authorization port, never client roles. */
export class SupplierIdentityAuthorizationAdapter implements SupplierAuthorizationPort {
  public constructor(private readonly authorization: Authorization) {}

  public authorizeWrite(
    tenantId: string,
    principal?: SupplierActorPrincipal,
  ): Promise<Result<void, DomainError>> {
    return this.authorize(tenantId, 'supplier.manage', principal);
  }

  public authorizeRead(
    tenantId: string,
    principal?: SupplierActorPrincipal,
  ): Promise<Result<void, DomainError>> {
    return this.authorize(tenantId, 'supplier.read', principal);
  }

  private async authorize(
    tenantId: string,
    permission: string,
    principal?: SupplierActorPrincipal,
  ): Promise<Result<void, DomainError>> {
    if (principal?.userId === undefined) return Result.fail(new SupplierPermissionDeniedError());
    const outcome = await this.authorization.authorize({
      // Identity re-resolves persisted user/membership/permissions by userId.
      principal: { userId: principal.userId, displayName: '', email: '' },
      targetTenantId: tenantId,
      requiredPermission: PermissionKey.from(permission),
    });
    return outcome.isFail() ? Result.fail(outcome.errorOrThrow()) : Result.ok(undefined);
  }
}
