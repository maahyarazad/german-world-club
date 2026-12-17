# Data access: EF Core 10 over Npgsql

**Status**: decided by the owner on 2026-12-17. It replaces the first choice (Npgsql + Dapper with the Node SQL copied), `research.md` D14.

**Evidence labels.** **[run]** means executed on 2026-12-17 in throwaway probes against PostgreSQL 17.11 (the `timescale/timescaledb-ha:pg17` image in a loopback-only container, database `gwc_scratch_test`) that Node's own migration runner had built from the 51 numbered migrations, on .NET 10.0.400 with EF Core 10.0.16, Npgsql 10.0.4 and `Npgsql.EntityFrameworkCore.PostgreSQL` 10.0.4, **Debug** build. **[known]** means documentation or experience, not run. The probes are not in the repository; the tests that keep each fact true are T034.

## 1. What EF Core does here, and what it does not

- It is the data-access library: typed reads and writes, parameterised by construction, transactions through `Database.BeginTransactionAsync`.
- It does **not** own the schema. `server/migrations/*.sql` stays the only source (spec A-003). There is no `Migrations/` folder, no `Migrate`, no `EnsureCreated`; an architecture test fails on any of them.
- It does **not** replace a database guarantee. **[run]** An EF `SaveChanges` that edits a thread post's body is refused by the trigger (`P0001`, "thread posts are not edited after publication"): EF adds no protection and removes none. Triggers, partial unique indexes, deferred constraint triggers, revoked grants and row locks stay in PostgreSQL (constitution Principle IV).
- Packages: `Microsoft.EntityFrameworkCore` and `.Relational` 10.0.16, `Npgsql.EntityFrameworkCore.PostgreSQL` 10.0.4 (brings Npgsql 10.0.4), `Microsoft.EntityFrameworkCore.Design` 10.0.16 (`PrivateAssets="all"`, scaffolding only), local tool `dotnet-ef` 10.0.16. **[run]** The provider's newest release, 11.0.0, supports only `net11.0`: adding it to a `net10.0` project fails with NU1202, so the 10.x line is pinned. The tool ran at 10.0.0 with a "tool older than runtime" warning; 10.0.16 exists on NuGet and is the pin.

## 2. The model: database-first, generated, committed

> **Where this section and §11 differ, §11 is right.** §2 was written from the scaffolder's raw output; §11 records what the tool does now that it is built (T018, T021, T032): file naming (`<Name>.g.cs`), the context's namespace, columns generated nullable so "unset" can be said (9 of them), `ValueGeneratedNever` for `offers.per_person_limit`, `RowVersion.Of`, and the client-assigned post `Id`. `ModelTool check` reports the current figures: 85 files, 81 entity classes, 32 enums on 49 columns, 2 primary keys restored, 9 constant defaults made nullable, 1 nullable default that writes what it holds.

`GwcDbContext` is a partial class. Its model lives in `src/Gwc.Server/Generated/Model/`, written by `tools/Gwc.ModelTool` (T018): `refresh` scaffolds and completes it, `check` regenerates into a temp directory and compares bytes. T019 runs `check` in `dotnet test`.

What `dotnet ef dbcontext scaffold` gave against the real schema **[run]**: 82 tables mapped to 82 entity types (81 classes plus one untyped join table), in about 4 s; all 32 enum types declared; 16 `citext` columns; 31 partial-index filters; 675 columns. Where it falls short, and what the generator does:

| Gap | Size | The generator |
|---|---|---|
| Enum columns are skipped ("define a CLR enum type and add the property manually") | 49 columns | writes `Enums.g.cs` (32 enums) and, per entity, a `partial class` with the property and its column name |
| A key or unique constraint that includes an enum column is dropped | 5 constraints: `admin_permissions_pkey`, `asset_variants_pkey`, `organisations_id_kind_key`, `seo_metadata_record_type_record_id_key`, `seo_metadata_record_type_slug_key`; two entities (`AdminPermission`, `AssetVariant`) come out keyless | `HasKey` in `OnModelCreatingPartial`. **[run]** over the generated `HasNoKey()`, an insert and an `ExecuteUpdate` by the composite key (`asset_id`, `variant`, `format`) work |
| A table with no primary key | `world_cities` | stays keyless and read-only |
| A two-column join table is mapped as an untyped many-to-many (a skip navigation, no class) | `marketplace_vehicle_features` | left as it is; **not tried**: the vehicle-details slice writes it through the navigation |
| `media` is singularised | `thread_post_media` becomes `ThreadPostMedium` (4 tables) | a design-time `IPluralizer` that leaves `media` alone; `--no-pluralize` is worse, it names row classes `Members` and `Cities` |

**Enums** **[run]**: each PostgreSQL enum is a CLR enum whose members carry `[PgName("label")]`; three `city_region` labels contain hyphens (`middle-east`, `latin-america-caribbean`, `north-central-america`). Each enum is registered twice, on `NpgsqlDataSourceBuilder.MapEnum<T>("pg_name")` and on `UseNpgsql(dataSource, o => o.MapEnum<T>("pg_name"))`; the generated `MapEnums(...)` does both. A filter translates to `m.status = 'active'::member_status`, `ExecuteUpdate` writes an enum, and a hyphenated label round-trips. The scaffolded `HasPostgresEnum` lines and `MapEnum` coexisted without error.

**CLR types the scaffold chose** **[run]**: `uuid` to `Guid`, `timestamptz` to `DateTime`, `date` to `DateOnly`, `text`, `citext` and `bpchar` to `string` (`citext` carries its column type, `bpchar` a fixed length), `int2` to `short`, `int8` to `long`, `numeric` to `decimal`, `bytea` to `byte[]`, `inet` to `IPAddress`, `text[]` to `List<string>`, and `jsonb` to `string` (3 columns: `audit_log.detail`, `mail_outbox.variables`, `members.permissions`). `EnableDynamicJson` is not used, so `GwcJsonContext` stays source-generated.

**Freshness**: a Node migration that adds a column fails `check` until `refresh` is run. That is the alarm working, the same discipline as `data-model.md` A1.1.

## 3. Startup **[run]**, Debug build

Model build 668 ms; first query including the connection 629 ms; second query 3 ms. With a compiled model (`dotnet ef dbcontext optimize`, 85 generated files) 426 ms and 480 ms, same behaviour. Decision: a hosted `ModelWarmUp` pays the cost before `/health/ready` can answer; the compiled model is **not** adopted (it saves about a quarter of a second once and adds a file set to keep fresh). Revisit if a start-time budget is set.

## 4. Reads

- A query that reaches a response ends in `Select(...)` into its own record. `GwcDbContext` is registered with no tracking; `TransactionBehavior` switches a command to tracking.
- **Keyset paging** **[run]**: `EF.Functions.LessThan(ValueTuple.Create(p.CreatedAt, p.Id), ValueTuple.Create(t, id))` translates to `(t.created_at, t.id) < (@t2, @id2)` and executes. Node writes exactly that form in at least five places (offers browse, redemptions mine and report, referrals lists). The OR-expanded form also translates but is not what Node runs; whether PostgreSQL uses a composite index equally well is **not measured**.
- **Text search** **[run]**, SQL only: `EF.Functions.ILike(column, pattern, "\\")` translates to `ILIKE @p ESCAPE '\'`. The person's `%`, `_` and `\` are escaped first. Index use is not measured.
- **The `version` string** stays formatted by PostgreSQL (`to_char`, through `HasDbFunction`) **[known]**, never by .NET; `RowVersionTests` in T034.

## 5. Null comparison: the city boundary

**[run]** `x.CityId == viewerCity`, where `viewerCity` is a null `string?`, compiles to `t.city_id IS NULL`, with or without `UseRelationalNulls()`. In SQL, `NULL = NULL` is not true, and Node's city scope relies on it: an item with no city matches no member, and a member with no city sees nothing. Unguarded, EF would show every city-less item to a city-less viewer. Rule: `InViewerCity` returns no rows when the viewer has no city. **[run]** `viewerCity != null && x.CityId == viewerCity` folds to `FALSE`. `UseRelationalNulls()` is not used; it did not change this case. Pinned by `NullSemanticsTests` and by the city-scope test of T113.

## 6. Transactions and savepoints

**[run]** against the real `thread_post_media_guard`, which compares the post row's `xmin` with `txid_current()`:

| Case | Result |
|---|---|
| user transaction, post then media in two `SaveChanges`, EF default | **fails**, `P0001` "media can only be attached in the transaction that creates the post" |
| same, `AutoSavepointsEnabled = false` | passes |
| no user transaction, post and media in one `SaveChanges` | passes |
| user transaction, post and media in one `SaveChanges`, EF default | **fails**, same error |

Cause **[known]**: since EF Core 5, `SaveChanges` inside a user transaction runs in a savepoint; a row written inside a subtransaction has the subtransaction's id as its `xmin`, which is not `txid_current()`. The failure disappears when, and only when, the flag is switched off; the SAVEPOINT statement itself was not captured (EF does not log it at the level used). It is the same reason `CLAUDE.md` says a seeder must never insert a post's media inside a SAVEPOINT.

Rule: `TransactionBehavior` (T025) sets `AutoSavepointsEnabled = false` on every command's context. A failed `SaveChanges` then aborts the whole PostgreSQL transaction, as Node's `withTransaction` does. A step that must be recoverable (the optional HLS pair in T180) uses an explicit `CreateSavepointAsync` and `RollbackToSavepointAsync` **[known]**. Context pooling is not used: whether the flag survives a pooled context's reset was not tried.

## 7. What EF cannot say, and how it was shown to work

- **Row locks** **[run]**: `Database.SqlQuery<Guid>($"SELECT id AS \"Value\" FROM members WHERE id = {id} FOR UPDATE").ToListAsync()` holds the lock: a second connection gets `55P03` with `FOR UPDATE NOWAIT` and no row with `SKIP LOCKED`. Composing `.FirstOrDefaultAsync()` after it (which adds `LIMIT`) still locks. A scalar `SqlQuery<T>` needs its column aliased `Value`.
- **Advisory lock** **[run]**: `ExecuteSql($"SELECT pg_advisory_xact_lock({key})")`; a second connection's `pg_try_advisory_xact_lock` returns false. A session-level lock (the job runner) needs its own connection, not EF **[known]**.
- **`SET LOCAL`** **[run]**: `SELECT set_config('gwc.suppress_offer_push', {value}, true)` is visible inside the transaction and empty after the commit.
- **`citext`** **[run]**, a member stored as `Probe.Member@Example.INVALID`, looked up as `probe.MEMBER@example.invalid`:

| Lookup | Rows |
|---|---|
| LINQ `m.Email == typed` | 1 |
| `SqlQuery` with the string interpolated as a parameter | **0**: the parameter is `text`, and `citext = text` compares as text |
| `SqlQuery` with `{typed}::citext` | 1 |
| `SqlQuery` with an `NpgsqlParameter` of `NpgsqlDbType.Citext` | 1 |

Rule: a raw parameter compared with a `citext` column is typed or cast, through `Sql/Citext.cs`. The 16 `citext` columns are `admin_users.email`, `events.slug`, `mail_outbox.to_address`, `marketplace_job_details.city`, `marketplace_property_details.city` and `.postal_code`, `marketplace_vehicle_details.make` and `.model`, `members.email` and `.handle`, `offer_categories.slug`, `organisation_users.email`, `organisations.slug`, `seo_metadata.slug`, `thread_post_mentions.handle_as_written` and `vehicle_features.key`.

- Only the interpolated forms (`FromSql`, `SqlQuery`, `ExecuteSql`) are used: they parameterise. The `…Raw` forms are banned by a test.

## 8. Rules and the test that enforces each

| Rule | Test |
|---|---|
| No `…Raw` SQL; `NpgsqlCommand` and `NpgsqlDataSource` only in `Platform/Persistence`, `Platform/Jobs/JobRunner.cs` (the session lock) and `Features/Rag/` (a possible second database and `ai.*` functions) | `PersistenceRulesTests` (T036) |
| No `Migrate`, `EnsureCreated`, `EnsureDeleted`, `Migration` subclass or `Migrations` namespace | `PersistenceRulesTests` |
| No `SELECT *` in a handler, `_Shared` or an interpolated SQL string | `NoSelectStarTests` |
| No entity (`Gwc.Server.Generated.Model`) is a command or query result, a member of one, or registered in `GwcJsonContext` | `EntitiesStayInsideTests` |
| The model equals the database | `ModelFreshnessTests` (T019) |
| Each trap above | T034 |

**Not enforced**: write ownership. A slice can write another domain's table through the shared context; Node's SQL could too. Cross-domain *rules* (visibility, city scope) still live once and are reached through a domain's `Contracts` namespace.

## 9. What was run

| # | Probe | Result |
|---|---|---|
| 1 | scaffold of 82 tables | 4 s; 49 enum columns skipped; 5 constraints dropped; 3 keyless entities (`AdminPermission`, `AssetVariant`, `WorldCity`); one join table untyped |
| 2 | model build, first query, second query | 668 ms, 629 ms, 3 ms (compiled model: 426 ms, 480 ms) |
| 3 | enum filter, `ExecuteUpdate`, hyphenated label | work; `m.status = 'active'::member_status` |
| 4 | enum-bearing composite key restored in a partial | insert and `ExecuteUpdate` work |
| 5 | `citext` lookups | 1, 0, 1, 1 (section 7) |
| 6 | row locks, advisory lock, `set_config` | work (section 7) |
| 7 | savepoint cases | 2 fail, 2 pass (section 6) |
| 8 | EF update of an append-only row | refused by the trigger, `P0001` |
| 9 | null viewer city | `IS NULL`, guarded form `FALSE` (section 5) |
| 10 | row-value keyset, `ILIKE ... ESCAPE` | translate as Node writes them (section 4) |

## 10. Not established

- The generator (`Gwc.ModelTool`) is **not built**; its pieces were run one by one (scaffold, a partial adding an enum property, a restored key), not together. Matching entities to tables by reading the scaffolded context is a design, guarded by the enum-completeness test.
- `HasDbFunction` for `to_char`, and the many-to-many join of `marketplace_vehicle_features`, were not tried.
- Throughput and `bench:feed` budgets against Node are unmeasured (T195); row-value and `ILIKE` index use were read from the generated SQL, not from a query plan.
- Context pooling, a compiled model's interaction with the enum layer, and PostgreSQL versions other than 17 were not tried. Numbers are from a Debug build.
- `statement_timeout` through the connection string is unchanged from the earlier design and was not re-run with EF.

## 11. Findings from building and running it (T021, T032, T034) **[run]**

Against a scratch PostgreSQL 17 with Node's 51 migrations applied. These supersede §2, §10 and the "not tried" lines where they differ.

- **`Gwc.ModelTool` is built** and scaffolds in process (no `dotnet ef` child process), mapping tables to classes from the scaffolder's own `IModel` and not by parsing `ToTable(...)`. Files are `<Name>.g.cs`; entities and enums are `Gwc.Server.Generated.Model`, the context `Gwc.Server.Platform.Persistence`; `MapEnums` is in `Enums.g.cs`. An enum whose name equals an entity is suffixed `Enum` (`AssetVariantEnum`).
- **Unset must be expressible, or a forgotten property is stored as the CLR default.** NOT NULL enum with a default, and NOT NULL `bool`/`int`/`short` with a constant default that is not the CLR default (9 columns: `visible`, `enabled`, `active`, `is_active`, `indexable`, `broadcasts`, `offers`, `legacy_redirects.status`), are generated NULLABLE: null on insert omits the column, an explicit `false` is written. Reads of those columns therefore compare `== true`. Seen failing: a new category came out `visible = false`.
- **A NULLABLE column with a default** (only `offers.per_person_limit`, default 1, NULL = no limit) is `ValueGeneratedNever`, so an explicit NULL is stored; otherwise EF stores 1 and "unlimited" silently becomes "once per person". The generator refuses a nullable enum column with a default.
- **`HasDbFunction`** for the row version works as `RowVersion.Of(updatedAt)` (`to_char(timezone('UTC', x), ...)`); the inner `timezone` call needs a type mapping (use the argument's). It equals Node's own SQL to the microsecond, in any session time zone.
- **A post and its media in one save need the post's `Id` assigned client-side**, or EF cannot link them.
- **Node's `counters.ts` comment is wrong**: it says lowering a limit below `used` is allowed, but `counters_within_limit` refuses it (`23514`). The port follows the database.
- Still untried: the many-to-many join of `marketplace_vehicle_features`, context pooling, a compiled model with the enum layer.
