/**
 * Every table, and whether the demo seed writes to it.
 *
 * "Seed all the tables" is only a checkable claim if there is one list saying
 * what "all" is. `tests/seed/table-manifest.test.js` compares this against the
 * live schema, so a table added later cannot quietly go unseeded — the failure
 * mode this file exists to prevent.
 *
 * Three categories, because two would force a wrong answer for the middle one.
 */

/**
 * Configuration and domain state. Seeded freely — these rows describe what *is*,
 * and inventing them is the whole point of a demo database.
 */
export const SEEDED = Object.freeze([
  'members',
  'admin_users',
  'admin_permissions',
  'organisations',
  'organisation_users',
  'merchant_locations',
  // Feature 035. The categories are reference data inserted by migration 046; the
  // seeder adds nothing to them, but the manifest must name every table.
  'offer_categories',
  'stores',
  'store_media',
  'offers',
  'offer_media',
  'redemptions',
  'redemption_feedback',
  'events',
  'event_registrations',
  'assets',
  'asset_variants',
  'seo_metadata',
  'legacy_redirects',
  'push_devices',
  'push_test_recipients',
  'job_definitions',
  'device_approvals',
  // Feature 026. A seeded APPROVED device_approvals row implies one known phone
  // for that member (the same inference migration 044's backfill makes), and
  // nothing else does — the history rule. Never a session: those stay unseeded.
  'member_devices',

  // --- Messaging (018) -------------------------------------------------------
  // Content, not credentials. A seeded conversation is a demo inbox that is not
  // empty; nothing here authenticates anybody, so none of it belongs in
  // NEVER_SEEDED.
  'conversations',
  'conversation_participants',
  'messages',

  // --- Marketplace (019) -----------------------------------------------------
  'marketplace_listings',
  'marketplace_vehicle_details',
  'marketplace_property_details',
  'marketplace_job_details',
  'marketplace_general_details',
  'vehicle_features',
  'marketplace_vehicle_features',
  'marketplace_listing_media',
  'marketplace_reports',
  // A record of what a member agreed to, not a credential — so it is seedable.
  // The listing's own terms_version is what pins the version they posted under.
  'marketplace_terms_acceptances',

  // --- Onboarding and threads (009) -----------------------------------------
  'membership_applications',
  'thread_posts',
  'thread_likes',
  'thread_reposts',
  'member_follows',
  'thread_reports',

  // --- Profiles and threads, completed (010) ---------------------------------
  // Content, not credentials. The designation's audit entry follows the
  // history rule (stamped `granted_at`); the row itself is domain state.
  'member_links',
  'member_avatars',
  'member_designations',
  'organisation_profiles',
  'thread_post_media',
  'thread_post_mentions',
  // --- Referral links and XP (feature 018) ------------------------------------
  // None holds a credential: a code names a link and signs nobody in. All four
  // follow the consistent-history rule (src/seed/referrals.ts): a referral only
  // where a seeded member's mobile verification implies one, stamped at it, and
  // exactly one award at the rate in force then. The rate table's one row is the
  // migration's own.
  'referral_links',
  'referrals',
  'xp_entries',
  'referral_xp_rates',
  // Not seeded, but writable in principle: no seeded fact implies a block, a
  // mute or where somebody stopped reading Activity, so the demo leaves them
  // empty (data-model §6). They hold no credential, so NEVER_SEEDED is wrong.
  'member_blocks',
  'member_mutes',
  'member_activity_cursor',
  // Feature 020: when the next message email to a recipient may be sent. No
  // seeded fact implies an email was scheduled, so the demo leaves it empty;
  // it holds no credential, so NEVER_SEEDED would be wrong.
  'message_mail_schedule',

  // --- Push notifications (011) ----------------------------------------------
  // Not seeded: no seeded fact implies a member chose anything, and no row
  // means "both on". Holds no credential, so NEVER_SEEDED would be wrong.
  'member_push_preferences',

  // --- Onboarding Phase 2: profiling (013) ------------------------------------
  // gwc_cities is reference data, populated by the migration itself, not by
  // seed:demo — same status as job_definitions.
  'gwc_cities',
  // The InterNations list, loaded by `load:cities` (also run by seed:dev / seed:demo).
  'world_cities',
  // Not seeded: no seeded fact implies a demo applicant answered the
  // questionnaire, and profiling is domain state, not a credential — the
  // same reasoning as member_blocks/member_push_preferences above.
  'member_profiling',
  // Children of member_profiling (relationship revision): same reasoning, and
  // they may not even be written once their parent is complete.
  'member_profiling_kids',
  'member_profiling_partner',

  // --- City subscription (feature 050) ---------------------------------------
  // `cities` is reference data inserted by migration 051, like gwc_cities: the
  // seeder adds nothing to it, but the manifest must name every table. The four
  // below are domain state, filled by src/seed/{members,threads,marketplace,
  // offers,organisations}.ts under the history rule (a standing only where a
  // seeded fact implies it). They hold no credential.
  'cities',
  'member_cities',
  'organisation_cities',
  'organisation_user_cities',
  'offer_cities',
])

/**
 * History. Seeded, but under one rule.
 *
 * These tables record what happened. Filling them with invented events would
 * make the audit log — the one table nobody may edit — the one table full of
 * fiction, and would leave job runs describing jobs that never ran.
 *
 * **The rule: an entry only where a seeded fact implies one, at that fact's own
 * timestamp.** A member whose status is `locked` gets the entry that locked
 * them, stamped `status_changed_at`. Nothing else.
 */
export const HISTORY = Object.freeze([
  'audit_log',
  // Feature 050. Written by the member_cities trigger itself, never by the seeder
  // directly: a seeded city implies exactly one first-selection entry, at the
  // row's own `chosen_at`.
  'member_city_changes',
  'job_runs',
  'counters',
  // Feature 011: renamed from push_campaigns / push_campaign_recipients. The
  // seed writes neither. A notification is queued work — a seeded one would
  // be *sent* by the next push.deliver tick — and a delivery is a send that
  // happened, which no seeded fact implies (seed/operations.ts).
  'push_notifications',
  'push_deliveries',
  // Feature 012. The seed writes neither: no seeded fact implies a server
  // fault, so under the rule above they get no rows. A seeded fault would be
  // fiction in the one table read as evidence of what actually broke.
  'server_faults',
  'server_fault_suppressions',
])

/**
 * Never written. Each of these holds a live credential.
 *
 * A seeded session is a valid credential that nobody authenticated for, and a
 * seeded reset token is a working password-reset link sitting in a table. That
 * is a security hazard rather than a question of taste, which is why it is a
 * list with a test behind it rather than a convention.
 *
 * They fill themselves the moment somebody signs in, which is the only way they
 * should ever fill.
 */
export const NEVER_SEEDED = Object.freeze({
  sessions: 'a live session — created by signing in, never by a seeder',
  refresh_tokens: 'a live credential that outlives the browser session',
  otp_challenges: 'live one-time codes',
  password_reset_tokens: 'live single-use reset links',
  // Queued mail carries reset links and email codes until it is delivered.
  mail_outbox: 'queued mail holding live reset links and verification codes',
})

/** Every table this manifest accounts for. */
export const ALL_TABLES = Object.freeze([
  ...SEEDED,
  ...HISTORY,
  ...Object.keys(NEVER_SEEDED),
])

/** Tables the seed is allowed to write. */
export const WRITABLE = Object.freeze([...SEEDED, ...HISTORY])

export const isWritable = (table) => WRITABLE.includes(table)
export const isForbidden = (table) => Object.hasOwn(NEVER_SEEDED, table)

/**
 * Bookkeeping tables the manifest deliberately ignores.
 *
 * `schema_migrations` is the migration runner's own ledger. Seeding it would
 * tell the runner that migrations had been applied when they had not, which is
 * the worst available lie to tell a migration system.
 */
export const NOT_APPLICATION_DATA = Object.freeze(['schema_migrations'])
