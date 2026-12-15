import { useEffect, useRef } from 'react'
import { drawWave } from './wave'

/**
 * The sign-in family's backdrop, a <canvas> (`wave.ts` draws it). Decoration only: `aria-hidden`, no pointer events,
 * and `hidden lg:block` so it is shown, and drawn, from Tailwind's `lg` up exactly as the picture it replaces was.
 * The colour is the theme's `--color-accent`, read when drawing, so no colour literal lives here (check-tokens).
 */
export function AuthWave() {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const el = canvas.current
    const ctx = el?.getContext('2d')
    // jsdom has no 2D context: nothing to draw there, and nothing to fail.
    if (!el || !ctx) return
    const paint = () => {
      const { width, height } = el.getBoundingClientRect()
      if (width === 0 || height === 0) return // below `lg` the canvas is display:none
      const ratio = window.devicePixelRatio || 1
      el.width = Math.round(width * ratio)
      el.height = Math.round(height * ratio)
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      const accent = getComputedStyle(el).getPropertyValue('--color-accent').trim()
      drawWave(ctx, width, height, accent || 'currentColor')
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return <canvas ref={canvas} aria-hidden="true" className="pointer-events-none absolute inset-0 hidden h-full w-full lg:block" />
}

export default AuthWave
