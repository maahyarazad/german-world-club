import { requestCity, requestCities, listStanding } from './application/request.ts'
import type { MerchantActor } from './application/request.ts'
import { assignCities, listTeam } from './application/assign.ts'
import { removeCity } from './application/remove.ts'
import type { GwcReply, GwcRequest } from '../../types/handlers.ts'
import type { GwcApp } from '../../app.ts'

/**
 * Request and reply shaping for a merchant organisation's cities. The rules live in `application/`.
 *
 * The organisation, the account and its role all come from the principal, which `10-auth` reads from the
 * database on this request: nothing here takes an organisation from the URL or the body, so another
 * organisation's rows cannot be named.
 */
export function createMerchantCitiesController(app: GwcApp) {
  const organisationId = (request: GwcRequest) => String(request.principal!.organisationId)
  const actor = (request: GwcRequest): MerchantActor => ({
    userId: String(request.principal!.id),
    role: request.principal!.role as MerchantActor['role'],
    requestId: request.id,
  })

  return {
    standing: async (request: GwcRequest, reply: GwcReply) =>
      reply.send(await listStanding(app, { organisationId: organisationId(request), actor: actor(request), signal: request.deadlineSignal })),

    request: async (request: GwcRequest, reply: GwcReply) => {
      const { cityId } = request.body as { cityId: string }
      const { created, city } = await requestCity(app, { organisationId: organisationId(request), actor: actor(request), cityId })
      return reply.code(created ? 201 : 200).send(city)
    },

    // Several cities at once. 201 when anything was requested, 200 when every city was already on its way
    // (nothing was created), the same convention as the single route's 201 and 200.
    requestMany: async (request: GwcRequest, reply: GwcReply) => {
      const { cityIds } = request.body as { cityIds: string[] }
      const result = await requestCities(app, { organisationId: organisationId(request), actor: actor(request), cityIds })
      return reply.code(result.requested.length > 0 ? 201 : 200).send(result)
    },

    remove: async (request: GwcRequest, reply: GwcReply) => {
      const { cityId } = request.params as { cityId: string }
      const { userId, role, requestId } = actor(request)
      await removeCity(app, { organisationId: organisationId(request), cityId, actor: { kind: 'merchant', userId, role, requestId } })
      return reply.code(204).send()
    },

    team: async (request: GwcRequest, reply: GwcReply) =>
      reply.send(await listTeam(app, { organisationId: organisationId(request), actor: actor(request), signal: request.deadlineSignal })),

    assign: async (request: GwcRequest, reply: GwcReply) => {
      const { userId } = request.params as { userId: string }
      const { cityIds } = request.body as { cityIds: string[] }
      return reply.send(await assignCities(app, { organisationId: organisationId(request), actor: actor(request), userId, cityIds }))
    },
  }
}
