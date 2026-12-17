# Owner-supplied reference files

`Problems.cs` and `ProblemResults.cs` are the two C# files the owner supplied on 2026-12-17, saved **verbatim**.
They are reference copies: nothing here is compiled (there is no project in this folder, so an editor shows
unresolved-namespace hints). They are the **input** of T024; the code that ships is built from them and from
`../problem-responses.reference.cs`.

- `Problems.cs` is the .NET problem catalogue. 73 entries; compared with `packages/contracts/src/errors.ts` on
  2026-12-17 and equal in type URI, title and status. It is hand-written on purpose; `ProblemCatalogueTests` (T023)
  keeps it equal to `errors.ts` from then on. `Problem` and `Problems` are used **unchanged**. Only its `ProblemResponse`
  record and `ProblemExtensions` class are replaced, because a body with extension members and `errors[]` cannot be a
  five-member sealed record.
- `ProblemResults.cs` writes a problem as a response. It is replaced by the typed family in `../problem-responses.reference.cs`
  (`ProblemResponse` and 13 sealed subtypes, `ProblemStyle`, `ProblemResult`), which keeps its `ToResult` extension and its
  Minimal APIs `IResult`, drops the MVC `ToActionResult`, and writes what the Node server writes: `charset=utf-8`, a `detail`
  chosen as `detailFor` does, the raw request target for `instance`, `requestId`, `errors[]`, the typed extras, `Retry-After`,
  and Node's second body family (hand-built, `application/json`, no `requestId`). Every outcome is in `../problem-responses.md`.

If these files change, change this folder first; the copy in `dotnet-server` follows.
