# Inventory: Items (INV-001)

This module delivers the item domain model (INV-001.1), persistence adapter (INV-001.2),
in-memory test double, and integration tests. No legacy item implementation is used.

## Domain Decisions (INV-001.1)

- V1 units are the seven codes explicitly proposed in INV-001: `piece`,
  `kilogram`, `gram`, `meter`, `liter`, `box`, `pack`. `ITEM_UNITS` in
  `domain/value-objects/unit-of-measure.ts` is the one extension point. There are
  no tenant-defined units, conversions, services or non-stock items.
- A unit is immutable from creation. There is no setter;
  `assertUnitUnchanged` returns `ITEM_UNIT_IMMUTABLE` for a different valid unit.
  Future update callers must run this guard before applying changes.
- Codes compare without case after trimming, following the supplier pattern.
  Barcodes are opaque, case-sensitive text after trimming, preserving leading
  zeroes. Code/name/barcode limits are 50/200/100 characters respectively.
- Creation requires `existingItems` and an `ItemDuplicatePolicy`. Callers must
  include active and inactive items. Same-tenant codes and present barcodes are
  hard conflicts. Exact normalized-name matches return a successful
  `{ kind: 'possibleDuplicate', matches }` outcome with no created item. Only
  `confirmPossibleDuplicate: true` permits a name match; confirmation never
  overrides a code or barcode conflict. Other tenants are ignored by the rule.
- `ItemNameNormalizer` is an injected function contract, matching PUR-001's
  domain pattern. PUR-001 S2 supplies the shared Persian implementation when
  application wiring is added. Only tests contain a simple normalization stub;
  inventory implements no normalization algorithm.
- Tenant identity is an explicit shared `EntityId`, so UUID spelling cannot
  bypass duplicate checking. Every timestamp is an injected `DateTime`.
- New items are active. Deactivation retains all data, and `assertActive`
  returns `ITEM_INACTIVE` for use in future operation/lookup boundaries.
  Repeated transitions return `ITEM_ALREADY_ACTIVE` or `ITEM_ALREADY_INACTIVE`
  without changing timestamps. No deletion operation exists.
- Expected failures use `Result` and `DomainError`, including value validation.
  Missing the mandatory existing-item array is a programming contract violation,
  reported as `InvalidPrimitiveError`. Domain errors carry no HTTP dependency;
  categories support the central error mapping in the later presentation issue.

## Persistence Decisions (INV-001.2)

### Table Schema (`items`)

| Column            | Type         | Constraints                       |
| ----------------- | ------------ | --------------------------------- |
| `id`              | VARCHAR(64)  | PRIMARY KEY                       |
| `tenant_id`       | VARCHAR(64)  | NOT NULL                          |
| `code`            | VARCHAR(50)  | NOT NULL, `utf8mb4_0900_as_ci`    |
| `name`            | VARCHAR(200) | NOT NULL                          |
| `normalized_name` | VARCHAR(200) | NOT NULL, `utf8mb4_bin`           |
| `unit`            | VARCHAR(20)  | NOT NULL, `utf8mb4_bin`           |
| `barcode`         | VARCHAR(100) | NULL, `utf8mb4_bin`               |
| `description`     | TEXT         | NULL                              |
| `status`          | VARCHAR(16)  | NOT NULL, `utf8mb4_bin`           |
| `revision`        | INT          | NOT NULL (optimistic concurrency) |
| `created_at`      | DATETIME(3)  | NOT NULL                          |
| `updated_at`      | DATETIME(3)  | NOT NULL                          |

### Constraints

- `UNIQUE (tenant_id, code)` — one code per company.
- `UNIQUE (tenant_id, barcode)` — one barcode per company when present.
  **MySQL has no partial indexes**; `NULL` values are distinct in a unique
  index, so multiple items with no barcode are allowed per tenant.
- `CHECK (status IN ('active','inactive'))` — VARCHAR + CHECK (not ENUM) so
  invalid values raise `ER_CHECK_CONSTRAINT_VIOLATED` (3819) deterministically,
  not `ER_DATA_TRUNCATED`.
- `CHECK (unit IN ('piece','kilogram','gram','meter','liter','box','pack'))`
  — same rationale.

### Indexes

- `items_tenant_normalized_name_idx (tenant_id, normalized_name)` — search probe.
- `items_tenant_status_idx (tenant_id, status)` — status filtering.

### Collations (correctness, not cosmetics)

- `code`: `utf8mb4_0900_as_ci` — case-insensitive (matches `ItemCode.equals`
  which lowercases) but **accent-sensitive** (`CAFÉ` ≠ `CAFE`).
- `barcode`: `utf8mb4_bin` — opaque text, case-significant, leading-zero
  preserving.
- `normalized_name`: `utf8mb4_bin` — already lowercased and canonicalized by
  the shared Persian normalizer; byte-exact comparison is correct.
- `unit`, `status`: `utf8mb4_bin` — strict CHECK behaviour.

Drizzle 0.45.3 has no column-level collation support; collations are declared
in the generated migration `drizzle/0010_eminent_thunderbird.sql` and in the
module's idempotent `ITEM_DDL`.

### Error Translation

The adapter translates MySQL driver errors:

| MySQL Error                    | Constraint                    | Translated To                                                  |
| ------------------------------ | ----------------------------- | -------------------------------------------------------------- |
| `ER_DUP_ENTRY`                 | `items_tenant_code_unique`    | `PersistenceError(CONFLICT, cause: ItemCodeDuplicateError)`    |
| `ER_DUP_ENTRY`                 | `items_tenant_barcode_unique` | `PersistenceError(CONFLICT, cause: ItemBarcodeDuplicateError)` |
| `ER_CHECK_CONSTRAINT_VIOLATED` | `items_unit_check`            | `PersistenceError(REJECTED, cause: ItemUnitInvalidError)`      |
| `ER_CHECK_CONSTRAINT_VIOLATED` | `items_status_check`          | `PersistenceError(REJECTED, internal cause)`                   |

Driver text never leaks (`PersistenceError.toJSON` excludes `cause`).

### Optimistic Concurrency

`revision` column. The adapter's `update()` is a compare-and-swap:

```sql
UPDATE items SET ..., revision = expected + 1
WHERE id = ? AND revision = expected AND tenant_id = tenantEq(tenant_id)
```

Stale revision → `staleRevisionConflict('ItemRepository.update', expected)`.

### Search

Uses shared `normalizePersianSearch` from `shared/text/persian-search.ts`
(PUR-001 S2). Ranking: exact normalized match → prefix `LIKE 'q%'` →
contains `LIKE '%q%'`. Tenant-scoped, ordered by `code`, paginated.

**Honest note:** Prefix search uses the B-tree index on
`(tenant_id, normalized_name)`. Contains search (`LIKE '%q%'`) cannot use the
index and falls back to a tenant-filtered scan. FULLTEXT/ngram is out of scope.

### Rollback Plan

`ITEM_DOWN_DDL = ['DROP TABLE IF EXISTS `items`']`. Proven by an integration
test that applies the up DDL, seeds a row, drops the table, and re-applies the
up DDL. At this stage `items` holds reference data only (no financial history,
no cross-module references), so a table drop is a recoverable reversal. Once
warehouse movements reference items, removal becomes `status = 'inactive'`,
never a table drop.

### Teardown Policy

Integration tests delete only their own rows (by tenant id). They **never**
drop tables or touch the migration journal.

## Application Use Cases (INV-001.3)

All item operations read the tenant from `TenantScope`; the domain receives it
explicitly. Expected failures are returned as `Result` with the item error codes
(`ITEM_CODE_DUPLICATE`, `ITEM_BARCODE_DUPLICATE`, `ITEM_NOT_FOUND`,
`ITEM_INACTIVE`, `ITEM_UNIT_INVALID`, `ITEM_UNIT_IMMUTABLE`,
`ITEM_ALREADY_ACTIVE`, `ITEM_ALREADY_INACTIVE`, `ITEM_PERMISSION_DENIED`).

### Use cases

- `CreateItemUseCase` — validates code, name, unit and optional barcode/description;
  calls the duplicate policy; returns `{ status: 'possible_duplicates', duplicates }`
  without creating when the normalized name matches an existing item, unless
  `confirmDuplicate: true` is supplied. Duplicate code/barcode always fail.
- `UpdateItemUseCase` — updates name, description and barcode only. Passing a
  different `unit` is refused with `ITEM_UNIT_IMMUTABLE`; an unknown unit is
  `ITEM_UNIT_INVALID`. Requires the current revision; a stale revision is
  refused with `CONFLICT`.
- `DeactivateItemUseCase` / `ActivateItemUseCase` — lifecycle transitions with
  revision checking; an item is never deleted.
- `GetItemByIdUseCase`, `ListItemsUseCase` (page/pageSize/status filter),
  `SearchItemsUseCase` (Persian-normalized text search).
- `FindSimilarItemsUseCase` — ranked candidates for a free-text description:
  exact normalized match first, then prefix, then contains; ties ordered by
  item code; bounded by `limit` (default 10, max 50) and tenant-scoped.
  `status` optionally narrows to active or inactive items.

### Writes, roles and audit

Every write runs inside one `TransactionBoundary` with its audit entry recorded
in the same boundary. Writes are authorized through `ItemAuthorizationPort`
(role-based implementation accepts `item.manage` / `inventory.manage`, `*`, or
the admin/owner/accountant/warehouse_keeper roles). A refused write records an
`outcome: 'denied'` audit entry before the boundary opens, so it survives rollback
of the main transaction. The audit actor always comes from `ActorScope`, never
from the command payload. Conflict failures from persistence are translated by
walking their cause chain to `ItemCodeDuplicateError` / `ItemBarcodeDuplicateError`
(or the shared `ConflictError` for stale revisions) so the same domain error is
returned for in-memory and database checks.

### Lookup contract for other modules

Import from `inventory/public-api.ts` only:

```ts
import { ItemLookupService, type ItemLookupPort } from '../inventory/public-api.js';

const result = await lookup.resolveActive(tenantId, itemId);
// Ok: { id, code, name, unit }
// Fail: ITEM_NOT_FOUND (unknown id, malformed id, or another tenant's item)
//       ITEM_INACTIVE (exists in this tenant but is inactive)
```

`ItemLookupService` is the only exported way for other modules to resolve an
item's usability and unit. `FindSimilarItemsUseCase` and `FindSimilarItemsQuery`
are also published from `public-api.ts` for AGT-003 matching; internals are not
part of that surface.

### Units of measure (system list v1)

`piece`, `kilogram`, `gram`, `meter`, `liter`, `box`, `pack` — from
`ITEM_UNITS`. No tenant-defined units or conversions exist in v1; the list lives
in `domain/value-objects/unit-of-measure.ts`.

### Duplicate and search rules

- Same tenant: code (case-insensitive) and present barcode are hard conflicts;
  normalized name equality is a possible duplicate requiring explicit
  confirmation on create.
- Different tenants may share any data.
- Both creation and update use the shared PUR-001 normalizer
  (`normalizePersianSearch`) for stored normalized names and comparisons.
- Search normalizes Arabic/Persian letter variants, Persian/Arabic-Indic digits,
  ZWNJ/diacritics and extra spaces, so `کاغذ A4` is found by `كاغذ A4` and
  `کاغذ a4`.

## Presentation / API (INV-001.4)

`presentation/controllers/items.controller.ts` exposes under
`/api/v1/tenants/:tenantId/items`: create, list/search, units, get by id, update,
deactivate and activate. Every route declares `@Authorize` with `item.manage`
(writes) or `item.read` (reads) and `tenantParam: 'tenantId'`; tenant identity
comes only from the verified context, and `tenantId` in the body/query is
rejected by the global validation pipe. Possible duplicates return
`200 { status: 'possible_duplicates', duplicates }`; hard conflicts and domain
rules keep their own error codes via the global filter. Swagger documents
request, success, and error examples for every operation.
`infrastructure/inventory.module.ts` wires the repository, Drizzle adapter,
transaction boundary, audit contract, and exports `ITEM_LOOKUP_PORT` and
`FindSimilarItemsUseCase`.

## Tests

```sh
# Unit tests (domain, application, in-memory adapter)
pnpm --filter @accounting-saas/backend test src/modules/inventory

# Integration tests (requires MySQL)
MYSQL_INTEGRATION=1 pnpm --filter @accounting-saas/backend test test/item-persistence.e2e-spec.ts
```

Domain/policy tests live at the inventory module root so the reusable test
fixture at `test/support/item-fixture.ts` stays outside the production domain's
import boundary.
