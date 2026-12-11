import fp from 'fastify-plugin'
import { z } from 'zod'
import {
  citySlugSchema, organisationCitySchema, organisationCityListSchema, requestCityBodySchema,
  requestCitiesBodySchema, requestCitiesResultSchema, assignCitiesBodySchema, teamListSchema, teamMemberSchema,
} from '@gwc/contracts/cities'
import { createMerchantCitiesController } from './controller.ts'
import type { FastifyReply } from 'fastify'
import type { GwcApp } from '../../app.ts'

/**
 * A merchant organisation's cities (feature 050, contracts/merchant-cities-api.md).
 *
 *   GET  /merchant/cities    the organisation's standing per city (an Owner sees every status; a Manager
 *                            or Staff account only the authorised cities assigned to them)
 *   POST /merchant/cities    the Owner asks for a city
 *   POST /merchant/cities/requests          the Owner asks for several cities in one action (cities already on their
 *                                           way are reported, not refused); the single route stays for older app builds
 *   DELETE /merchant/cities/:cityId         the Owner cancels, clears or removes a city (409 while an offer is active there)
 *   GET  /merchant/team                     the Owner's view of the organisation's accounts and their cities
 *   PUT  /merchant/team/:userId/cities      the Owner replaces a Manager's or Staff account's assigned cities
 *
 * Merchant audience only: a partner organisation is not a Merchant and holds no city. Which role may do
 * what is decided in the handler from the account's role as the database has it, because the posture
 * vocabulary has no per-role vocabulary for organisations. The answers name an organisation's own
 * standing and are personal to it, so they are `private, no-store`.
 */
export default fp(
  async function merchantCityRoutes(app: GwcApp) {
    const controller = createMerchantCitiesController(app)
    const read = { auth: { audience: 'merchant' }, budget: 'member-read', rateLimit: app.bucket('member-api') } as const
    const write = { auth: { audience: 'merchant' }, budget: 'member-write', rateLimit: app.bucket('write-heavy') } as const

    app.addHook('onSend', async (request, reply: FastifyReply, payload) => {
      const path = request.url.split('?')[0] ?? ''
      if (path.startsWith('/merchant/cities') || path.startsWith('/merchant/team')) reply.header('cache-control', 'private, no-store')
      return payload
    })

    app.get('/merchant/cities', {
      config: read, onRequest: app.guard, schema: { response: { 200: organisationCityListSchema } },
    }, controller.standing)

    app.post('/merchant/cities', {
      config: write, onRequest: app.guard,
      schema: { body: requestCityBodySchema, response: { 200: organisationCitySchema, 201: organisationCitySchema } },
    }, controller.request)

    // Static, and a POST: it cannot meet `DELETE /merchant/cities/:cityId`, which is a different method.
    app.post('/merchant/cities/requests', {
      config: write, onRequest: app.guard,
      schema: { body: requestCitiesBodySchema, response: { 200: requestCitiesResultSchema, 201: requestCitiesResultSchema } },
    }, controller.requestMany)

    app.delete('/merchant/cities/:cityId', {
      config: write, onRequest: app.guard,
      schema: { params: z.object({ cityId: citySlugSchema }), response: { 204: z.null() } },
    }, controller.remove)

    app.get('/merchant/team', {
      config: read, onRequest: app.guard, schema: { response: { 200: teamListSchema } },
    }, controller.team)

    // PUT, and idempotent: the body is the whole set, so repeating it changes nothing.
    app.put('/merchant/team/:userId/cities', {
      config: write, onRequest: app.guard,
      schema: { params: z.object({ userId: z.string().uuid() }), body: assignCitiesBodySchema, response: { 200: teamMemberSchema } },
    }, controller.assign)
  },
  { name: 'merchant-city-routes', dependencies: ['auth', 'rate-limit'] },
)
