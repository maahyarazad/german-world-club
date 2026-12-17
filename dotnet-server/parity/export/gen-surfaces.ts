import { csHeader, csString, jsonFile, textFile } from './emit.ts'
import { loadModule } from './source.ts'
import type { Generator } from './types.ts'

type Surface = { name: string; prefixes: readonly string[]; public: boolean; indexed: boolean; why: string; shell?: boolean }
type Posture = { name: string; public: boolean; indexed: boolean; shell?: boolean }
type AuthConfig = { audience?: string } | undefined

// The audiences a route can declare, plus "no declaration at all" (null). `merchant` and `partner` take the last
// branch of postureFor, which is the one nobody tests unless somebody lists it.
const AUDIENCES: readonly (string | null)[] = ['public', 'member', 'staff', 'merchant', 'partner', null]

// Chosen to hit every branch of postureFor: the root-only prefix, the longest-prefix rule, case folding, a query
// string, a trailing slash, an undeclared path, a percent-encoded path, and the examples the task names.
const URLS: readonly string[] = [
  '/', '/en', '/en/', '/en?lang=en', '/marktplatz', '/marktplatz/', '/marketplace', '/marketplace/123',
  '/robots.txt', '/sitemap.xml', '/media/x', '/events', '/events/', '/events/spring-gala', '/events/spring-gala/register',
  '/EVENTS/x', '/ADMIN', '/admin', '/admin/members', '/konsole', '/konsole/mitglied/threads', '/member/events',
  '/merchant/offers', '/partner/profile', '/referrals/me', '/r/abc12345', '/auth/me', '/api/v1/x', '/about', '/about-us',
  '/impressum', '/imprint', '/magazine/some-article', '/news', '/partners/acme', '/unknown-page', '/some/deeply/nested/path',
  '/events?x=1', '//', '/%61dmin', '/Marktplatz',
]

export const surfaces: Generator = {
  name: 'surfaces',
  generate: async () => {
    const mod = await loadModule<{
      SURFACES: readonly Surface[]
      disallowedPrefixes: () => string[]
      postureFor: (auth: AuthConfig, url: string) => Posture
    }>('server/src/modules/seo/surfaces.ts')

    const table = mod.SURFACES.map((s) => ({
      name: s.name,
      prefixes: [...s.prefixes],
      public: s.public,
      indexed: s.indexed,
      shell: s.shell === true,
      why: s.why,
    }))
    if (new Set(table.map((s) => s.name)).size !== table.length) throw new Error('two surfaces share a name')

    const cases = AUDIENCES.flatMap((audience) =>
      URLS.map((url) => {
        const p = mod.postureFor(audience === null ? undefined : { audience }, url)
        return { audience, url, name: p.name, public: p.public, indexed: p.indexed, shell: p.shell === true }
      }),
    )
    if (cases.length < 60) throw new Error(`only ${cases.length} posture cases; the contract asks for at least 60`)

    const disallowed = mod.disallowedPrefixes()

    const cs = [
      csHeader('server/src/modules/seo/surfaces.ts'),
      'namespace Gwc.Server.Generated;',
      '',
      '/// <summary>One row of the crawl-posture table. `Shell` marks a gated surface whose prefix serves an empty client shell.</summary>',
      'public sealed record Surface(string Name, IReadOnlyList<string> Prefixes, bool Public, bool Indexed, bool Shell, string Why);',
      '',
      '/// <summary>The crawl-posture table, in the order the Node table declares it (ties in the longest-prefix rule keep this order).</summary>',
      'public static class Surfaces',
      '{',
      '    public static readonly IReadOnlyList<Surface> All =',
      '    [',
      ...table.map(
        (s) => `        new(${csString(s.name)}, [${s.prefixes.map(csString).join(', ')}], ${s.public}, ${s.indexed}, ${s.shell}, ${csString(s.why)}),`,
      ),
      '    ];',
      '',
      '    /// <summary>What an undeclared path resolves to: gated, never widened by silence.</summary>',
      '    public static readonly Surface GatedDefault = new("unknown", [], false, false, false, "Undeclared surfaces are treated as gated: silence must never widen exposure");',
      '',
      '    /// <summary>Every prefix a crawler must be told to stay out of, as Node computes it (gated surfaces whose first prefix is not the root).</summary>',
      `    public static readonly IReadOnlyList<string> DisallowedPrefixes = [${disallowed.map(csString).join(', ')}];`,
      '}',
    ].join('\n')

    return [
      textFile('src/Gwc.Server/Generated/Surfaces.g.cs', cs),
      jsonFile('contracts-generated/surfaces.json', {
        surfaces: table,
        gatedDefault: { name: 'unknown', public: false, indexed: false },
        disallowedPrefixes: disallowed,
        cases,
      }),
    ]
  },
}
