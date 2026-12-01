import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  recoverFromSecureToggle, TOGGLE_ARTIFACT_MS,
} from '../../../expo-client/german-world-club/src/lib/secure-toggle.ts'

/**
 * Feature 049: the show/hide-password button must not lose what was typed. Changing
 * `secureTextEntry` on a focused field makes iOS discard the text on the next keystroke, so
 * the first change after a toggle is checked. The app has no test runner; the rule is a pure
 * function, imported from here, and the component's use of it is read from its source.
 */
const LATER = TOGGLE_ARTIFACT_MS + 1_000

describe('recoverFromSecureToggle', () => {
  it('puts the password back when the native side wiped it and kept only the typed character', () => {
    expect(recoverFromSecureToggle('hunter2', 'x', LATER)).toBe('hunter2x')
    expect(recoverFromSecureToggle('abc', 'a', LATER)).toBe('abca') // from three characters up it cannot be an edit
  })

  it('keeps the password when the toggle itself reported an empty field', () => {
    expect(recoverFromSecureToggle('hunter2', '', 0)).toBe('hunter2')
    expect(recoverFromSecureToggle('hunter2', '', TOGGLE_ARTIFACT_MS)).toBe('hunter2')
  })

  // Counter-assertions: ordinary edits are taken as they are, or the field could never change.
  it('takes an ordinary edit as it is', () => {
    expect(recoverFromSecureToggle('hunter2', 'hunter23', LATER)).toBeNull() // typed at the end
    expect(recoverFromSecureToggle('hunter2', 'hunter', LATER)).toBeNull() // backspace
    expect(recoverFromSecureToggle('hunter2', 'hunXter2', LATER)).toBeNull() // typed in the middle
    expect(recoverFromSecureToggle('hunter2', 'abc', LATER)).toBeNull() // pasted over a selection
  })

  it('lets a person empty the field later, and delete down to one of two characters', () => {
    expect(recoverFromSecureToggle('hunter2', '', LATER)).toBeNull()
    expect(recoverFromSecureToggle('ab', 'a', LATER)).toBeNull()
    expect(recoverFromSecureToggle('ab', 'b', LATER)).toBeNull()
    expect(recoverFromSecureToggle('ab', 'z', LATER)).toBe('abz') // wiped, then a character that was not in it
  })

  it('has nothing to lose in an empty field', () => {
    expect(recoverFromSecureToggle('', 'x', 0)).toBeNull()
    expect(recoverFromSecureToggle('', '', 0)).toBeNull()
  })
})

describe('PasswordField', () => {
  const source = readFileSync(
    join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src', 'components', 'ui.tsx'), 'utf8',
  )
  const field = source.slice(source.indexOf('export const PasswordField'), source.indexOf('export const CodeField'))

  it('checks the first change after a toggle and marks the toggle', () => {
    expect(field).toContain('recoverFromSecureToggle(')
    expect(field).toContain('toggledAt.current = Date.now()')
  })

  it('still passes the caller\'s ref to the input, so a form can move focus', () => {
    expect(field).toContain('useImperativeHandle(ref')
    expect(field).toContain('ref={input}')
  })

  it('is what every password input uses, never a bare secureTextEntry', () => {
    for (const screen of ['sign-in.tsx', 'register.tsx', 'reset-password.tsx']) {
      const text = readFileSync(
        join(process.cwd(), '..', 'expo-client', 'german-world-club', 'src', 'app', '(public)', screen), 'utf8',
      )
      expect(text, screen).toContain('<PasswordField')
      expect(text, screen).not.toContain('secureTextEntry')
    }
  })
})
