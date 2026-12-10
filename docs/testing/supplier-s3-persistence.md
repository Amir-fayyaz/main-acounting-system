# Supplier S3 persistence

## Migration and deployment

`apps/backend/drizzle/0010_sour_jubilee.sql` and its snapshot/journal entry were generated with `pnpm --filter @accounting-saas/backend db:generate`. Apply through the normal migration runner. MySQL 8.0.16+ is required for enforced CHECK constraints; verification used MySQL 8.4.

This additive migration creates `suppliers` and its indexes. It does not alter existing tables or rewrite data. The database enforces non-null ownership, tenant-unique case-insensitive codes, tenant-unique optional identification numbers, exact active/inactive status, and positive revision. Multiple absent identification numbers are stored as NULL and allowed. Code collation is explicitly case-insensitive and accent-sensitive; normalized-name collation is binary so the shared normalizer owns text folding.

The adapter uses `scopedDatabase` for transaction participation, `assertTenantOwnership` for explicit tenant arguments and aggregates, and `tenantEq` for every SELECT/count/UPDATE. There is no system-level supplier access. Updates compare tenant, id, and expected revision in one statement. Duplicate failures are translated inside the adapter by a bounded five-object cause walk; only the reported unique-key name is classified. Primary-key duplicates remain generic conflicts. Unknown or rejected write failures are sanitized persistence errors. Driver messages and causes are not attached to translated errors.

The existing in-memory double now raises the same supplier duplicate classes for insert/update. Its existing explicit tenant arguments remain its read boundary. Application and API wiring/handling are S4/S5 work and are not changed here.

## Rollback plan

1. Stop supplier writes and roll application instances back to the preceding release. Leave `suppliers` in place. An unused additive table is compatible with the preceding application and preserves all supplier data.
2. Keep the migration journal and generated files intact. Reapplying the same release must remain a no-op. MySQL DDL implicitly commits: a transaction rollback does not undo table/index creation.
3. If physical removal is necessary, first export the complete supplier table (including tenant, revision, contact data, and timestamps), verify the backup can be restored, and check for all later references and migrations. Removal loses supplier master data and must be treated as an explicitly scheduled destructive operation.
4. Implement physical removal as a new forward migration generated from a reviewed schema change. Remove only supplier-owned structures after dependent references are resolved. Never delete or rewrite migration-journal rows to simulate rollback.
5. If deployment fails between CREATE TABLE and CREATE INDEX, stop rollout and inspect the actual table/index and migration status. Preserve any rows. Reconcile the failed DDL with the migration operator before retrying; do not blindly rerun CREATE TABLE or mark the migration applied while its index is missing.

The tests never execute rollback DDL, drop tables, or edit the migration journal. Teardown deletes only rows under the two random tenant ids allocated by the supplier suite.

## Search behavior and query plans

The `(tenant_id, normalized_name)` B-tree supports prefix ranges. Contains searches cannot seek to an arbitrary substring with a B-tree; they scan only entries belonging to the selected tenant. No full-text engine or external search dependency is introduced. The adapter normalizes the query using the shared Persian normalizer and uses bound INSTR arguments, so `%`, `_`, and backslashes are literal search text.

The current port also searches code and identification number and sorts by code/id. For that OR query the optimizer can prefer the tenant/code index; it still restricts the scan to the tenant. Measure tenant size and latency before introducing a different search structure. The integration suite checks both the normalized-name index and the actual adapter SELECT/count plans without forcing an index.

Observed on MySQL 8.4, with two current-tenant rows and 300 other-tenant rows:

```text
Supplier search EXPLAIN {
  pattern: 'شرکت%',
  type: 'range',
  key: 'suppliers_tenant_normalized_name_index',
  rows: 1,
  extra: 'Using where; Using index'
}
Supplier search EXPLAIN {
  pattern: '%کیمیا%',
  type: 'ref',
  key: 'suppliers_tenant_normalized_name_index',
  rows: 2,
  extra: 'Using where; Using index'
}
Supplier adapter EXPLAIN { type: 'ref', key: 'suppliers_tenant_code_unique', rows: 2 }
Supplier adapter EXPLAIN { type: 'ref', key: 'suppliers_tenant_code_unique', rows: 2 }
```

## Real verification output

Run against a dedicated integration database with a migration account allowed to create the existing fiscal-year triggers. The initial run with the container's ordinary application account stopped in existing migration 0002 because binary logging requires additional trigger privileges. A fresh database with the migration account passed the entire migration history, including S3. No existing migration was changed.

```sh
MYSQL_INTEGRATION=1 pnpm --filter @accounting-saas/backend test \
  test/supplier-persistence.e2e-spec.ts --reporter=verbose --disableConsoleIntercept
```

Database connection overrides were supplied for the isolated local MySQL container. Actual output:

```text
✓ enforces raw duplicate keys, nullable identification, tenant ownership and status
✓ translates both unique keys on insert and update to the supplier class and code
✓ isolates every read, rejects foreign writes and fails closed without scope
✓ leaves exactly one row after concurrent creations of the same code
✓ compares and swaps revisions and participates in the ambient transaction
✓ searches normalized text and literal wildcards within a tenant and records the index plan

Test Files  1 passed (1)
     Tests  6 passed (6)
Start at  17:47:57
Duration  5.70s
```

The first successful integration run applied the full journal to an empty database. Separately, the checked-in SQL for migrations 0000–0009 was applied to another empty database, a tenant row was inserted, and then the generated 0010 SQL was executed. The tenant name/revision were asserted unchanged and the suppliers table was verified present. This check did not modify a journal or drop tables:

```text
PASS: generated S3 migration applies after 0000–0009 with existing tenant data preserved.
```

Additional checks: supplier/module-boundary specs passed (91 tests), backend type checking passed, `db:check` passed, and root lint passed with two existing frontend navigation warnings. The full default backend suite also passed:

```text
Test Files  151 passed | 19 skipped (170)
     Tests  1991 passed | 144 skipped (2135)
Duration  61.42s
```

MySQL integration above was limited to the new supplier suite. The default run skips infrastructure-dependent specs; it is not evidence that every existing MySQL integration suite passed.
