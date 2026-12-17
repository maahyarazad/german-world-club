import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { csHeader, csString, textFile } from './emit.ts'
import { loadModule, repoRoot } from './source.ts'
import type { Generator } from './types.ts'

type ApprovedCountry = { dialingCode: string; maxPriceAed: number; zones: readonly string[] }

/** Not migrations, and why (see node-drift-notes.md, T193). Anything else that is not numbered fails the run. */
const NOT_MIGRATIONS = new Set(['delete-member.sql', 'local'])
const NUMBERED = /^\d{3}_[a-z0-9_]+\.sql$/

function expectedMigrations(): string[] {
  const files: string[] = []
  for (const entry of readdirSync(resolve(repoRoot, 'server/migrations'), { withFileTypes: true })) {
    if (NOT_MIGRATIONS.has(entry.name)) continue
    if (!entry.isFile() || !NUMBERED.test(entry.name)) {
      throw new Error(`server/migrations/${entry.name} is neither a numbered migration nor a known exclusion; decide which before generating`)
    }
    files.push(entry.name)
  }
  files.sort()
  const prefixes = files.map((f) => f.slice(0, 3))
  if (new Set(prefixes).size !== prefixes.length) throw new Error('two migrations share a number')
  return files
}

/** A price as a C# decimal literal. Exponent notation or a sign would be a surprise, so they fail. */
function decimalLiteral(n: number): string {
  const s = String(n)
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`price ${s} is not a plain decimal`)
  return s + 'm'
}

function stringSet(name: string, values: Iterable<string>): string {
  const sorted = [...values]
  return `    public static readonly FrozenSet<string> ${name} = new[]\n    {\n${sorted.map((v) => `        ${csString(v)},`).join('\n')}\n    }.ToFrozenSet(StringComparer.Ordinal);`
}

export const migrationsAndSms: Generator = {
  name: 'migrations-sms',
  generate: async () => {
    const migrations = expectedMigrations()
    const migrationsCs = [
      csHeader('server/migrations/*.sql (excluding delete-member.sql and local/)'),
      'namespace Gwc.Server.Generated;',
      '',
      '/// <summary>',
      '/// The migrations Node\'s runner applies, in order. The .NET server never migrates (EF Core is database-first);',
      '/// at boot it checks that every one of these is recorded as applied and refuses to start otherwise.',
      '/// </summary>',
      'public static class ExpectedMigrations',
      '{',
      `    public static readonly IReadOnlyList<string> Files =\n    [\n${migrations.map((m) => `        ${csString(m)},`).join('\n')}\n    ];`,
      '}',
    ].join('\n')

    const gen = await loadModule<{
      APPROVED_COUNTRIES: readonly ApprovedCountry[]
      KNOWN_DIALING_CODES: ReadonlySet<string>
      BUILD_META: Record<string, number | string>
    }>('server/src/integrations/sms-countries.generated.ts')
    const consts = await loadModule<{
      NANP_US_AREA_CODES: ReadonlySet<string>
      BLOCKED_DIALING_CODES: ReadonlySet<string>
    }>('server/src/integrations/sms-countries.constants.ts')

    const meta = gen.BUILD_META
    const metaInts = ['acceptedZoneCount', 'codeCount', 'unmappableCount', 'nanpZoneCount', 'blockedCount', 'knownCodeCount'] as const
    for (const k of metaInts) if (!Number.isInteger(meta[k])) throw new Error(`BUILD_META.${k} is not an integer`)
    if (gen.APPROVED_COUNTRIES.length !== meta.codeCount) throw new Error('BUILD_META.codeCount does not match APPROVED_COUNTRIES')
    if (gen.KNOWN_DIALING_CODES.size !== meta.knownCodeCount) throw new Error('BUILD_META.knownCodeCount does not match KNOWN_DIALING_CODES')

    const approved = gen.APPROVED_COUNTRIES.map(
      (c) => `        new(${csString(c.dialingCode)}, ${decimalLiteral(c.maxPriceAed)}, [${c.zones.map(csString).join(', ')}]),`,
    )
    const smsCs = [
      csHeader('server/src/integrations/sms-countries.generated.ts and sms-countries.constants.ts'),
      'using System.Collections.Frozen;',
      '',
      'namespace Gwc.Server.Generated;',
      '',
      '/// <summary>A dialing code the club sends SMS to, the dearest price among its zones, and the zones.</summary>',
      'public sealed record ApprovedCountry(string DialingCode, decimal MaxPriceAed, IReadOnlyList<string> Zones);',
      '',
      '/// <summary>',
      '/// The data of the SMS country policy (precedence is the gateway\'s: the blocked set, then the US-only +1 area codes,',
      '/// then the approved list). Converted from the Node files, which are themselves converted from another project\'s',
      '/// build and never hand-edited; do not edit this one either.',
      '/// </summary>',
      'public static class SmsCountries',
      '{',
      '    public static readonly IReadOnlyList<ApprovedCountry> Approved =',
      '    [',
      ...approved,
      '    ];',
      '',
      '    /// <summary>Every dialing code the zone map can identify, approved or not. Only tells a refused real country from an unknown one; never permits a send.</summary>',
      stringSet('KnownDialingCodes', gen.KNOWN_DIALING_CODES),
      '',
      '    /// <summary>NANP area codes assigned to the United States. Fail-closed: a +1 number outside this set is refused (Canada shares +1).</summary>',
      stringSet('NanpUsAreaCodes', consts.NANP_US_AREA_CODES),
      '',
      '    /// <summary>The seed of the sanctions denylist; SMS_BLOCKED_COUNTRIES REPLACES it at run time.</summary>',
      stringSet('BlockedDialingCodes', consts.BLOCKED_DIALING_CODES),
      '',
      `    public const int AcceptedZoneCount = ${meta.acceptedZoneCount};`,
      `    public const int ApprovedCodeCount = ${meta.codeCount};`,
      `    public const int KnownCodeCount = ${meta.knownCodeCount};`,
      `    public const decimal MaxApprovedPriceAed = ${decimalLiteral(Number(meta.maxApprovedPriceAed))};`,
      '}',
    ].join('\n')

    return [
      textFile('src/Gwc.Server/Generated/ExpectedMigrations.g.cs', migrationsCs),
      textFile('src/Gwc.Server/Generated/SmsCountries.g.cs', smsCs),
    ]
  },
}
