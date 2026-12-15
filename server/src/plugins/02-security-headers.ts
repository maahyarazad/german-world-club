import fp from 'fastify-plugin'
import helmet from '@fastify/helmet'
import { postureFor } from '../modules/seo/surfaces.ts'
import type { FastifyReply, FastifyRequest } from 'fastify'
import type { GwcApp } from '../app.ts'

/**
 * Stamp this response's CSP nonces onto the shell's script and style tags.
 *
 * The CSP below allows scripts and styles ONLY by per-request nonce — no
 * 'self' — and the Vite build emits plain tags. Without this the browser blocks
 * the bundle and the console never leaves its "Konsole wird geladen …"
 * placeholder, and the pre-rendered landing pages (`/`, `/en`) lose their whole
 * inline stylesheet. The nonce changes on every request, which is why this runs
 * per response rather than once on the cached shell.
 */
export function withCspNonces(html: string, nonce: { script: string; style: string }) {
  return html
    .replace(/<script\b(?![^>]*\bnonce=)/g, `<script nonce="${nonce.script}"`)
    .replace(/<style\b(?![^>]*\bnonce=)/g, `<style nonce="${nonce.style}"`)
    .replace(/<link\b(?=[^>]*\brel="stylesheet")(?![^>]*\bnonce=)/g, `<link nonce="${nonce.style}"`)
}

/**
 * Security headers, and the crawl-directive half of FR-025.
 *
 * §10.1 requires gated surfaces to be excluded from indexing by a crawl
 * directive *in addition to* access control, "because URL shapes leak through
 * referrers and shared links" — so the X-Robots-Tag below is not redundant
 * with the 401.
 *
 * `no-store` on gated responses is likewise a correctness requirement, not a
 * performance tweak: a member profile cached by a shared proxy and served to a
 * later visitor is a PII breach.
 *
 * CSP nonces come from helmet's own `enableCSPNonces`, which decorates
 * `reply.cspNonce`. Hand-rolling them does not work: helmet's directive
 * functions are called with the *raw* Node request, not the Fastify one.
 */
export default fp(
  async function securityHeaders(app: GwcApp) {
    await app.register(helmet, {
      global: true,
      enableCSPNonces: true,
      contentSecurityPolicy: {
        directives: {
          'default-src': ["'self'"],
          'img-src': ["'self'", 'data:'],
          // hls.js (feature 051, US7) plays through Media Source Extensions, which hands the <video> a
          // `blob:` URL. `media-src` would otherwise fall back to `default-src 'self'` and refuse it, and
          // the stream would play nothing in Chrome, Firefox and Edge (Safari plays HLS natively). It
          // widens only what a <video> or <audio> may load: no script, no connection and no frame.
          'media-src': ["'self'", 'blob:'],
          'object-src': ["'none'"],
          'frame-ancestors': ["'none'"],
          'base-uri': ["'self'"],
          'form-action': ["'self'"],
        },
      },
      crossOriginEmbedderPolicy: false,
      referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
      hsts: { maxAge: 31536000, includeSubDomains: true, preload: false },
    })

    app.addHook('onSend', async (request: FastifyRequest, reply: FastifyReply, payload) => {
      const posture = postureFor(request.routeOptions?.config?.auth, request.url)
      if (!posture.indexed) reply.header('x-robots-tag', 'noindex, nofollow')
      if (!posture.public) reply.header('cache-control', 'private, no-store')
      return payload
    })
  },
  { name: 'security-headers', dependencies: ['request-context'] },
)
