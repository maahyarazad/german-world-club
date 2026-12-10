import fp from 'fastify-plugin'
import { z } from 'zod'
import { citySlugSchema, cityDecisionBodySchema, cityRequestListSchema, cityRequestRowSchema, CITY_AUTHORISATIONS } from '@gwc/contracts/cities'
import { createMerchantCitiesStaffController } from './staff-controller.ts'
import type { FastifyReply } from 'fastify'
import type { GwcApp } from '../../app.ts'

/**
 * Staff handling of merchant city requests (feature 050, contracts/merchant-cities-api.md), Super Admin only.
 *
 *   GET /admin/merchant-cities?status=&cursor=                      the queue, oldest first
 *   PUT /admin/merchant-cities/:organisationId/:cityId/decision     authorise or decline
 *   DELETE /admin/merchant-cities/:organisationId/:cityId           remove an authorised city (409 while an offer is active there)
 *
 * Module `merchant_offers`: `read` for the queue, `edit` for a decision, each narrowed in the handler to a
 * Super Admin. None is `anyStaff`. There is no staff route to request a city on an organisation's behalf:
 * asking is the Owner's, by design.
 */
export default fp(
  async function merchantCityStaffRoutes(app: GwcApp) {
    const controller = createMerchantCitiesStaffController(app)
    const gate = (flag: 'read' | 'edit') => ({
      auth: { audience: 'staff', module: 'merchant_offers', flag }, budget: 'admin-read', rateLimit: app.bucket('admin-api'),
    } as const)

    app.addHook('onSend', async (request, reply: FastifyReply, payload) => {
      if ((request.url.split('?')[0] ?? '').startsWith('/admin/merchant-cities')) reply.header('cache-control', 'private, no-store')
      return payload
    })

    app.get('/admin/merchant-cities', {
      config: gate('read'), onRequest: app.guard,
      schema: {
        querystring: z.object({
          status: z.enum(CITY_AUTHORISATIONS).optional(),
          cursor: z.string().max(300).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
        response: { 200: cityRequestListSchema },
      },
    }, controller.queue)

    app.put('/admin/merchant-cities/:organisationId/:cityId/decision', {
      config: gate('edit'), onRequest: app.guard,
      schema: {
        params: z.object({ organisationId: z.string().uuid(), cityId: citySlugSchema }),
        body: cityDecisionBodySchema,
        response: { 200: cityRequestRowSchema },
      },
    }, controller.decide)

    app.delete('/admin/merchant-cities/:organisationId/:cityId', {
      config: gate('edit'), onRequest: app.guard,
      schema: { params: z.object({ organisationId: z.string().uuid(), cityId: citySlugSchema }), response: { 204: z.null() } },
    }, controller.remove)
  },
  { name: 'merchant-city-staff-routes', dependencies: ['auth', 'rate-limit'] },
)
