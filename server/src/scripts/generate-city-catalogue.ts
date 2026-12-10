/**
 * Generates the `cities` INSERT block for migration 051 from the owner's list
 * (feature 050, `specs/050-city-subscription/city-catalogue.md`).
 *
 *   node src/scripts/generate-city-catalogue.ts            # print the SQL
 *   node src/scripts/generate-city-catalogue.ts --check    # parse and validate only
 *
 * The parser and the validation are exported so `tests/cities/schema.test.ts`
 * can compare the migration to the catalogue with the very same code: the two
 * cannot drift without a test failing.
 *
 * A city is identified by its name together with its country (spec FR-002), so
 * the id is a readable slug `<ascii-name>-<iso2>` and not the list position,
 * which is the owner's ordering and may change.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import path from 'node:path'

export type CityRegion =
  | 'north-central-america'
  | 'latin-america-caribbean'
  | 'europe'
  | 'middle-east'
  | 'asia'
  | 'africa'
  | 'oceania'

export type CatalogueCity = {
  id: string
  name: string
  countryCode: string
  countryName: string
  region: CityRegion
  sortOrder: number
}

/** The owner's headings, in the order the list is supplied. */
const REGION_HEADINGS: Record<string, { region: CityRegion; count: number }> = {
  'North America & Central America': { region: 'north-central-america', count: 45 },
  'Latin America & Caribbean': { region: 'latin-america-caribbean', count: 25 },
  Europe: { region: 'europe', count: 75 },
  'Middle East': { region: 'middle-east', count: 16 },
  Asia: { region: 'asia', count: 54 },
  Africa: { region: 'africa', count: 25 },
  Oceania: { region: 'oceania', count: 10 },
}

/**
 * ISO 3166-1 alpha-2 for every country label the list uses, spelled exactly as
 * the list spells it. Hong Kong and Macao are labelled as the owner supplied
 * them and carry their own ISO codes. An unmapped label throws: a typo in the
 * list must not become a silently wrong code.
 */
export const COUNTRY_CODES: Record<string, string> = {
  Algeria: 'DZ', Argentina: 'AR', Australia: 'AU', Austria: 'AT', Azerbaijan: 'AZ',
  Bahamas: 'BS', Bahrain: 'BH', Bangladesh: 'BD', Barbados: 'BB', Belgium: 'BE',
  Belize: 'BZ', Bermuda: 'BM', Brazil: 'BR', Bulgaria: 'BG', Canada: 'CA',
  'Cayman Islands': 'KY', Chile: 'CL', China: 'CN', 'China (Hong Kong SAR)': 'HK',
  'China (Macao SAR)': 'MO', Colombia: 'CO', 'Costa Rica': 'CR', "Côte d'Ivoire": 'CI',
  Croatia: 'HR', Czechia: 'CZ', Denmark: 'DK', 'Dominican Republic': 'DO', Ecuador: 'EC',
  Egypt: 'EG', Estonia: 'EE', Ethiopia: 'ET', Finland: 'FI', France: 'FR', Germany: 'DE',
  Ghana: 'GH', Greece: 'GR', Hungary: 'HU', Iceland: 'IS', India: 'IN', Indonesia: 'ID',
  Ireland: 'IE', Israel: 'IL', Italy: 'IT', Jamaica: 'JM', Japan: 'JP', Jordan: 'JO',
  Kazakhstan: 'KZ', Kenya: 'KE', Kuwait: 'KW', Latvia: 'LV', Lebanon: 'LB', Lithuania: 'LT',
  Luxembourg: 'LU', Malaysia: 'MY', Mexico: 'MX', Monaco: 'MC', Morocco: 'MA', Nepal: 'NP',
  Netherlands: 'NL', 'New Zealand': 'NZ', Nigeria: 'NG', Norway: 'NO', Oman: 'OM',
  Pakistan: 'PK', Panama: 'PA', Paraguay: 'PY', Peru: 'PE', Philippines: 'PH', Poland: 'PL',
  Portugal: 'PT', 'Puerto Rico': 'PR', Qatar: 'QA', Romania: 'RO', Russia: 'RU', Rwanda: 'RW',
  'Saudi Arabia': 'SA', Senegal: 'SN', Serbia: 'RS', Singapore: 'SG', Slovenia: 'SI',
  'South Africa': 'ZA', 'South Korea': 'KR', Spain: 'ES', 'Sri Lanka': 'LK', Sweden: 'SE',
  Switzerland: 'CH', Taiwan: 'TW', Tanzania: 'TZ', Thailand: 'TH', 'Trinidad and Tobago': 'TT',
  Tunisia: 'TN', Türkiye: 'TR', Uganda: 'UG', 'United Arab Emirates': 'AE',
  'United Kingdom': 'GB', 'United States': 'US', Uruguay: 'UY', Uzbekistan: 'UZ',
  Vietnam: 'VN', Zambia: 'ZM',
}

/** `São Paulo` → `sao-paulo`; `Bali (Denpasar)` → `bali-denpasar`. */
export function slugify(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * Parses the catalogue's tables. Throws on anything that does not add up (a
 * gap in the numbering, a region total that differs from its heading, an
 * unknown country, a repeated city), so a bad edit fails here and not in the
 * database.
 */
export function parseCatalogue(markdown: string): CatalogueCity[] {
  const cities: CatalogueCity[] = []
  let current: { region: CityRegion; count: number } | null = null
  let inRegion = 0

  const closeRegion = () => {
    if (current && inRegion !== current.count) {
      throw new Error(`Region ${current.region} has ${inRegion} cities, its heading says ${current.count}`)
    }
  }

  for (const line of markdown.split('\n')) {
    const heading = /^## (.+?) — (\d+)\s*$/.exec(line)
    if (heading) {
      closeRegion()
      const def = REGION_HEADINGS[heading[1]!]
      if (!def) throw new Error(`Unknown region heading: ${heading[1]}`)
      if (def.count !== Number(heading[2])) {
        throw new Error(`Heading for ${heading[1]} says ${heading[2]}, expected ${def.count}`)
      }
      current = def
      inRegion = 0
      continue
    }
    const row = /^\| (\d+) \| (.+?) \| (.+?) \|\s*$/.exec(line)
    if (!row || !current) continue

    const sortOrder = Number(row[1])
    const name = row[2]!.trim()
    const countryName = row[3]!.trim()
    const countryCode = COUNTRY_CODES[countryName]
    if (!countryCode) throw new Error(`No ISO code for country "${countryName}" (city ${name})`)
    if (sortOrder !== cities.length + 1) {
      throw new Error(`Numbering gap: expected ${cities.length + 1}, found ${sortOrder} (${name})`)
    }
    cities.push({
      id: `${slugify(name)}-${countryCode.toLowerCase()}`,
      name,
      countryCode,
      countryName,
      region: current.region,
      sortOrder,
    })
    inRegion += 1
  }
  closeRegion()

  if (cities.length !== 250) throw new Error(`Expected 250 cities, parsed ${cities.length}`)
  const ids = new Set(cities.map((c) => c.id))
  if (ids.size !== cities.length) throw new Error('Two cities produced the same id')
  const identities = new Set(cities.map((c) => `${c.name.toLowerCase()}|${c.countryCode}`))
  if (identities.size !== cities.length) throw new Error('A city name and country is repeated')
  return cities
}

function sqlText(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

/** The `INSERT` block pasted into migration 051 (re-runnable: `ON CONFLICT DO NOTHING`). */
export function toSql(cities: CatalogueCity[]): string {
  const values = cities
    .map(
      (c) =>
        `  (${sqlText(c.id)}, ${sqlText(c.name)}, ${sqlText(c.countryCode)}, ` +
        `${sqlText(c.countryName)}, ${sqlText(c.region)}, ${c.sortOrder})`,
    )
    .join(',\n')
  return (
    'INSERT INTO cities (id, name, country_code, country_name, region, sort_order) VALUES\n' +
    `${values}\nON CONFLICT (id) DO NOTHING;\n`
  )
}

export function readCatalogue(): CatalogueCity[] {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const file = path.resolve(here, '../../../specs/050-city-subscription/city-catalogue.md')
  return parseCatalogue(readFileSync(file, 'utf8'))
}

// Run only when executed directly, never when a test imports the parser.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const cities = readCatalogue()
  if (process.argv.includes('--check')) {
    console.log(`city catalogue OK: ${cities.length} cities`)
  } else {
    process.stdout.write(toSql(cities))
  }
}
