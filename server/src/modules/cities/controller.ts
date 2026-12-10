import { listCities } from './application/catalogue.ts'
import { readMemberCity } from './application/member-city.ts'
import { changeCity } from './application/change-city.ts'
import { listCityChanges, DEFAULT_PAGE } from './application/city-changes.ts'
import type { ChangeCityRequest } from '@gwc/contracts/cities'
import type { GwcReply, GwcRequest } from '../../types/handlers.ts'
import type { GwcApp } from '../../app.ts'

/** Request and reply shaping for the city routes. The rules live in `application/`. */
export function createCitiesController(app: GwcApp) {
  return {
    /** The same list behind the Member, merchant and staff doors. */
    catalogue: async (request: GwcRequest, reply: GwcReply) =>
      reply.send({ cities: await listCities(app, request.deadlineSignal) }),

    memberCity: async (request: GwcRequest, reply: GwcReply) =>
      reply.send(await readMemberCity(app.pg, String(request.principal!.id))),

    change: async (request: GwcRequest, reply: GwcReply) =>
      reply.send(await changeCity(app, {
        memberId: String(request.principal!.id),
        body: request.body as ChangeCityRequest,
        requestId: request.id,
        signal: request.deadlineSignal,
      })),

    /** Support's lookup of a Member's city history (staff, `members.read`). */
    changes: async (request: GwcRequest, reply: GwcReply) => {
      const { cursor, limit } = (request.query ?? {}) as { cursor?: string; limit?: number }
      return reply.send(await listCityChanges(app, {
        memberId: (request.params as { id: string }).id,
        cursor, limit: limit ?? DEFAULT_PAGE, signal: request.deadlineSignal,
      }))
    },
  }
}
