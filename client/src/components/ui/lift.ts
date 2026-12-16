/**
 * The lift: a light shadow at rest and a stronger one on hover, in the palette
 * (`--shadow-lift` and `--shadow-lift-hover` in styles/theme.css, which is where
 * to tune how it looks).
 *
 * This file only says WHERE it applies. The console is flat by default, so a
 * surface opts in: `<Card lift>` for a Card, or this string for anything else
 * that is card-shaped (a message row, a device row). It is one string so the
 * three halves cannot drift apart, which is how a hover would end up stronger
 * on one page than on the next:
 *   - `shadow-lift` / `hover:shadow-lift-hover`: the two shadows. Tailwind
 *     applies `hover:` only on devices that can hover, so a tap on a phone does
 *     not leave a card stuck lifted.
 *   - `transition-shadow`: the change eases in, unless the person asked for
 *     reduced motion (`motion-reduce:transition-none`).
 */
export const LIFT = 'shadow-lift transition-shadow duration-200 hover:shadow-lift-hover motion-reduce:transition-none'

export default LIFT
