/**
 * Putting a password field's text back after its show/hide toggle (feature 049).
 *
 * Switching `secureTextEntry` while a field has focus is not safe on the native
 * side. The show/hide button takes no focus (`keyboardShouldPersistTaps="handled"`),
 * so the field is always mid-edit when it toggles, and iOS then discards the
 * field's text on the next keystroke: the native side reports ONE character,
 * the one just typed, and a controlled input faithfully stores it, so the whole
 * password looks "reset". Some builds also report an empty string at the moment
 * of the toggle itself.
 *
 * Only the FIRST change after a toggle is passed here, with the value the field
 * held before (`previous`) and the time since the toggle. It answers with the
 * value the field should hold, or `null` when the change is an ordinary edit and
 * should be taken as it is. Pure, so it is checked in `client/tests`, where the
 * app has no test runner of its own.
 */

/** A change reported this soon after the toggle, and empty, is the toggle's own side effect, not the person. */
export const TOGGLE_ARTIFACT_MS = 250;

export function recoverFromSecureToggle(previous: string, next: string, msSinceToggle: number): string | null {
  // Nothing to lose.
  if (previous.length === 0) return null;

  // Emptied by the toggle itself, not by a person (who cannot clear a field in a quarter of a second).
  if (next === '' && msSinceToggle <= TOGGLE_ARTIFACT_MS) return previous;

  // The text was wiped and the character just typed is all that remains. A single remaining
  // character is a real edit only when exactly one character of a two-character password was
  // deleted (the survivor is one of the two); from three characters up it cannot be an edit.
  const wiped = next.length === 1 && previous.length >= 2 && !(previous.length === 2 && previous.includes(next));
  if (wiped) return previous + next;

  return null;
}
