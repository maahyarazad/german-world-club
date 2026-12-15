/**
 * The gold wave behind the sign-in family, drawn in code (it replaces `lg-screen-bg.webp`, an 80 KB picture of it).
 *
 * Sixteen hairlines, each a blend of two extreme lines (A and B) that are given as matching lists of points in the
 * original's 1920 x 1080 space; the lines cross near x = 1380, which is what makes the twist. Change a point and the
 * whole family follows, which is the reason to have it as code. `drawWave` covers the canvas the way
 * `background-size: cover` covered the page, so the wave keeps its shape on any screen.
 */
export const WAVE_WIDTH = 1920
export const WAVE_HEIGHT = 1080
export const WAVE_LINES = 16

type Point = readonly [number, number]

/** The line that dips deepest on the left and peaks highest on the right. */
export const WAVE_A: readonly Point[] = [
  [0, 745], [200, 980], [390, 1045], [700, 930], [1000, 760], [1200, 560], [1380, 275], [1600, 90], [1800, 15], [1920, 38],
]
/** The line that dips least on the left and peaks lowest on the right. */
export const WAVE_B: readonly Point[] = [
  [0, 782], [160, 815], [400, 800], [700, 700], [1000, 520], [1200, 380], [1380, 285], [1560, 245], [1750, 262], [1920, 348],
]

/** A smooth curve through the points (Catmull-Rom, expressed as the cubic Béziers a canvas understands). */
function curveThrough(ctx: CanvasRenderingContext2D, p: readonly Point[]) {
  ctx.moveTo(p[0]![0], p[0]![1])
  for (let i = 0; i < p.length - 1; i += 1) {
    const a = p[Math.max(0, i - 1)]!
    const b = p[i]!
    const c = p[i + 1]!
    const d = p[Math.min(p.length - 1, i + 2)]!
    ctx.bezierCurveTo(
      b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6,
      c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6,
      c[0], c[1],
    )
  }
}

/** The points of line `i` of `WAVE_LINES`: `t` = 0 is A, `t` = 1 is B. */
export function waveLine(i: number): Point[] {
  const t = i / (WAVE_LINES - 1)
  return WAVE_A.map((a, k) => [a[0] + (WAVE_B[k]![0] - a[0]) * t, a[1] + (WAVE_B[k]![1] - a[1]) * t] as const)
}

/** Draws the wave over a `width` x `height` area (CSS pixels; the caller has scaled the context for the display). */
export function drawWave(ctx: CanvasRenderingContext2D, width: number, height: number, color: string) {
  const scale = Math.max(width / WAVE_WIDTH, height / WAVE_HEIGHT)
  ctx.clearRect(0, 0, width, height)
  ctx.save()
  ctx.translate((width - WAVE_WIDTH * scale) / 2, (height - WAVE_HEIGHT * scale) / 2)
  ctx.scale(scale, scale)
  ctx.strokeStyle = color
  ctx.lineWidth = 1.2
  for (let i = 0; i < WAVE_LINES; i += 1) {
    ctx.beginPath()
    curveThrough(ctx, waveLine(i))
    ctx.stroke()
  }
  ctx.restore()
}
