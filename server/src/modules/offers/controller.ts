import { getMemberOffer } from './application/offer.ts'
import type { GwcReply, GwcRequest } from '../../types/handlers.ts'
import type { GwcApp } from '../../app.ts'

export function createOfferController(app: GwcApp) {
  return {
    detail: async (request: GwcRequest, reply: GwcReply) => {
      const { id } = request.params as { id: string }
      const principal = request.principal!
      const offer = await getMemberOffer(app, {
        id, viewer: { kind: String(principal.kind), id: String(principal.id) }, signal: request.deadlineSignal,
      })
      return reply.send(offer)
    },
  }
}
