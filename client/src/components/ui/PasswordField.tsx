import { useState } from 'react'
import { IoEye, IoEyeOff } from 'react-icons/io5'
import Field from './Field'
import type { FieldProps } from './Field'
import { useTranslations } from '../../i18n/index'

/**
 * A password input with an eye button that shows and hides the text.
 *
 * Hidden shows `eye-off`, shown shows `eye`: the same two Ionicons glyphs the
 * app draws, so both faces read alike. Each field keeps its own state, so the
 * "repeat password" box toggles independently. The button is a real button
 * (keyboard reachable) that says whether it is pressed, and takes its colour
 * from the text-muted token, never a literal.
 */
export default function PasswordField(props: Omit<FieldProps, 'type' | 'trailing'>) {
  const t = useTranslations()
  const [visible, setVisible] = useState(false)
  return (
    <Field
      {...props}
      type={visible ? 'text' : 'password'}
      trailing={
        <button
          type="button"
          aria-pressed={visible}
          aria-label={visible ? t.signIn.hidePassword : t.signIn.showPassword}
          onClick={() => setVisible((v) => !v)}
          className="rounded text-text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-navy"
        >
          {visible ? <IoEye size={20} aria-hidden="true" /> : <IoEyeOff size={20} aria-hidden="true" />}
        </button>
      }
    />
  )
}
