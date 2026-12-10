-- City subscription (feature 050, specs/050-city-subscription/).
--
-- A Member has exactly one city, chosen at first login and swappable once per
-- UTC calendar month. Threads, Marketplace items and Store Offers carry a city
-- label and a Member sees only their own city's. A Merchant organisation is
-- authorised per city by a Super Admin, and an offer can sit only in cities the
-- organisation holds.
--
-- ADDITIVE, AND IT DELETES NOTHING. The owner's business document says the
-- platform has no live data and "the database can be truncated". That is a
-- permission, not something a migration may rely on: `migrate` runs against
-- whatever DATABASE_URL names, and a migration that removed rows would be one
-- wrong terminal away from doing it to production. So content that exists today
-- keeps `city_id = NULL`, which no Member's city matches, and is simply shown to
-- nobody (research R13). The rules that need a label are triggers that run on
-- INSERT and on entering `active`, never CHECK constraints: a CHECK, even NOT
-- VALID, is evaluated on every later UPDATE of a legacy row, and would stop
-- staff hiding, the expiry job expiring or an author deleting a post that
-- predates the feature.
--
-- Re-runnable: every statement is IF NOT EXISTS, guarded, or CREATE OR REPLACE.
--
-- Triggers in this file, and the rule each one makes impossible to break:
--   member_city_changes_guard    append-only ledger; fills `change_month` (UTC)
--   member_cities_record_change  every city change leaves a ledger row
--   member_cities_guard          no delete; no swap with an active listing
--   thread_posts_city_guard      a post carries its author's city; a reply or
--                                quote shares its parent's
--   thread_posts_state_guard     (extended) a label never changes
--   marketplace_listings_city_guard
--                                a listing is labelled with its owner's city
--                                when it goes live; the label never moves
--   organisation_cities_transition_guard   pending -> authorised | declined,
--                                declined -> pending, nothing else
--   organisation_cities_removal_guard      no removal under an active offer
--   organisation_user_cities_guard         only managers and staff, only
--                                authorised cities
--   offers / offer_cities city rules       a published offer carries at least
--                                one city and every one is authorised
--                                (deferred: checked at COMMIT)
--
-- The monthly limit is a unique constraint on the ledger, not a counter, so it
-- is exact under concurrency, needs no reset on the 1st, and is the audit trail.
--
-- Rollback (development only; nothing else refers to these objects):
--   DROP TRIGGER offers_city_rules ON offers; DROP TRIGGER offers_city_rules_state ON offers;
--   DROP TRIGGER offer_cities_city_rules ON offer_cities;
--   DROP TABLE offer_cities, organisation_user_cities, organisation_cities;
--   ALTER TABLE offers DROP CONSTRAINT offers_id_organisation_key;
--   ALTER TABLE organisation_users DROP CONSTRAINT organisation_users_id_organisation_key;
--   DROP TRIGGER marketplace_listings_city_guard ON marketplace_listings;
--   DROP TRIGGER thread_posts_city_guard ON thread_posts;
--   ALTER TABLE marketplace_listings DROP COLUMN city_id; ALTER TABLE thread_posts DROP COLUMN city_id;
--   (restore thread_posts_state_guard from 027_threads_social.sql)
--   DROP TABLE member_city_changes, member_cities, cities;
--   DROP TYPE city_authorisation; DROP TYPE city_region;
--   and delete the drop-ed functions.

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------

DO $$ BEGIN
  CREATE TYPE city_region AS ENUM (
    'north-central-america', 'latin-america-caribbean', 'europe',
    'middle-east', 'asia', 'africa', 'oceania');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE city_authorisation AS ENUM ('pending', 'authorised', 'declined');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- ---------------------------------------------------------------------------
-- The catalogue
-- ---------------------------------------------------------------------------

-- Reference data, like gwc_cities: inserted here, never written by application
-- code, never truncated by tests. The id is a readable slug (`dubai-ae`): a city
-- is identified by name together with country (spec FR-002), and the owner's list
-- position is `sort_order` so re-ordering the list touches no foreign key.
CREATE TABLE IF NOT EXISTS cities (
  id           text        PRIMARY KEY,
  name         text        NOT NULL,
  country_code char(2)     NOT NULL,
  country_name text        NOT NULL,
  region       city_region NOT NULL,
  sort_order   smallint    NOT NULL UNIQUE,
  CONSTRAINT cities_id_slug CHECK (id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT cities_country_code_iso CHECK (country_code ~ '^[A-Z]{2}$')
);

-- Two cities that share a name can never be confused (FR-002).
CREATE UNIQUE INDEX IF NOT EXISTS cities_identity_idx ON cities (lower(name), country_code);

-- Generated from specs/050-city-subscription/city-catalogue.md by
-- server/src/scripts/generate-city-catalogue.ts. tests/cities/schema.test.ts
-- parses the same file with the same code and compares, so the two cannot drift.
INSERT INTO cities (id, name, country_code, country_name, region, sort_order) VALUES
  ('new-york-city-us', 'New York City', 'US', 'United States', 'north-central-america', 1),
  ('san-francisco-us', 'San Francisco', 'US', 'United States', 'north-central-america', 2),
  ('los-angeles-us', 'Los Angeles', 'US', 'United States', 'north-central-america', 3),
  ('chicago-us', 'Chicago', 'US', 'United States', 'north-central-america', 4),
  ('miami-us', 'Miami', 'US', 'United States', 'north-central-america', 5),
  ('boston-us', 'Boston', 'US', 'United States', 'north-central-america', 6),
  ('washington-d-c-us', 'Washington, D.C.', 'US', 'United States', 'north-central-america', 7),
  ('seattle-us', 'Seattle', 'US', 'United States', 'north-central-america', 8),
  ('austin-us', 'Austin', 'US', 'United States', 'north-central-america', 9),
  ('dallas-us', 'Dallas', 'US', 'United States', 'north-central-america', 10),
  ('houston-us', 'Houston', 'US', 'United States', 'north-central-america', 11),
  ('atlanta-us', 'Atlanta', 'US', 'United States', 'north-central-america', 12),
  ('san-diego-us', 'San Diego', 'US', 'United States', 'north-central-america', 13),
  ('denver-us', 'Denver', 'US', 'United States', 'north-central-america', 14),
  ('phoenix-us', 'Phoenix', 'US', 'United States', 'north-central-america', 15),
  ('las-vegas-us', 'Las Vegas', 'US', 'United States', 'north-central-america', 16),
  ('nashville-us', 'Nashville', 'US', 'United States', 'north-central-america', 17),
  ('charlotte-us', 'Charlotte', 'US', 'United States', 'north-central-america', 18),
  ('philadelphia-us', 'Philadelphia', 'US', 'United States', 'north-central-america', 19),
  ('palm-beach-us', 'Palm Beach', 'US', 'United States', 'north-central-america', 20),
  ('scottsdale-us', 'Scottsdale', 'US', 'United States', 'north-central-america', 21),
  ('honolulu-us', 'Honolulu', 'US', 'United States', 'north-central-america', 22),
  ('toronto-ca', 'Toronto', 'CA', 'Canada', 'north-central-america', 23),
  ('vancouver-ca', 'Vancouver', 'CA', 'Canada', 'north-central-america', 24),
  ('montreal-ca', 'Montreal', 'CA', 'Canada', 'north-central-america', 25),
  ('calgary-ca', 'Calgary', 'CA', 'Canada', 'north-central-america', 26),
  ('ottawa-ca', 'Ottawa', 'CA', 'Canada', 'north-central-america', 27),
  ('victoria-ca', 'Victoria', 'CA', 'Canada', 'north-central-america', 28),
  ('quebec-city-ca', 'Quebec City', 'CA', 'Canada', 'north-central-america', 29),
  ('mexico-city-mx', 'Mexico City', 'MX', 'Mexico', 'north-central-america', 30),
  ('monterrey-mx', 'Monterrey', 'MX', 'Mexico', 'north-central-america', 31),
  ('guadalajara-mx', 'Guadalajara', 'MX', 'Mexico', 'north-central-america', 32),
  ('tijuana-mx', 'Tijuana', 'MX', 'Mexico', 'north-central-america', 33),
  ('cancun-mx', 'Cancún', 'MX', 'Mexico', 'north-central-america', 34),
  ('san-jose-cr', 'San José', 'CR', 'Costa Rica', 'north-central-america', 35),
  ('panama-city-pa', 'Panama City', 'PA', 'Panama', 'north-central-america', 36),
  ('george-town-ky', 'George Town', 'KY', 'Cayman Islands', 'north-central-america', 37),
  ('hamilton-bm', 'Hamilton', 'BM', 'Bermuda', 'north-central-america', 38),
  ('nassau-bs', 'Nassau', 'BS', 'Bahamas', 'north-central-america', 39),
  ('san-juan-pr', 'San Juan', 'PR', 'Puerto Rico', 'north-central-america', 40),
  ('aspen-us', 'Aspen', 'US', 'United States', 'north-central-america', 41),
  ('greenwich-us', 'Greenwich', 'US', 'United States', 'north-central-america', 42),
  ('charleston-us', 'Charleston', 'US', 'United States', 'north-central-america', 43),
  ('naples-us', 'Naples', 'US', 'United States', 'north-central-america', 44),
  ('santa-fe-us', 'Santa Fe', 'US', 'United States', 'north-central-america', 45),
  ('sao-paulo-br', 'São Paulo', 'BR', 'Brazil', 'latin-america-caribbean', 46),
  ('rio-de-janeiro-br', 'Rio de Janeiro', 'BR', 'Brazil', 'latin-america-caribbean', 47),
  ('brasilia-br', 'Brasília', 'BR', 'Brazil', 'latin-america-caribbean', 48),
  ('belo-horizonte-br', 'Belo Horizonte', 'BR', 'Brazil', 'latin-america-caribbean', 49),
  ('curitiba-br', 'Curitiba', 'BR', 'Brazil', 'latin-america-caribbean', 50),
  ('porto-alegre-br', 'Porto Alegre', 'BR', 'Brazil', 'latin-america-caribbean', 51),
  ('florianopolis-br', 'Florianópolis', 'BR', 'Brazil', 'latin-america-caribbean', 52),
  ('buenos-aires-ar', 'Buenos Aires', 'AR', 'Argentina', 'latin-america-caribbean', 53),
  ('santiago-cl', 'Santiago', 'CL', 'Chile', 'latin-america-caribbean', 54),
  ('lima-pe', 'Lima', 'PE', 'Peru', 'latin-america-caribbean', 55),
  ('bogota-co', 'Bogotá', 'CO', 'Colombia', 'latin-america-caribbean', 56),
  ('medellin-co', 'Medellín', 'CO', 'Colombia', 'latin-america-caribbean', 57),
  ('cartagena-co', 'Cartagena', 'CO', 'Colombia', 'latin-america-caribbean', 58),
  ('quito-ec', 'Quito', 'EC', 'Ecuador', 'latin-america-caribbean', 59),
  ('guayaquil-ec', 'Guayaquil', 'EC', 'Ecuador', 'latin-america-caribbean', 60),
  ('montevideo-uy', 'Montevideo', 'UY', 'Uruguay', 'latin-america-caribbean', 61),
  ('punta-del-este-uy', 'Punta del Este', 'UY', 'Uruguay', 'latin-america-caribbean', 62),
  ('asuncion-py', 'Asunción', 'PY', 'Paraguay', 'latin-america-caribbean', 63),
  ('santo-domingo-do', 'Santo Domingo', 'DO', 'Dominican Republic', 'latin-america-caribbean', 64),
  ('punta-cana-do', 'Punta Cana', 'DO', 'Dominican Republic', 'latin-america-caribbean', 65),
  ('kingston-jm', 'Kingston', 'JM', 'Jamaica', 'latin-america-caribbean', 66),
  ('bridgetown-bb', 'Bridgetown', 'BB', 'Barbados', 'latin-america-caribbean', 67),
  ('port-of-spain-tt', 'Port of Spain', 'TT', 'Trinidad and Tobago', 'latin-america-caribbean', 68),
  ('belize-city-bz', 'Belize City', 'BZ', 'Belize', 'latin-america-caribbean', 69),
  ('merida-mx', 'Mérida', 'MX', 'Mexico', 'latin-america-caribbean', 70),
  ('london-gb', 'London', 'GB', 'United Kingdom', 'europe', 71),
  ('paris-fr', 'Paris', 'FR', 'France', 'europe', 72),
  ('monaco-mc', 'Monaco', 'MC', 'Monaco', 'europe', 73),
  ('zurich-ch', 'Zurich', 'CH', 'Switzerland', 'europe', 74),
  ('geneva-ch', 'Geneva', 'CH', 'Switzerland', 'europe', 75),
  ('basel-ch', 'Basel', 'CH', 'Switzerland', 'europe', 76),
  ('lausanne-ch', 'Lausanne', 'CH', 'Switzerland', 'europe', 77),
  ('lugano-ch', 'Lugano', 'CH', 'Switzerland', 'europe', 78),
  ('milan-it', 'Milan', 'IT', 'Italy', 'europe', 79),
  ('rome-it', 'Rome', 'IT', 'Italy', 'europe', 80),
  ('florence-it', 'Florence', 'IT', 'Italy', 'europe', 81),
  ('venice-it', 'Venice', 'IT', 'Italy', 'europe', 82),
  ('turin-it', 'Turin', 'IT', 'Italy', 'europe', 83),
  ('porto-cervo-it', 'Porto Cervo', 'IT', 'Italy', 'europe', 84),
  ('madrid-es', 'Madrid', 'ES', 'Spain', 'europe', 85),
  ('barcelona-es', 'Barcelona', 'ES', 'Spain', 'europe', 86),
  ('marbella-es', 'Marbella', 'ES', 'Spain', 'europe', 87),
  ('valencia-es', 'Valencia', 'ES', 'Spain', 'europe', 88),
  ('ibiza-es', 'Ibiza', 'ES', 'Spain', 'europe', 89),
  ('lisbon-pt', 'Lisbon', 'PT', 'Portugal', 'europe', 90),
  ('porto-pt', 'Porto', 'PT', 'Portugal', 'europe', 91),
  ('cascais-pt', 'Cascais', 'PT', 'Portugal', 'europe', 92),
  ('amsterdam-nl', 'Amsterdam', 'NL', 'Netherlands', 'europe', 93),
  ('rotterdam-nl', 'Rotterdam', 'NL', 'Netherlands', 'europe', 94),
  ('the-hague-nl', 'The Hague', 'NL', 'Netherlands', 'europe', 95),
  ('brussels-be', 'Brussels', 'BE', 'Belgium', 'europe', 96),
  ('antwerp-be', 'Antwerp', 'BE', 'Belgium', 'europe', 97),
  ('luxembourg-city-lu', 'Luxembourg City', 'LU', 'Luxembourg', 'europe', 98),
  ('frankfurt-de', 'Frankfurt', 'DE', 'Germany', 'europe', 99),
  ('munich-de', 'Munich', 'DE', 'Germany', 'europe', 100),
  ('berlin-de', 'Berlin', 'DE', 'Germany', 'europe', 101),
  ('hamburg-de', 'Hamburg', 'DE', 'Germany', 'europe', 102),
  ('dusseldorf-de', 'Düsseldorf', 'DE', 'Germany', 'europe', 103),
  ('vienna-at', 'Vienna', 'AT', 'Austria', 'europe', 104),
  ('salzburg-at', 'Salzburg', 'AT', 'Austria', 'europe', 105),
  ('innsbruck-at', 'Innsbruck', 'AT', 'Austria', 'europe', 106),
  ('copenhagen-dk', 'Copenhagen', 'DK', 'Denmark', 'europe', 107),
  ('stockholm-se', 'Stockholm', 'SE', 'Sweden', 'europe', 108),
  ('gothenburg-se', 'Gothenburg', 'SE', 'Sweden', 'europe', 109),
  ('oslo-no', 'Oslo', 'NO', 'Norway', 'europe', 110),
  ('bergen-no', 'Bergen', 'NO', 'Norway', 'europe', 111),
  ('helsinki-fi', 'Helsinki', 'FI', 'Finland', 'europe', 112),
  ('reykjavik-is', 'Reykjavik', 'IS', 'Iceland', 'europe', 113),
  ('dublin-ie', 'Dublin', 'IE', 'Ireland', 'europe', 114),
  ('edinburgh-gb', 'Edinburgh', 'GB', 'United Kingdom', 'europe', 115),
  ('manchester-gb', 'Manchester', 'GB', 'United Kingdom', 'europe', 116),
  ('cambridge-gb', 'Cambridge', 'GB', 'United Kingdom', 'europe', 117),
  ('oxford-gb', 'Oxford', 'GB', 'United Kingdom', 'europe', 118),
  ('nice-fr', 'Nice', 'FR', 'France', 'europe', 119),
  ('cannes-fr', 'Cannes', 'FR', 'France', 'europe', 120),
  ('saint-tropez-fr', 'Saint-Tropez', 'FR', 'France', 'europe', 121),
  ('aix-en-provence-fr', 'Aix-en-Provence', 'FR', 'France', 'europe', 122),
  ('bordeaux-fr', 'Bordeaux', 'FR', 'France', 'europe', 123),
  ('lyon-fr', 'Lyon', 'FR', 'France', 'europe', 124),
  ('athens-gr', 'Athens', 'GR', 'Greece', 'europe', 125),
  ('thessaloniki-gr', 'Thessaloniki', 'GR', 'Greece', 'europe', 126),
  ('mykonos-gr', 'Mykonos', 'GR', 'Greece', 'europe', 127),
  ('istanbul-tr', 'Istanbul', 'TR', 'Türkiye', 'europe', 128),
  ('ankara-tr', 'Ankara', 'TR', 'Türkiye', 'europe', 129),
  ('prague-cz', 'Prague', 'CZ', 'Czechia', 'europe', 130),
  ('warsaw-pl', 'Warsaw', 'PL', 'Poland', 'europe', 131),
  ('krakow-pl', 'Kraków', 'PL', 'Poland', 'europe', 132),
  ('budapest-hu', 'Budapest', 'HU', 'Hungary', 'europe', 133),
  ('bucharest-ro', 'Bucharest', 'RO', 'Romania', 'europe', 134),
  ('sofia-bg', 'Sofia', 'BG', 'Bulgaria', 'europe', 135),
  ('zagreb-hr', 'Zagreb', 'HR', 'Croatia', 'europe', 136),
  ('split-hr', 'Split', 'HR', 'Croatia', 'europe', 137),
  ('dubrovnik-hr', 'Dubrovnik', 'HR', 'Croatia', 'europe', 138),
  ('ljubljana-si', 'Ljubljana', 'SI', 'Slovenia', 'europe', 139),
  ('belgrade-rs', 'Belgrade', 'RS', 'Serbia', 'europe', 140),
  ('tallinn-ee', 'Tallinn', 'EE', 'Estonia', 'europe', 141),
  ('riga-lv', 'Riga', 'LV', 'Latvia', 'europe', 142),
  ('vilnius-lt', 'Vilnius', 'LT', 'Lithuania', 'europe', 143),
  ('moscow-ru', 'Moscow', 'RU', 'Russia', 'europe', 144),
  ('st-petersburg-ru', 'St. Petersburg', 'RU', 'Russia', 'europe', 145),
  ('dubai-ae', 'Dubai', 'AE', 'United Arab Emirates', 'middle-east', 146),
  ('abu-dhabi-ae', 'Abu Dhabi', 'AE', 'United Arab Emirates', 'middle-east', 147),
  ('sharjah-ae', 'Sharjah', 'AE', 'United Arab Emirates', 'middle-east', 148),
  ('riyadh-sa', 'Riyadh', 'SA', 'Saudi Arabia', 'middle-east', 149),
  ('jeddah-sa', 'Jeddah', 'SA', 'Saudi Arabia', 'middle-east', 150),
  ('dammam-sa', 'Dammam', 'SA', 'Saudi Arabia', 'middle-east', 151),
  ('doha-qa', 'Doha', 'QA', 'Qatar', 'middle-east', 152),
  ('kuwait-city-kw', 'Kuwait City', 'KW', 'Kuwait', 'middle-east', 153),
  ('manama-bh', 'Manama', 'BH', 'Bahrain', 'middle-east', 154),
  ('muscat-om', 'Muscat', 'OM', 'Oman', 'middle-east', 155),
  ('tel-aviv-il', 'Tel Aviv', 'IL', 'Israel', 'middle-east', 156),
  ('jerusalem-il', 'Jerusalem', 'IL', 'Israel', 'middle-east', 157),
  ('amman-jo', 'Amman', 'JO', 'Jordan', 'middle-east', 158),
  ('beirut-lb', 'Beirut', 'LB', 'Lebanon', 'middle-east', 159),
  ('bodrum-tr', 'Bodrum', 'TR', 'Türkiye', 'middle-east', 160),
  ('izmir-tr', 'Izmir', 'TR', 'Türkiye', 'middle-east', 161),
  ('singapore-sg', 'Singapore', 'SG', 'Singapore', 'asia', 162),
  ('hong-kong-hk', 'Hong Kong', 'HK', 'China (Hong Kong SAR)', 'asia', 163),
  ('tokyo-jp', 'Tokyo', 'JP', 'Japan', 'asia', 164),
  ('osaka-jp', 'Osaka', 'JP', 'Japan', 'asia', 165),
  ('kyoto-jp', 'Kyoto', 'JP', 'Japan', 'asia', 166),
  ('fukuoka-jp', 'Fukuoka', 'JP', 'Japan', 'asia', 167),
  ('seoul-kr', 'Seoul', 'KR', 'South Korea', 'asia', 168),
  ('busan-kr', 'Busan', 'KR', 'South Korea', 'asia', 169),
  ('taipei-tw', 'Taipei', 'TW', 'Taiwan', 'asia', 170),
  ('shanghai-cn', 'Shanghai', 'CN', 'China', 'asia', 171),
  ('beijing-cn', 'Beijing', 'CN', 'China', 'asia', 172),
  ('shenzhen-cn', 'Shenzhen', 'CN', 'China', 'asia', 173),
  ('guangzhou-cn', 'Guangzhou', 'CN', 'China', 'asia', 174),
  ('hangzhou-cn', 'Hangzhou', 'CN', 'China', 'asia', 175),
  ('chengdu-cn', 'Chengdu', 'CN', 'China', 'asia', 176),
  ('suzhou-cn', 'Suzhou', 'CN', 'China', 'asia', 177),
  ('nanjing-cn', 'Nanjing', 'CN', 'China', 'asia', 178),
  ('wuhan-cn', 'Wuhan', 'CN', 'China', 'asia', 179),
  ('qingdao-cn', 'Qingdao', 'CN', 'China', 'asia', 180),
  ('macau-mo', 'Macau', 'MO', 'China (Macao SAR)', 'asia', 181),
  ('bangkok-th', 'Bangkok', 'TH', 'Thailand', 'asia', 182),
  ('phuket-th', 'Phuket', 'TH', 'Thailand', 'asia', 183),
  ('chiang-mai-th', 'Chiang Mai', 'TH', 'Thailand', 'asia', 184),
  ('pattaya-th', 'Pattaya', 'TH', 'Thailand', 'asia', 185),
  ('kuala-lumpur-my', 'Kuala Lumpur', 'MY', 'Malaysia', 'asia', 186),
  ('penang-my', 'Penang', 'MY', 'Malaysia', 'asia', 187),
  ('johor-bahru-my', 'Johor Bahru', 'MY', 'Malaysia', 'asia', 188),
  ('jakarta-id', 'Jakarta', 'ID', 'Indonesia', 'asia', 189),
  ('bali-denpasar-id', 'Bali (Denpasar)', 'ID', 'Indonesia', 'asia', 190),
  ('surabaya-id', 'Surabaya', 'ID', 'Indonesia', 'asia', 191),
  ('manila-ph', 'Manila', 'PH', 'Philippines', 'asia', 192),
  ('cebu-city-ph', 'Cebu City', 'PH', 'Philippines', 'asia', 193),
  ('ho-chi-minh-city-vn', 'Ho Chi Minh City', 'VN', 'Vietnam', 'asia', 194),
  ('hanoi-vn', 'Hanoi', 'VN', 'Vietnam', 'asia', 195),
  ('da-nang-vn', 'Da Nang', 'VN', 'Vietnam', 'asia', 196),
  ('mumbai-in', 'Mumbai', 'IN', 'India', 'asia', 197),
  ('delhi-in', 'Delhi', 'IN', 'India', 'asia', 198),
  ('bengaluru-in', 'Bengaluru', 'IN', 'India', 'asia', 199),
  ('hyderabad-in', 'Hyderabad', 'IN', 'India', 'asia', 200),
  ('chennai-in', 'Chennai', 'IN', 'India', 'asia', 201),
  ('pune-in', 'Pune', 'IN', 'India', 'asia', 202),
  ('ahmedabad-in', 'Ahmedabad', 'IN', 'India', 'asia', 203),
  ('kolkata-in', 'Kolkata', 'IN', 'India', 'asia', 204),
  ('jaipur-in', 'Jaipur', 'IN', 'India', 'asia', 205),
  ('goa-panaji-in', 'Goa (Panaji)', 'IN', 'India', 'asia', 206),
  ('karachi-pk', 'Karachi', 'PK', 'Pakistan', 'asia', 207),
  ('lahore-pk', 'Lahore', 'PK', 'Pakistan', 'asia', 208),
  ('islamabad-pk', 'Islamabad', 'PK', 'Pakistan', 'asia', 209),
  ('dhaka-bd', 'Dhaka', 'BD', 'Bangladesh', 'asia', 210),
  ('colombo-lk', 'Colombo', 'LK', 'Sri Lanka', 'asia', 211),
  ('kathmandu-np', 'Kathmandu', 'NP', 'Nepal', 'asia', 212),
  ('tashkent-uz', 'Tashkent', 'UZ', 'Uzbekistan', 'asia', 213),
  ('almaty-kz', 'Almaty', 'KZ', 'Kazakhstan', 'asia', 214),
  ('baku-az', 'Baku', 'AZ', 'Azerbaijan', 'asia', 215),
  ('johannesburg-za', 'Johannesburg', 'ZA', 'South Africa', 'africa', 216),
  ('cape-town-za', 'Cape Town', 'ZA', 'South Africa', 'africa', 217),
  ('durban-za', 'Durban', 'ZA', 'South Africa', 'africa', 218),
  ('pretoria-za', 'Pretoria', 'ZA', 'South Africa', 'africa', 219),
  ('nairobi-ke', 'Nairobi', 'KE', 'Kenya', 'africa', 220),
  ('mombasa-ke', 'Mombasa', 'KE', 'Kenya', 'africa', 221),
  ('lagos-ng', 'Lagos', 'NG', 'Nigeria', 'africa', 222),
  ('abuja-ng', 'Abuja', 'NG', 'Nigeria', 'africa', 223),
  ('accra-gh', 'Accra', 'GH', 'Ghana', 'africa', 224),
  ('kumasi-gh', 'Kumasi', 'GH', 'Ghana', 'africa', 225),
  ('cairo-eg', 'Cairo', 'EG', 'Egypt', 'africa', 226),
  ('alexandria-eg', 'Alexandria', 'EG', 'Egypt', 'africa', 227),
  ('casablanca-ma', 'Casablanca', 'MA', 'Morocco', 'africa', 228),
  ('marrakesh-ma', 'Marrakesh', 'MA', 'Morocco', 'africa', 229),
  ('rabat-ma', 'Rabat', 'MA', 'Morocco', 'africa', 230),
  ('tangier-ma', 'Tangier', 'MA', 'Morocco', 'africa', 231),
  ('tunis-tn', 'Tunis', 'TN', 'Tunisia', 'africa', 232),
  ('algiers-dz', 'Algiers', 'DZ', 'Algeria', 'africa', 233),
  ('addis-ababa-et', 'Addis Ababa', 'ET', 'Ethiopia', 'africa', 234),
  ('kigali-rw', 'Kigali', 'RW', 'Rwanda', 'africa', 235),
  ('dakar-sn', 'Dakar', 'SN', 'Senegal', 'africa', 236),
  ('abidjan-ci', 'Abidjan', 'CI', 'Côte d''Ivoire', 'africa', 237),
  ('dar-es-salaam-tz', 'Dar es Salaam', 'TZ', 'Tanzania', 'africa', 238),
  ('kampala-ug', 'Kampala', 'UG', 'Uganda', 'africa', 239),
  ('lusaka-zm', 'Lusaka', 'ZM', 'Zambia', 'africa', 240),
  ('sydney-au', 'Sydney', 'AU', 'Australia', 'oceania', 241),
  ('melbourne-au', 'Melbourne', 'AU', 'Australia', 'oceania', 242),
  ('brisbane-au', 'Brisbane', 'AU', 'Australia', 'oceania', 243),
  ('perth-au', 'Perth', 'AU', 'Australia', 'oceania', 244),
  ('adelaide-au', 'Adelaide', 'AU', 'Australia', 'oceania', 245),
  ('gold-coast-au', 'Gold Coast', 'AU', 'Australia', 'oceania', 246),
  ('canberra-au', 'Canberra', 'AU', 'Australia', 'oceania', 247),
  ('auckland-nz', 'Auckland', 'NZ', 'New Zealand', 'oceania', 248),
  ('wellington-nz', 'Wellington', 'NZ', 'New Zealand', 'oceania', 249),
  ('queenstown-nz', 'Queenstown', 'NZ', 'New Zealand', 'oceania', 250)
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- A Member's one current city
-- ---------------------------------------------------------------------------

-- One row per Member, so "exactly one city" is the primary key. No row means "no
-- city yet", which is the gate's condition. A satellite and not a column on
-- `members`: that table is the most-queried and the most-guarded, and a
-- `SELECT *` on a path that reaches a response would start carrying it.
CREATE TABLE IF NOT EXISTS member_cities (
  member_id uuid        PRIMARY KEY REFERENCES members (id) ON DELETE RESTRICT,
  city_id   text        NOT NULL REFERENCES cities (id) ON DELETE RESTRICT,
  chosen_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS member_cities_city_idx ON member_cities (city_id);

-- ---------------------------------------------------------------------------
-- The ledger: every selection and swap, append-only
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS member_city_changes (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id    uuid        NOT NULL REFERENCES members (id) ON DELETE RESTRICT,
  -- NULL for a first selection.
  from_city_id text        REFERENCES cities (id) ON DELETE RESTRICT,
  to_city_id   text        NOT NULL REFERENCES cities (id) ON DELETE RESTRICT,
  changed_at   timestamptz NOT NULL,
  -- The first day of changed_at's month in UTC, filled by the guard below. UTC
  -- because one clock gives every Member the same date on every device; a
  -- Member's own time zone would change at the instant of a swap.
  change_month date        NOT NULL,
  -- THE MONTHLY LIMIT. A first selection is a ledger row too, which is how it
  -- uses that month's change with no special case. A second change in the same
  -- month cannot commit, whatever the application does, so two devices swapping
  -- at once cannot both succeed.
  CONSTRAINT member_city_changes_one_per_month UNIQUE (member_id, change_month),
  CONSTRAINT member_city_changes_moved CHECK (from_city_id IS DISTINCT FROM to_city_id)
);

CREATE INDEX IF NOT EXISTS member_city_changes_member_idx
  ON member_city_changes (member_id, changed_at DESC);

-- Why a trigger fills `change_month` and not a generated column: it works whether
-- or not `timestamptz AT TIME ZONE 'UTC'` is immutable on the server's version, and
-- it means a writer can never supply a month that disagrees with `changed_at`.
-- Why it also refuses UPDATE and DELETE: there is no application role to revoke a
-- grant from, so immutability is a trigger (audit_log's mechanism). A support
-- answer to "where was this Member on that date" must not be editable.
CREATE OR REPLACE FUNCTION member_city_changes_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.change_month := (date_trunc('month', NEW.changed_at AT TIME ZONE 'UTC'))::date;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'the city history is append-only';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS member_city_changes_guard ON member_city_changes;
CREATE TRIGGER member_city_changes_guard BEFORE INSERT OR UPDATE OR DELETE ON member_city_changes
  FOR EACH ROW EXECUTE FUNCTION member_city_changes_guard();

-- Every city change leaves a ledger row, written here so that an ad-hoc UPDATE
-- of member_cities cannot change a city with no record and no limit. It also lets
-- the seeder stamp a historical `chosen_at` and get its history entry for free.
CREATE OR REPLACE FUNCTION member_cities_record_change() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.city_id IS NOT DISTINCT FROM OLD.city_id THEN
    RETURN NULL;
  END IF;
  INSERT INTO member_city_changes (member_id, from_city_id, to_city_id, changed_at)
  VALUES (NEW.member_id,
          CASE WHEN TG_OP = 'UPDATE' THEN OLD.city_id END,
          NEW.city_id,
          NEW.chosen_at);
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS member_cities_record_change ON member_cities;
CREATE TRIGGER member_cities_record_change AFTER INSERT OR UPDATE OF city_id ON member_cities
  FOR EACH ROW EXECUTE FUNCTION member_cities_record_change();

-- A Member cannot remove their city, only replace it (FR-003). A swap is refused
-- while the Member has an active Marketplace listing (FR-023): the application
-- reads the list to show it, and this is what makes the refusal hold for every
-- writer. A publish takes this row FOR SHARE first, so the two serialise on it:
-- whichever commits first, the other sees it.
CREATE OR REPLACE FUNCTION member_cities_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a member keeps their city; it can be replaced but not removed'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'member_cities_no_delete';
  END IF;
  IF NEW.member_id IS DISTINCT FROM OLD.member_id THEN
    RAISE EXCEPTION 'a city row belongs to one member for good'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'member_cities_member_fixed';
  END IF;
  IF NEW.city_id IS DISTINCT FROM OLD.city_id THEN
    IF EXISTS (SELECT 1 FROM marketplace_listings l
                WHERE l.owner_id = OLD.member_id AND l.state = 'active') THEN
      RAISE EXCEPTION 'close your active marketplace listings before changing city'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'member_cities_no_open_records';
    END IF;
    -- The moment of the change is the database's, so the ledger's month can never
    -- be a month the application chose.
    NEW.chosen_at := now();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS member_cities_guard ON member_cities;
CREATE TRIGGER member_cities_guard BEFORE UPDATE OR DELETE ON member_cities
  FOR EACH ROW EXECUTE FUNCTION member_cities_guard();

-- ---------------------------------------------------------------------------
-- Threads carry their author's city
-- ---------------------------------------------------------------------------

-- Nullable: posts that predate the feature have no city and are shown to no Member.
ALTER TABLE thread_posts
  ADD COLUMN IF NOT EXISTS city_id text REFERENCES cities (id) ON DELETE RESTRICT;

-- The For-you feed is "top-level posts, newest first" within one city. bench:feed
-- decides whether thread_posts_top_level_idx can now be dropped.
CREATE INDEX IF NOT EXISTS thread_posts_city_top_level_idx
  ON thread_posts (city_id, created_at DESC, id DESC) WHERE reply_to_id IS NULL;

-- A new post is labelled with its author's city, and a conversation lives in one
-- city: a reply has its parent's, a quote its quoted post's. The application
-- already refuses a reply or quote to something the author cannot see, so this
-- only guards every other writer. INSERT only: legacy rows stay updatable.
CREATE OR REPLACE FUNCTION thread_posts_city_guard() RETURNS trigger AS $$
DECLARE
  author_city text;
  other_city  text;
BEGIN
  SELECT city_id INTO author_city FROM member_cities WHERE member_id = NEW.author_id;
  IF NEW.city_id IS NULL OR NEW.city_id IS DISTINCT FROM author_city THEN
    RAISE EXCEPTION 'a thread carries its author''s current city'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'thread_posts_city_is_authors';
  END IF;
  IF NEW.reply_to_id IS NOT NULL THEN
    SELECT city_id INTO other_city FROM thread_posts WHERE id = NEW.reply_to_id;
    IF other_city IS DISTINCT FROM NEW.city_id THEN
      RAISE EXCEPTION 'a reply is in the same city as the post it answers'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'thread_posts_conversation_one_city';
    END IF;
  END IF;
  IF NEW.quote_of_id IS NOT NULL THEN
    SELECT city_id INTO other_city FROM thread_posts WHERE id = NEW.quote_of_id;
    IF other_city IS DISTINCT FROM NEW.city_id THEN
      RAISE EXCEPTION 'a quote is in the same city as the post it quotes'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'thread_posts_conversation_one_city';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS thread_posts_city_guard ON thread_posts;
CREATE TRIGGER thread_posts_city_guard BEFORE INSERT ON thread_posts
  FOR EACH ROW EXECUTE FUNCTION thread_posts_city_guard();

-- 027's guard, extended: a post's city is part of what was said, like its body, and
-- never changes (FR-012), including when its author swaps city.
CREATE OR REPLACE FUNCTION thread_posts_state_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.state IN ('removed', 'deleted') AND NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'thread post % is %, which is final', OLD.id, OLD.state;
  END IF;
  IF NEW.body IS DISTINCT FROM OLD.body
     OR NEW.author_id IS DISTINCT FROM OLD.author_id
     OR NEW.reply_to_id IS DISTINCT FROM OLD.reply_to_id
     OR NEW.root_id IS DISTINCT FROM OLD.root_id
     OR NEW.quote_of_id IS DISTINCT FROM OLD.quote_of_id
     OR NEW.city_id IS DISTINCT FROM OLD.city_id THEN
    -- Nobody edits a post after the fact, staff included (§8: staff moderate,
    -- they do not rewrite).
    RAISE EXCEPTION 'thread posts are not edited after publication';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    NEW.state_changed_at := now();
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Marketplace listings carry their owner's city
-- ---------------------------------------------------------------------------

-- NULL for a draft that has never been published (it takes the owner's city at
-- the moment of publishing, because the label is applied when the item is
-- posted), and for listings that predate the feature.
ALTER TABLE marketplace_listings
  ADD COLUMN IF NOT EXISTS city_id text REFERENCES cities (id) ON DELETE RESTRICT;

-- Member browse is "active listings in my city, newest first".
CREATE INDEX IF NOT EXISTS listings_city_active_idx
  ON marketplace_listings (city_id, created_at DESC, id DESC) WHERE state = 'active';
CREATE INDEX IF NOT EXISTS listings_city_category_active_idx
  ON marketplace_listings (city_id, category, created_at DESC, id DESC) WHERE state = 'active';

-- The label is the owner's current city at the moment a listing goes live (an
-- insert as active, or a draft or expired item being published). A staff restore
-- (hidden -> active) is not that moment: the listing returns to the city it was
-- labelled with. Anywhere else the label does not change. An item that is not a
-- draft must be labelled when it is inserted; a legacy row is never touched by
-- this because nothing here fires on an update that leaves state and label alone.
CREATE OR REPLACE FUNCTION marketplace_listings_city_guard() RETURNS trigger AS $$
DECLARE
  owner_city text;
  going_live boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    going_live := NEW.state = 'active';
    IF NEW.state <> 'draft' AND NEW.city_id IS NULL THEN
      RAISE EXCEPTION 'a listing that is not a draft carries a city'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'listings_city_required';
    END IF;
  ELSE
    going_live := NEW.state = 'active' AND OLD.state IN ('draft', 'expired');
    IF NOT going_live AND NEW.city_id IS DISTINCT FROM OLD.city_id THEN
      RAISE EXCEPTION 'a listing''s city does not change after it is applied'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'listings_city_fixed';
    END IF;
  END IF;

  IF going_live THEN
    SELECT city_id INTO owner_city FROM member_cities WHERE member_id = NEW.owner_id;
    IF NEW.city_id IS NULL OR NEW.city_id IS DISTINCT FROM owner_city THEN
      RAISE EXCEPTION 'a listing goes live in its owner''s current city'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'listings_city_is_owners';
    END IF;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS marketplace_listings_city_guard ON marketplace_listings;
CREATE TRIGGER marketplace_listings_city_guard BEFORE INSERT OR UPDATE ON marketplace_listings
  FOR EACH ROW EXECUTE FUNCTION marketplace_listings_city_guard();

-- ---------------------------------------------------------------------------
-- A Merchant organisation's standing per city
-- ---------------------------------------------------------------------------

-- UNIQUE (id, organisation_id) are for the composite keys below. `id` is already
-- unique on both tables, so neither can fail.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'organisation_users_id_organisation_key') THEN
    ALTER TABLE organisation_users
      ADD CONSTRAINT organisation_users_id_organisation_key UNIQUE (id, organisation_id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'offers_id_organisation_key') THEN
    ALTER TABLE offers
      ADD CONSTRAINT offers_id_organisation_key UNIQUE (id, organisation_id);
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS organisation_cities (
  organisation_id uuid               NOT NULL,
  kind            organisation_kind  NOT NULL DEFAULT 'merchant',
  city_id         text               NOT NULL REFERENCES cities (id) ON DELETE RESTRICT,
  status          city_authorisation NOT NULL DEFAULT 'pending',
  requested_by    uuid               NOT NULL REFERENCES organisation_users (id) ON DELETE RESTRICT,
  requested_at    timestamptz        NOT NULL DEFAULT now(),
  -- Who decided. SET NULL, like onboarding's reviewed_by, because a staff account is
  -- never deleted in production and the audit log keeps the actor either way.
  decided_by      uuid               REFERENCES admin_users (id) ON DELETE SET NULL,
  decided_at      timestamptz,
  PRIMARY KEY (organisation_id, city_id),
  -- Only a merchant can hold a city: a corporate partner is not a Merchant, and a
  -- partner row is refused here rather than remembered in application code.
  CONSTRAINT organisation_cities_org_is_merchant
    FOREIGN KEY (organisation_id, kind) REFERENCES organisations (id, kind),
  CONSTRAINT organisation_cities_kind_fixed CHECK (kind = 'merchant'),
  -- A decision always has a time, and a pending row has none (FR-027).
  CONSTRAINT organisation_cities_decision_recorded CHECK ((status = 'pending') = (decided_at IS NULL))
);

CREATE INDEX IF NOT EXISTS organisation_cities_queue_idx
  ON organisation_cities (status, requested_at);

-- The order is the database's: pending -> authorised | declined, and declined ->
-- pending (asking again). An authorised city leaves only by removal, which has its
-- own guard, so a stray UPDATE cannot quietly strip a city from an organisation
-- that has live offers in it.
CREATE OR REPLACE FUNCTION organisation_cities_transition_guard() RETURNS trigger AS $$
BEGIN
  IF NEW.status = OLD.status THEN
    RETURN NEW;
  END IF;
  IF (OLD.status = 'pending'  AND NEW.status IN ('authorised', 'declined'))
     OR (OLD.status = 'declined' AND NEW.status = 'pending') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'a city request cannot move from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation', CONSTRAINT = 'organisation_cities_transition';
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS organisation_cities_transition_guard ON organisation_cities;
CREATE TRIGGER organisation_cities_transition_guard BEFORE UPDATE ON organisation_cities
  FOR EACH ROW EXECUTE FUNCTION organisation_cities_transition_guard();

-- Removal is allowed only once every offer in the city is inactive (FR-033). An
-- offer is active while it is published and not ended, which includes one
-- scheduled for later (it is about to be live). The guard sits on the row so it
-- holds for a Super Admin, an Owner and an ad-hoc DELETE alike. A publish takes
-- this row FOR SHARE first, so a publish and a removal cannot interleave.
CREATE OR REPLACE FUNCTION organisation_cities_removal_guard() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'authorised' AND EXISTS (
       SELECT 1
         FROM offer_cities oc
         JOIN offers o ON o.id = oc.offer_id
        WHERE oc.organisation_id = OLD.organisation_id
          AND oc.city_id = OLD.city_id
          AND o.state = 'published'
          AND now() < o.valid_until) THEN
    RAISE EXCEPTION 'an authorised city cannot be removed while it has active offers'
      USING ERRCODE = 'restrict_violation', CONSTRAINT = 'organisation_cities_no_active_offers';
  END IF;
  RETURN OLD;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------------------
-- Manager and Staff assignments
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS organisation_user_cities (
  organisation_user_id uuid        NOT NULL,
  organisation_id      uuid        NOT NULL,
  city_id              text        NOT NULL,
  assigned_by          uuid        NOT NULL REFERENCES organisation_users (id) ON DELETE RESTRICT,
  assigned_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_user_id, city_id),
  CONSTRAINT organisation_user_cities_user_fk
    FOREIGN KEY (organisation_user_id, organisation_id)
    REFERENCES organisation_users (id, organisation_id),
  -- Removing a city ends every assignment for it (FR-034).
  CONSTRAINT organisation_user_cities_city_fk
    FOREIGN KEY (organisation_id, city_id)
    REFERENCES organisation_cities (organisation_id, city_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS organisation_user_cities_city_idx
  ON organisation_user_cities (organisation_id, city_id);

-- A Manager or a Staff account (both have Manager authority, clarification
-- 2026-12-10), and only an authorised city. An Owner already has every authorised
-- city, so an assignment for one would mean nothing and is refused.
CREATE OR REPLACE FUNCTION organisation_user_cities_guard() RETURNS trigger AS $$
DECLARE
  user_role   organisation_role;
  city_status city_authorisation;
BEGIN
  SELECT role INTO user_role FROM organisation_users WHERE id = NEW.organisation_user_id;
  IF user_role IS NULL OR user_role NOT IN ('manager', 'staff') THEN
    RAISE EXCEPTION 'only a manager or a staff account is assigned cities'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'organisation_user_cities_role';
  END IF;
  SELECT status INTO city_status FROM organisation_cities
   WHERE organisation_id = NEW.organisation_id AND city_id = NEW.city_id
   FOR SHARE;
  IF city_status IS DISTINCT FROM 'authorised' THEN
    RAISE EXCEPTION 'only an authorised city can be assigned'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'organisation_user_cities_authorised';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS organisation_user_cities_guard ON organisation_user_cities;
CREATE TRIGGER organisation_user_cities_guard BEFORE INSERT ON organisation_user_cities
  FOR EACH ROW EXECUTE FUNCTION organisation_user_cities_guard();

-- ---------------------------------------------------------------------------
-- The cities an offer carries
-- ---------------------------------------------------------------------------

-- A junction, not an array on `offers`: a foreign key per city is impossible on
-- an array. No foreign key to organisation_cities either: a RESTRICT key would
-- also block removal because of INACTIVE offers, which is wrong. An inactive
-- offer keeps its rows as history of where it ran; the rule that matters is the
-- deferred check below.
CREATE TABLE IF NOT EXISTS offer_cities (
  offer_id        uuid NOT NULL,
  city_id         text NOT NULL REFERENCES cities (id) ON DELETE RESTRICT,
  -- The offer's organisation, kept equal to it by the composite key, so the
  -- authorisation can be read without a join.
  organisation_id uuid NOT NULL,
  PRIMARY KEY (offer_id, city_id),
  CONSTRAINT offer_cities_offer_fk
    FOREIGN KEY (offer_id, organisation_id)
    REFERENCES offers (id, organisation_id) ON DELETE CASCADE
);

-- What a Member's offer list reads.
CREATE INDEX IF NOT EXISTS offer_cities_city_idx ON offer_cities (city_id, offer_id);

DROP TRIGGER IF EXISTS organisation_cities_removal_guard ON organisation_cities;
CREATE TRIGGER organisation_cities_removal_guard BEFORE DELETE ON organisation_cities
  FOR EACH ROW EXECUTE FUNCTION organisation_cities_removal_guard();

-- A published offer carries at least one city and every one is authorised for
-- its organisation (FR-028), at COMMIT, so it holds for an ad-hoc write and a
-- screen that was bypassed, and the cities and the state can be written in either
-- order inside one transaction. The check runs when an offer is inserted
-- published or becomes published, and when its cities change while published; a
-- legacy offer is not examined unless something touches one of those.
CREATE OR REPLACE FUNCTION offer_city_rules_check() RETURNS trigger AS $$
DECLARE
  target       uuid;
  offer_org    uuid;
  current_state offer_state;
  unauthorised text;
BEGIN
  IF TG_TABLE_NAME = 'offers' THEN
    target := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    target := OLD.offer_id;
  ELSE
    target := NEW.offer_id;
  END IF;

  SELECT o.organisation_id, o.state INTO offer_org, current_state FROM offers o WHERE o.id = target;
  IF NOT FOUND OR current_state <> 'published' THEN
    RETURN NULL;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM offer_cities WHERE offer_id = target) THEN
    RAISE EXCEPTION 'a published offer carries at least one city'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'offers_published_has_city';
  END IF;

  SELECT string_agg(oc.city_id, ', ' ORDER BY oc.city_id) INTO unauthorised
    FROM offer_cities oc
    LEFT JOIN organisation_cities c
           ON c.organisation_id = offer_org AND c.city_id = oc.city_id
   WHERE oc.offer_id = target
     AND c.status IS DISTINCT FROM 'authorised';
  IF unauthorised IS NOT NULL THEN
    RAISE EXCEPTION 'a published offer can only be in authorised cities (not: %)', unauthorised
      USING ERRCODE = 'check_violation', CONSTRAINT = 'offers_published_city_authorised';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS offers_city_rules ON offers;
CREATE CONSTRAINT TRIGGER offers_city_rules
  AFTER INSERT ON offers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.state = 'published')
  EXECUTE FUNCTION offer_city_rules_check();

DROP TRIGGER IF EXISTS offers_city_rules_state ON offers;
CREATE CONSTRAINT TRIGGER offers_city_rules_state
  AFTER UPDATE OF state ON offers
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.state = 'published' AND OLD.state IS DISTINCT FROM NEW.state)
  EXECUTE FUNCTION offer_city_rules_check();

DROP TRIGGER IF EXISTS offer_cities_city_rules ON offer_cities;
CREATE CONSTRAINT TRIGGER offer_cities_city_rules
  AFTER INSERT OR UPDATE OR DELETE ON offer_cities
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION offer_city_rules_check();
