import fp from 'fastify-plugin'
import { z } from 'zod'
import { cityCatalogueSchema, memberCitySchema, changeCityRequestSchema, cityChangeListSchema } from '@gwc/contracts/cities'
import { MAX_PAGE } from './application/city-changes.ts'
import { createCitiesController } from './controller.ts'
import type { FastifyReply } from 'fastify'
import type { GwcApp } from '../../app.ts'

/**
 * The city catalogue and a Member's own city (feature 050, contracts/member-city-api.md).
 *
 * The Member's three routes declare `city: true`: they pass the approval and profiling
 * gates and are the only member routes that pass the city gate without a city, because
 * they are how one is chosen. `/member`, `/merchant` and `/admin` are already declared
 * gated and never indexed in seo/surfaces.ts, so these inherit that posture.
 *
 * The catalogue is reference data (nothing about anyone), served once per audience so a
 * route's posture says who may read it. A response naming a Member's city is
 * `private, no-store`: it is personal, and a cached copy would show a stale city.
 */
export default fp(
  async function cityRoutes(app: GwcApp) {
    const controller = createCitiesController(app)
    const memberRead = { auth: { audience: 'member', city: true }, budget: 'member-read', rateLimit: app.bucket('member-api') } as const
    const memberWrite = { auth: { audience: 'member', city: true }, budget: 'member-write', rateLimit: app.bucket('write-heavy') } as const
    const merchantRead = { auth: { audience: 'merchant' }, budget: 'member-read', rateLimit: app.bucket('member-api') } as const
    const staffRead = { auth: { audience: 'staff', anyStaff: true }, budget: 'admin-read', rateLimit: app.bucket('admin-api') } as const

    app.addHook('onSend', async (request, reply: FastifyReply, payload) => {
      const path = request.url.split('?')[0] ?? ''
      if (path === '/member/city') reply.header('cache-control', 'private, no-store')
      else if (path.endsWith('/city-changes')) reply.header('cache-control', 'private, no-store')
      else if (path === '/member/city-catalogue') reply.header('cache-control', 'private, max-age=3600')
      else if (path === '/merchant/city-catalogue' || path === '/admin/city-catalogue') {
        reply.header('cache-control', 'private, max-age=3600')
      }
      return payload
    })

    app.get(
      '/member/city-catalogue',
      { config: memberRead, onRequest: app.guard, schema: { response: { 200: cityCatalogueSchema } } },
      controller.catalogue,
    )
    app.get(
      '/member/city',
      { config: memberRead, onRequest: app.guard, schema: { response: { 200: memberCitySchema } } },
      controller.memberCity,
    )
    app.put(
      '/member/city',
      {
        config: memberWrite, onRequest: app.guard,
        schema: { body: changeCityRequestSchema, response: { 200: memberCitySchema } },
      },
      controller.change,
    )

    app.get(
      '/merchant/city-catalogue',
      { config: merchantRead, onRequest: app.guard, schema: { response: { 200: cityCatalogueSchema } } },
      controller.catalogue,
    )
    // Support's answer to "where was this Member on that date" (FR-037). Read-only on `members.read`; the
    // body is the ledger and nothing else of the Member.
    app.get(
      '/admin/members/:id/city-changes',
      {
        config: {
          auth: { audience: 'staff', module: 'members', flag: 'read' },
          budget: 'admin-read', rateLimit: app.bucket('admin-api'),
        },
        onRequest: app.guard,
        schema: {
          params: z.object({ id: z.string().uuid() }),
          querystring: z.object({
            cursor: z.string().max(200).optional(),
            limit: z.coerce.number().int().min(1).max(MAX_PAGE).optional(),
          }),
          response: { 200: cityChangeListSchema },
        },
      },
      controller.changes,
    )
    app.get(
      '/admin/city-catalogue',
      { config: staffRead, onRequest: app.guard, schema: { response: { 200: cityCatalogueSchema } } },
      controller.catalogue,
    )
  },
  { name: 'city-routes', dependencies: ['auth', 'rate-limit'] },
)
