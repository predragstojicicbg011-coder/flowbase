// When the sign-in screen REPLACES another screen -- Set your password, or a
// link-problem screen -- focus goes to its heading. On an ordinary first load
// it moves no focus. The screen being left asks for it here, just before it
// goes; the sign-in screen takes the request once, when it mounts.

let requested = false

export function requestSignInFocus(on = true): void {
  requested = on
}

/** True once after a request; false otherwise. */
export function takeSignInFocusRequest(): boolean {
  const was = requested
  requested = false
  return was
}
