import { PROBLEMS } from '@gwc/contracts/errors'
import type { CityDecision } from '@gwc/contracts/cities'
import { forbidden } from '../../authz/require-permission.ts'
import { decideCity, listQueue } from './application/decide.ts'
import { removeCity } from './application/remove.ts'
import type { GwcReply, GwcRequest } from '../../types/handlers.ts'
import type { GwcApp } from '../../app.ts'

export const DEFAULT_QUEUE_PAGE = 50

/**
 * Request and reply shaping for staff handling merchant city requests. The rules live in `application/`.
 *
 * The posture vocabulary has no "superadmin only", so each route declares the module `merchant_offers` and
 * this refuses everyone else, as the dashboard figures and the offer main-media door do. A plain staff
 * member holding the grant gets past the gate and stops here, and the refusal is audited.
 */
export function createMerchantCitiesStaffController(app: GwcApp) {
  const superAdminOnly = async (request: GwcRequest, target: { targetType?: string; targetId?: string } = {}) => {
    if (request.permissions?.isSuperadmin) return
    await app.auditDenial(request, { requiredPermission: 'superadmin', ...target })
    throw forbidden(PROBLEMS.INSUFFICIENT_PERMISSION, 'Only a super admin may handle city requests.')
  }

  return {
    queue: async (request: GwcRequest, reply: GwcReply) => {
      await superAdminOnly(request)
      const q = (request.query ?? {}) as { status?: 'pending' | 'authorised' | 'declined'; cursor?: string; limit?: number }
      return reply.send(await listQueue(app, {
        status: q.status ?? 'pending', cursor: q.cursor, limit: q.limit ?? DEFAULT_QUEUE_PAGE, signal: request.deadlineSignal,
      }))
    },

    remove: async (request: GwcRequest, reply: GwcReply) => {
      const { organisationId, cityId } = request.params as { organisationId: string; cityId: string }
      await superAdminOnly(request, { targetType: 'organisation', targetId: organisationId })
      await removeCity(app, { organisationId, cityId, actor: { kind: 'admin', adminId: String(request.principal!.id), requestId: request.id } })
      return reply.code(204).send()
    },

    decide: async (request: GwcRequest, reply: GwcReply) => {
      const { organisationId, cityId } = request.params as { organisationId: string; cityId: string }
      await superAdminOnly(request, { targetType: 'organisation', targetId: organisationId })
      return reply.send(await decideCity(app, {
        organisationId, cityId, decision: (request.body as { decision: CityDecision }).decision,
        adminId: String(request.principal!.id), requestId: request.id,
      }))
    },
  }
}
