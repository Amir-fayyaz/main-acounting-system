# Supplier S6 Excel import

## S3 dependency integration

The `feat/S6-supplier-excel-import` branch at `f3bd612` was based on `ad3c1ca`
and did not include supplier persistence. Its S6 imports referred to the correct
S3 paths, but those files and the supplier migration were absent from its tree.
This produced TS2307 and cascading `unknown`/implicit-`any` diagnostics in the
database import tests. The files were not renamed or exported under other names.

Integrate existing S3 commit `7376155` (`feat(supplier): persist suppliers with
database-backed duplicate rules (S3)`), which is the S3 implementation merged by
PR #284 at `07fc001` on the available S2 branch. Its sources are:

- `src/modules/supplier/infrastructure/persistence/drizzle-supplier.repository.ts`
  exporting `DrizzleSupplierRepository`;
- `src/modules/supplier/infrastructure/persistence/supplier.schema.ts` exporting
  `suppliers`, with the existing mapper and module-owned database constraints;
- generated migration `drizzle/0010_supreme_kang.sql`, its original snapshot and
  journal entry, plus the schema tooling export;
- existing create/update conflict translation, test doubles and persistence tests.

Paths above are relative to `apps/backend`. The parallel S3 commit `957dab0` has
another schema and another migration numbered 0010; do not combine those two S3
implementations. This repair imports the complete existing `7376155` changes
without rewriting its generated migration artifacts or duplicating its adapter.

`DrizzleSupplierRepository.findByTenant()` implements the supplier port's
`Promise<readonly Loaded<Supplier>[]>` return type. With that module restored,
the generic tenant-scope callback infers `stored` as `readonly Loaded<Supplier>[]`
and each `stored.map()` element as `Loaded<Supplier>`. The schema's inferred
select type likewise restores Drizzle query result typing. The S6 test code needs
no casts, `any`, ignored diagnostics, or altered assertions to compile.

The integration was applied with `git cherry-pick --no-commit 7376155` after
confirming a clean working tree. HEAD and all S6 source/test files were preserved;
no commit or push is part of this repair.

Verification after integrating this dependency:

- `pnpm --filter @accounting-saas/backend typecheck`: passed; all original TS2307,
  TS18046 and TS7006 diagnostics are resolved with the S6 test assertions unchanged.
- `pnpm verify`: all five gates passed (typecheck, lint, dependency boundaries,
  workspace tests and production builds), in 2m 18s. The default backend run
  passed 2,008 tests and skipped 163 infrastructure-dependent tests. Lint has
  only the two pre-existing frontend navigation warnings and no errors.
- A separate `MYSQL_INTEGRATION=1` run passed **17 files / 157 tests**, covering
  the supplier application, HTTP API, archive checks, S3 persistence, S6 import
  persistence, module boundaries and shared framework independence. It applied
  the existing migrations to an isolated MySQL 8.4 database and verified real
  supplier/audit rollback, tenant isolation and independent row commits.
- `pnpm --filter @accounting-saas/backend db:check`: passed. The integrated S3
  files were compared against `7376155` and match that commit exactly, including
  the generated migration and metadata. No Husky files or S6 importer/test files
  were changed, and no verification hook was bypassed.

Sample workbook: [supplier-import.xlsx](../samples/supplier-import.xlsx).
Regenerate from the root with `node docs/samples/generate-supplier-import-sample.mjs`.

## Request and layout

`POST /api/v1/tenants/:tenantId/suppliers/import`, with the existing bearer token,
active membership and `supplier.manage` permission. Send exactly one multipart
field named `file`. No other form fields are accepted. The tenant comes from the
authorized route scope and the actor from the authenticated principal.

```sh
curl --request POST \
  --header "Authorization: Bearer $TOKEN" \
  --form 'file=@docs/samples/supplier-import.xlsx;type=application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' \
  "$API_URL/api/v1/tenants/$TENANT_ID/suppliers/import"
```

Only `.xlsx` files with the XLSX MIME type are supported. Limits are enforced on
the server: 2 MiB compressed, 16 MiB expanded archive content, 64 ZIP entries,
one worksheet and at most 1,000 data rows in worksheet rows 2–1,001. Remove
unused rows and formatting if the workbook exceeds a limit. Uploads are parsed
in memory and never persisted or extracted to disk.

Row 1 must contain exactly these seven headers, in this order:

| Column | Header                 | Rule                                                                                |
| ------ | ---------------------- | ----------------------------------------------------------------------------------- |
| A      | `code`                 | Required text; manual-creation limit of 50 characters                               |
| B      | `name`                 | Required text; manual-creation limit of 200 characters                              |
| C      | `identificationNumber` | Optional digits-only text, up to 50 characters; Persian/Arabic digits canonicalized |
| D      | `phone`                | Optional text, up to 50 characters                                                  |
| E      | `email`                | Optional text, up to 100 characters; same descriptive rules as manual creation      |
| F      | `address`              | Optional text, up to 500 characters                                                 |
| G      | `postalCode`           | Optional text, up to 20 characters                                                  |

Store every populated cell as text, including numbers, so leading zeroes survive.
Blank optional cells are absent. Completely blank rows are skipped; reported row
numbers always refer to original worksheet positions. Formulas, merged cells,
external relationships, embedded objects, macros, hyperlinks, defined names and tenant columns
are rejected. ZIP comments, ZIP64, alternate ZIP paths, and noncanonical workbook
parts are unsupported. Entry checksums are verified. No supplier data is written until the entire file structure,
headers, limits, and row boundary validation have been checked.

## Results and transaction semantics

HTTP 200 returns a complete ordered report for all nonblank data rows:

```json
{
  "summary": {
    "total": 3,
    "created": 1,
    "invalid": 1,
    "duplicateInFile": 1,
    "duplicateExisting": 0
  },
  "rows": [
    { "rowNumber": 2, "status": "created", "supplierId": "generated-uuid" },
    {
      "rowNumber": 3,
      "status": "invalid",
      "reasons": [
        { "code": "SUPPLIER_IMPORT_IS_STRING", "field": "name", "message": "name must be a string" }
      ]
    },
    {
      "rowNumber": 4,
      "status": "duplicate_in_file",
      "reasons": [
        {
          "code": "SUPPLIER_CODE_DUPLICATE",
          "field": "code",
          "duplicateOfRowNumber": 2,
          "message": "Value repeats row 2; use a unique code."
        }
      ]
    }
  ]
}
```

- `created`: the supplier and its `supplier.create` success audit committed in one
  row transaction. There is no transaction around the import.
- `invalid`: fix the indicated field and retry. Codes include manual DTO
  constraints (`SUPPLIER_IMPORT_IS_STRING`, `SUPPLIER_IMPORT_IS_LENGTH`, etc.),
  `SUPPLIER_IMPORT_TEXT_REQUIRED`, and domain `SUPPLIER_IMPORT_INVALID_VALUE`.
- `duplicate_in_file`: an earlier valid row reserved the canonical code,
  identification number or normalized name. The reason points to that row.
  Invalid rows reserve nothing. Valid rows reserve values even when skipped.
- `duplicate_existing`: a supplier in this tenant already has the code or
  identification number (`SUPPLIER_CODE_DUPLICATE`,
  `SUPPLIER_IDENTIFICATION_DUPLICATE`), or the normalized name matches
  (`SUPPLIER_NAME_CONFIRMATION_REQUIRED`). Review name matches and use manual
  creation with explicit confirmation if they represent different suppliers.
  Imports never confirm name matches and never update existing suppliers.

Each row runs independently and sequentially. A failed row cannot roll back
earlier successful rows or prevent later rows from being attempted. An unexpected
row storage/audit failure returns sanitized `SUPPLIER_IMPORT_ROW_FAILED` and is
counted as `invalid`; no internal exception is exposed. A known rollback removes
both the supplier and its audit. If the database connection is lost during commit,
the outcome may be unknown: check the supplier list before retrying. The importer
does not promise exactly-once processing or cross-request idempotency. Re-uploading
a completed file reports its earlier creations as existing duplicates.

Whole-file errors use the standard API envelope: 413
`SUPPLIER_IMPORT_FILE_TOO_LARGE`; 415 `SUPPLIER_IMPORT_UNSUPPORTED_TYPE`; 422
`SUPPLIER_IMPORT_FILE_REQUIRED`, `SUPPLIER_IMPORT_INVALID_WORKBOOK`,
`SUPPLIER_IMPORT_INVALID_LAYOUT`, `SUPPLIER_IMPORT_EMPTY_FILE`,
`SUPPLIER_IMPORT_ROW_LIMIT`, or `SUPPLIER_IMPORT_EXPANSION_LIMIT`. Invalid
multipart fields return 400. An application caller inside an ambient transaction
receives `SUPPLIER_IMPORT_TRANSACTION_ACTIVE` before parsing or writes.

## Dependency review — December 3, 2026

The user approved ExcelJS subject to the repository process. Package metadata and
the published 4.4.0 tarball were inspected: MIT, upstream `exceljs/exceljs`, no
install/preinstall/postinstall lifecycle scripts. The Node workbook loader uses
JSZip in memory. This import uses only buffer load; the sample generator uses a
fixed repository-owned output path. No untrusted filename becomes a filesystem path.

ExcelJS and its existing SAX dependency `saxes` 5.0.1 are catalog-pinned and
declared only by the backend. Saxes is a direct dependency because the importer
uses it for XML preflight before ExcelJS can allocate worksheet structures. It
does not add a second parser implementation or rely on undeclared hoisted imports.
Saxes has an ISC license and no install lifecycle scripts. All installs use
`--ignore-scripts`; the existing `allowBuilds` policy is unchanged. A frozen,
offline lockfile installation also passed.

`pnpm audit --json` was captured before and after installation. The baseline had
61 findings (6 critical, 18 high, 33 moderate, 4 low). After installation there are
62 findings, with one new moderate uuid advisory and unchanged high/critical
counts. ExcelJS introduces these
advisory paths, reviewed for reachability:

| Advisory                                                            | Path and disposition                                                                                                                                                                                                                                                                         |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GHSA-w5hq-g745-h8pq`                                               | `exceljs > uuid` v3/v5/v6 caller-supplied buffer checks; the import does not call these APIs. ExcelJS uses v4 for extended conditional-formatting IDs; these nodes are ignored during import. Deferred as unreachable on this path.                                                          |
| `GHSA-q2hr-2g5m-vwhr`, `GHSA-qhr7-859c-m2p7`, `GHSA-6j4f-fj2g-mc7p` | `exceljs > archiver/unzipper > glob > minimatch > brace-expansion`: filesystem glob expansion. Workbook buffer loading uses JSZip; it never invokes glob/archive directory APIs with user input. Sample generation adds a fixed worksheet in memory. Deferred as unreachable on these paths. |

Review these deferrals by January 3, 2027, or before adding any new ExcelJS file,
CSV, media, streaming-temp-file, or directory/archive API usage. Existing unrelated
workspace vulnerabilities are unchanged by this task; no global forced overrides
or unrelated package upgrades were applied.

## Verification

Run from the root:

```sh
pnpm --filter @accounting-saas/backend exec vitest run src/modules/supplier test/supplier-api.e2e-spec.ts
pnpm --filter @accounting-saas/backend typecheck
pnpm --filter @accounting-saas/backend deps:check
pnpm lint
pnpm verify
```

The HTTP tests use real Nest guards/validation/error handling and in-memory
repositories. The application transaction test uses the real transaction boundary
with a staging runner and injects an audit failure to prove independent commits
and atomic rollback. Database integration coverage is separate and opt-in with
`MYSQL_INTEGRATION=1`; skipped database tests are not evidence of database success.

Original S6 working-tree verification on December 3, 2026, before the branch
dependency recovery documented above:

- Final `pnpm verify`: **all five gates passed** (typecheck, lint, dependency
  boundaries, workspace tests, production builds), in 2m 14s. The default backend
  run passed 2,013 tests and skipped 148 infrastructure-dependent tests. The
  database results below come from a separate explicitly enabled run.
- Scoped Prettier checks and `git diff --check` passed. Lint retains only the
  two existing frontend navigation warnings; no lint errors.
- Supplier, API, archive, module-boundary and shared-independence checks, including
  real MySQL integration: **19 files / 146 tests passed**.
- The two real MySQL persistence suites account for **10 passed tests**, including
  an injected failure after the audit INSERT: both row writes rolled back while
  earlier and later row transactions remained committed.
- Tests used an isolated task-owned MySQL 8.4 container on local port 33316 and
  applied the existing migrations without editing them. Cleanup deletes only the
  suites' randomly generated tenant IDs; the test container is removed afterward.
- The sample workbook itself is parsed by a unit test, guarding documentation drift.
