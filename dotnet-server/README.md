# dotnet-server

The platform API rewritten on **ASP.NET Core 10** (Minimal APIs on Kestrel, one vertical slice per use case, CQRS through `DispatchR.Mediator`, EF Core over Npgsql). It is a **second implementation of the same API** that lives beside the Fastify server in `server/`; it replaces nothing until the owner flips a domain to it, and `server/` and its deploy job are untouched.

Everything about *why* is in `specs/052-dotnet-server/` (`spec.md`, `plan.md`, `research.md`, `data-model.md`, `contracts/`, `quickstart.md`, `tasks.md`). This file is only what you need at the keyboard.

`deploy/` is reserved for the owner's instruction. It is empty on purpose: no deploy workflow or script is part of this feature.

## The touch boundary

Nothing else in the repository is edited by this work (`plan.md`, "Project Structure"). `tools/check-touch-boundary.sh` enforces it.

| Path | Rule |
|------|------|
| `dotnet-server/**`, `specs/052-dotnet-server/**` | created and edited by this feature |
| `server/**`, `client/**`, `expo-client/**`, `packages/**` | **never modified** (read by the parity exporters) |
| root `package.json`, `package-lock.json`, `.gitignore`, `CLAUDE.md` | **never modified**; a `CLAUDE.md` section is a proposal for the owner, not an edit |
| `.specify/memory/constitution.md` | amended once, by the owner's instruction, to 5.0.0 on 2026-12-17; the check allow-lists that exact path and nothing else under `.specify/` |
| `.github/workflows/deploy-*.yml` | **never modified**; no deploy workflow is authored |
| `.github/workflows/dotnet-server-ci.yml` | optional and new; the owner decides (spec Q5) |

## Commands that work today

Run from the repository root. The .NET SDK is pinned by `global.json` (10.0.400, roll forward within the 10.0.4xx patches).

```bash
dotnet build dotnet-server/Gwc.slnx -c Release          # 0 warnings, 0 errors: warnings are errors here
dotnet test  dotnet-server/Gwc.slnx -c Release          # no tests exist yet; they arrive with the tasks that need them
(cd dotnet-server && dotnet tool restore)                # the pinned dotnet-ef 10.0.16
bash dotnet-server/tools/check-touch-boundary.sh         # fails when anything outside the boundary changed
bash dotnet-server/tools/check-touch-boundary.test.sh    # 27 cases, in a throwaway git repository
(cd dotnet-server/parity && npm install && npm test && npm run typecheck)   # standalone, NOT an npm workspace
```

Build gates that are on from the first commit: warnings are errors; the Request Delegate Generator diagnostics `RDG002`, `RDG004` to `RDG013` are errors (so a handler it cannot compile fails the build); and `BannedSymbols.txt` forbids `DateTime.UtcNow`/`Now`, `DateTimeOffset.UtcNow`/`Now` (inject `TimeProvider`), `new HttpClient()` (use `IHttpClientFactory`) and `Task.Result`/`Task.Wait`. A project that has a real need for one of these sets `<EnforceBannedApis>false</EnforceBannedApis>` in its own csproj, where the diff shows it.

The generated contracts (T010 to T017), from `dotnet-server/parity`:

```bash
npm run export          # runs every generator and writes contracts-generated/ and src/Gwc.Server/Generated/ (not Model/)
npm run export:check    # regenerates into a temp directory and compares byte for byte, and the file lists; no git involved
```

A generator returns its files and never writes; only `export/run-all.ts` writes or compares. A committed file in those folders that no generator produces fails the check, unless something else records it and `RECORDED` in `run-all.ts` says so (`shapes.node.json`, `vectors/csrf.json`, `vectors/argon2.json`). The exporters import `packages/contracts/src/*.ts` and a few `server/src/config/*` modules by relative path (read-only), so the repository's own `npm ci` must have run.

Everything the later phases add (the parity suites, `npm run owner`, the publish profile, the supervisor smoke test) is described in `specs/052-dotnet-server/quickstart.md` and appears here when its task lands.

## Layout

```
dotnet-server/
  Gwc.slnx
  Directory.Build.props      shared build settings and gates
  Directory.Packages.props   every package version, chosen in one place
  BannedSymbols.txt
  global.json  .config/dotnet-tools.json
  src/Gwc.Server/            the web project (an empty application plus Generated/*.g.cs so far)
  tests/Gwc.Server.Tests/    behaviour tests (xunit, Microsoft.AspNetCore.Mvc.Testing)
  tests/Gwc.Architecture.Tests/   rules about the code itself (NetArchTest.Rules)
  parity/                    standalone TypeScript harness: the generators (export/) and, later, the two servers compared over HTTP
  contracts-generated/       what the generators record from Node: problems, config tables, surfaces, vectors
  tools/                     check-touch-boundary.sh (+ boundary-base.txt) and, later, the model generator
  deploy/                    reserved for the owner's instruction; empty
```

## Package versions

Chosen once, in `Directory.Packages.props`. **[pkg]** = read from the package's own page (versions and dates in `research.md`); **[latest]** = the newest stable release that restores on `net10.0`, looked up on 2026-12-17 with `dotnet package search` and the NuGet index.

| Package | Version | Source and note |
|---------|---------|-----------------|
| `DispatchR.Mediator`, `DispatchR.Mediator.Abstractions` | 2.3.1 | **[pkg]**. Never the package id `DispatchR`, which is a different library. |
| `Microsoft.EntityFrameworkCore`, `.Relational` | 10.0.16 | **[pkg]** 2026-12-17, and its behaviour was run (`specs/052-dotnet-server/contracts/data-access.md`). |
| `Npgsql.EntityFrameworkCore.PostgreSQL` | 10.0.4 | **[pkg]** 2026-12-17. Brings Npgsql 10.0.4. **Not** 11.x: it supports only `net11.0` and fails restore with NU1202. |
| `Microsoft.EntityFrameworkCore.Design` | 10.0.16 | scaffolding only; the project that uses it sets `PrivateAssets="all"`. |
| `dotnet-ef` (local tool) | 10.0.16 | `.config/dotnet-tools.json`; `dotnet ef --version` prints `10.0.16`. |
| `NSec.Cryptography` | 26.4.0 | **[pkg]**. Needs native libsodium; proven by spike S5. |
| `Konscious.Security.Cryptography.Argon2` | 1.3.1 | **[pkg]**, provisional until the owner's Argon2 census (T088). |
| `NetVips` | 3.2.0 | **[pkg]** |
| `NetVips.Native.linux-x64`, `NetVips.Native.osx-arm64` | 8.18.8 | **[pkg]**; the second is for development on a Mac. |
| `StackExchange.Redis` | 3.5.15 | **[latest]** |
| `Polly.Core`, `Polly.Extensions` | 8.9.1 | **[latest]**. `Polly.Core` is the v8 pipeline package; `Polly.Extensions` adds the DI registration. |
| `Serilog.AspNetCore` | 10.0.0 | **[latest] not taken**: 11.0.1 pulls `System.Text.Json` 11.0.0, which has two high-severity advisories, and NuGet audit warnings are errors here. The 10.x line is used. |
| `FluentValidation`, `FluentValidation.DependencyInjectionExtensions` | 12.2.0 | **[latest]** |
| `MailKit` | 5.1.1 | **[latest]** |
| `FirebaseAdmin` | 3.7.1 | **[latest]**. Behaviour on `net10.0` is spike S11. |
| `Cronos` | 0.13.0 | **[latest]** |
| `libphonenumber-csharp` | 9.0.45 | **[latest]**. Its metadata is its own release; spike S13 compares it with the Node library. |
| `System.Text.Json`, `Microsoft.Extensions.DependencyModel` | 10.0.16 | **transitive pins**: GHSA-jhxf-6qff-p2jg and GHSA-mr7c-36pq-2g89 (denial of service; fixed in 10.0.16) affect every earlier 10.0.x. See `specs/052-dotnet-server/spike-results.md`. |
| `xunit` | 2.9.3 | **[latest]** |
| `xunit.runner.visualstudio` | 3.1.5 | run with xunit 2.9.3 on 2026-12-17 and passed. 4.0.2 also exists and was not tried. |
| `Microsoft.NET.Test.Sdk` | 18.13.0 | **[latest]** |
| `Microsoft.AspNetCore.Mvc.Testing` | 10.0.16 | the major must equal the runtime it hosts; the 11.x on NuGet is the wrong one. |
| `NetArchTest.Rules` | 1.3.2 | **[latest]** |
| `Microsoft.CodeAnalysis.BannedApiAnalyzers` | 5.6.0 | **[latest]**; proven to fail the build for each banned symbol. |

## Runtime note

The machine this was set up on has runtime 10.0.11, which is inside the vulnerable range of the two advisories above (10.0.0 to 10.0.15). That is acceptable for a development machine on loopback and not for the deployed process; the publish task (T184) must bundle 10.0.16 or later. Details are in `specs/052-dotnet-server/spike-results.md`.

## Owner actions still open

The owner's deploy instruction (nothing here assumes one); the production Argon2 parameter census (T088); the libvips (LGPL) and ffmpeg/libx264 (GPL) licence decisions (`research.md` D19); which commit `tools/boundary-base.txt` should name (it currently names the tip of the branch the work started from); and whether to add CI (spec Q5). The full list is kept current by task T197.
