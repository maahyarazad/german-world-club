import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
// vitest/config, not vite: this file carries a `test` block, which Vite's
// own UserConfig does not describe.
import { defineConfig } from 'vitest/config'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { consoleFallback, apiProxy } from './dev-server'

const __dirname = dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
export default defineConfig({
  plugins: [consoleFallback(), react(), tailwindcss()],

  /**
   * The dev server has to imitate two things the Fastify server does in
   * production, or the console is unreachable from the landing page:
   * serve the console entry for `/konsole/*`, and put the API on this origin.
   * See dev-server.js for why each is needed and what Vite does without them.
   */
  server: {
    // Listen on every interface so the console is reachable at the machine's LAN
    // address (192.168.1.200), not only on localhost.
    host: true,
    proxy: apiProxy(),
  },

  /**
   * Two entries that share nothing but the build.
   *
   * `index.html` and `en.html` are the public landing pages — German and
   * English, one URL each. Both are entirely static: content and styling
   * inline, so a crawler that executes no JavaScript still gets the whole page
   * (Constitution "Public rendering"). Neither pulls in a bundle.
   *
   * `konsole.html` is the gated console: React, client-routed, never indexed.
   *
   * There was previously an `async-css` plugin here that rewrote stylesheet
   * links to `media="print"` with an `onload` swap. It existed so the old
   * React coming-soon page could paint its inline boot shell before the
   * Tailwind sheet arrived. The landing page now carries its own styles inline
   * and needs no sheet, and applying that trick to the console would have made
   * its first paint depend on JavaScript for no benefit — so the plugin is gone
   * rather than carried forward.
   */
  build: {
    /**
     * No `<link rel="modulepreload">` for the one lazy chunk, the Threads video player (feature 051, User Story 8).
     * The server's CSP allows scripts by nonce alone, and Vite injects that link at run time with no nonce, so the
     * browser refuses it and logs a policy violation every time a video is first played. What it costs: the
     * player's own dependencies are fetched one after another on the first press instead of in parallel, a few
     * round trips on a press that already waits for a library. The `import()` itself is unaffected: a module
     * imported from a nonced script inherits its nonce (checked in Chrome against the same policy). The player's
     * stylesheet is not behind that chunk, it ships in the entry (`konsole.tsx`), for the same nonce reason.
     */
    modulePreload: false,
    rollupOptions: {
      input: {
        index: resolve(__dirname, 'index.html'),
        // The English landing page. A separate document, not a runtime branch:
        // it has its own <html lang>, its own canonical and its own copy, and
        // it must render with no JavaScript like its German twin.
        en: resolve(__dirname, 'en.html'),
        konsole: resolve(__dirname, 'konsole.html'),
        // Static Vite entry and build target only — the LIVE page at
        // /marktplatz is server-rendered per request (real category counts
        // change constantly), by
        // server/src/modules/public/application/marketplace-discovery.ts.
        // See the comment at the top of marktplatz.html.
        marktplatz: resolve(__dirname, 'marktplatz.html'),
      },
    },
  },

  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: './tests/setup.js',
    css: true,
  },
})
