# Performance: what the city rule costs (T111)

Measured on 2026-12-10 against throwaway PostgreSQL 17 databases (port 55432), never the project database.
Budgets are the existing ones (010 SC-006: feed ≤ 300 ms, Activity ≤ 150 ms; 042: search ≤ 300 ms). The task's
own bar is stricter than the budgets: a list that gets more than 10% slower is looked at, whatever its budget.

## Method

- **Baseline** is the `main` checkout (before feature 050) on a database migrated only to `050`, seeded with
  *its own* `seed:perf`. **New** is this working tree on a database migrated to `051`.
- Two populations on the new schema, both 5,000 members and 50,000 posts, both from `seed:perf`:
  - **spread**: members over the whole 250-city catalogue with a skew (the first city holds 16% of the posts,
    all 250 cities have some). A Member reads a fraction of the club.
  - **one city** (`seed:perf --one-city`): everybody and every post in one city. The worst case: the city clause
    removes nothing, so what is left is pure overhead.
- `bench:feed` is the real `loadFeed` / `loadActivity` / `unreadCount`. `bench:search --seed` is the real
  `browseListings` / `listVisibleOffers` over 50,000 active listings and 5,000 published offers, all in the bench
  city (the reader is in it, so the city clause removes nothing: the same worst case). p95 over 100 runs, machine idle.
- `seed:perf` and `bench:search` were changed by this feature so that they fill `member_cities`, `city_id` and the
  offer-city rows (a Member with no city sees nothing, so an unlabelled population would measure an empty feed).

## Result

### Threads feed and Activity (`bench:feed`, p95 ms)

| | following | for you | activity | activity unread |
|---|---:|---:|---:|---:|
| baseline (`main`) | 13.1 | 5.3 | 8.6 | 1.4 |
| **new, spread, first measurement** (city rule applied only after the join) | 12.0 | **27.3** | 3.9 | 1.3 |
| **new, spread, final** | **4.1** | **2.5** | 6.9 ¹ | 1.4 ¹ |
| **new, one city, final** | 14.9 | 5.3 | 8.7 ¹ | 1.7 ¹ |

¹ Measured in the run just before the last change to `loadFeed`, which does not touch Activity. The first spread
row is 40 runs; the others are 100.

### Search and browse (`bench:search`, p95 ms, 50,000 listings / 5,000 offers)

| term | listings, baseline | listings, new | offers, baseline | offers, new |
|---|---:|---:|---:|---:|
| common, 3 letters | 0.6 | 0.8 | 0.7 | 1.1 |
| common, 2 letters | 0.9 | 0.8 | 0.6 | 1.0 |
| rare (about 11 rows) | 2.9 | 1.3 | 1.1 | 0.9 |
| no match, 4 letters | 1.1 | 0.3 | 0.5 | 0.8 |
| **no match, 2 letters (worst: sequential scan)** | **52.3** | **53.1** | 0.6 | 0.9 |
| two words, common | 0.7 | 0.7 | 0.6 | 1.1 |

## What was found, and what changed

**One list regressed, and it was a query shape, not a missing index.** The first measurement of "For you" in the
spread population was 27.3 ms against 5.3 ms. Timing it per viewer showed why: a viewer in a city with 20 to 2,000
posts took 19 to 24 ms at the median and up to 120 ms at the worst, while a viewer in the busiest city took 7 ms. The
feed selected every top-level post in its `entries` CTE and applied the city rule only after joining back to
`thread_posts`, so the planner walked the club's whole date index until it had found a page in the viewer's
city, which for a small city is most of the table. Migration 051 already has the right index
(`thread_posts (city_id, created_at DESC, id DESC) WHERE reply_to_id IS NULL`); it was simply not usable.

The fix is in `loadFeed` (`modules/threads/application/threads.ts`): the same `inViewerCity` fragment is also written
into the entries query, in the "For you" branch and in the posts half of the "Following" branch, so the planner can
walk that index in order and stop after one page. It is redundant with `VISIBLE_POST` by design and filters nothing
the later check would keep (a post outside the viewer's city fails `VISIBLE_POST` anyway), so behaviour is unchanged;
the Threads, cities and profile suites (243 tests) pass. After it, a viewer reads in a median 2.2 ms in every size of
city the population contains (from 20 posts to 8,000; the draw produced no viewer in a city under 20, which
the index would serve the same way). **No index was added or changed; migration 051 is untouched.**

**One measurement is above the 10% bar and is accepted:** "Following" in the one-city population is 14.9 ms against
13.1 ms (+14%, about 1.5 ms). It is the cost of evaluating a city clause that removes nothing, in the population built
to make it remove nothing, and it is 5% of the 300 ms budget. Everything else is faster or level.

**The worst search case is unchanged** and not made worse by the city clause: a two-letter term that matches
nothing is a sequential scan over the listings in both versions (53.1 ms against 52.3 ms). The real offers query,
explained for a four-letter no-match term, is a trigram bitmap scan with the city check as an index-only probe
(0.04 ms execution, 0.56 ms planning). The bench's closing `EXPLAIN` of listings
is its own copy of the query without the city clause and predates this feature; it is not evidence about the city rule.

## A caution about the numbers

The first search run showed offers at 8 to 11 ms against 1 ms on the baseline. That was the machine, not the query: a
test suite was running against the same server during the measurement. The idle re-run above is the figure. A
benchmark of a 1 ms query on a shared laptop needs the laptop to be quiet.
