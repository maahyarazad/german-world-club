/**
 * The console's basic surface.
 *
 * Flat by default: a white fill, a 1px hairline, an 8px radius and no shadow. The
 * mockups contain no drop shadow anywhere, and that is not an omission — the design
 * document asks for "hohe Kontraste, funktionale Hierarchie", and separating
 * surfaces by hairline rather than by elevation is what produces it. A shadow
 * on every card would work against the whole system.
 *
 * `lift` is the opt-in exception, asked for on the surfaces a member scans and
 * opens: the Marketplace and Offers grids, the profile and Refer & earn cards. It
 * adds a light shadow at rest and a stronger one on hover, both navy (`LIFT`).
 * It is a prop rather than the default so a card that holds a table or a form
 * elsewhere in the console stays as flat as the mockups drew it.
 */
import type { HTMLAttributes, ReactNode } from 'react'
import { LIFT } from './lift'

export type CardProps = HTMLAttributes<HTMLElement> & {
  title?: ReactNode
  actions?: ReactNode
  /** Light shadow at rest, stronger on hover. Off by default: the console is flat. */
  lift?: boolean
  children?: ReactNode
}

export function Card({ title, actions, lift = false, children, className = '', ...rest }: CardProps) {
  return (
    <section
      className={`rounded-card border border-hairline bg-surface p-5 sm:p-6 ${lift ? `${LIFT} ` : ''}${className}`}
      {...rest}
    >
      {(title || actions) && (
        <header className="mb-4 flex items-start justify-between gap-3">
          {title && <h2 className="text-[17px] font-semibold leading-tight text-text">{title}</h2>}
          {actions}
        </header>
      )}
      {children}
    </section>
  )
}

export default Card
