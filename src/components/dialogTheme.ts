// ─── Dialog palette ─────────────────────────────────────────────────────────
//
// The dialogs were built on a light palette while the rest of the app is dark,
// so every edit form arrived as a white slab over a navy page. These are the
// tokens the rest of the app already uses, named once so a dialog cannot drift
// back out of step.
//
// The old light values map onto these as follows, which is how the existing
// style objects were converted:
//
//   #fff (fill) → panel     #f5f5f3 #f9f9f7 #fafaf9 #f0f0ee → raised
//   #e5e5e5     → border    #111 → text        #888 #666 #555 → dim
//   #aaa #bbb #ccc → faint  #0a1628 → panelDeep
//   #1D9E75 #0F6E56 #5DCAA5 #085041 → accent, on accentFill
//   #E24B4A #A32D2D → red, on redFill      #0C447C #185FA5 #7FB8EE → blue
//   #633806 #BA7517 #E5B96A → amber, on amberFill
//
// Text on an accent-coloured fill is `onAccent` — near-black. White on the
// app's green is the one combination that fails to read.

import type { CSSProperties } from 'react'

// Every value is a theme token (src/theme.css), so a dialog follows the page
// into Light. Each one is a `var()` string: it can be dropped into a style
// object or joined into a shorthand (`'1px solid ' + DIALOG.border`), but NOT
// given a hex alpha (`${DIALOG.accent}55` is not a colour) and NOT put in an
// SVG `fill=`/`stroke=` attribute, where var() does not paint: use
// `style={{ stroke: DIALOG.accent }}`.

export const DIALOG = {
  overlay: 'var(--shade-a65)',

  panel: 'var(--surface)',          // the dialog surface
  panelDeep: 'var(--surface-deep)', // header and footer bands
  raised: 'var(--surface-2)',       // inputs, cards, subtle fills

  border: 'var(--ink-a10)',
  borderSoft: 'var(--ink-a06)',

  text: 'var(--text-1)',
  dim: 'var(--text-2)',
  faint: 'var(--text-3)',

  accent: 'var(--green)',
  accentFill: 'var(--green-bg)',
  accentSoft: 'var(--green-a35)',
  /**
   * The accent laid down a whole column of a table rather than behind one
   * control. `accentFill` at 0.12 is sized for a badge or a pressed button;
   * run down forty rows it stops being a hint and starts being a highlight
   * that outshouts the figures in it.
   *
   * The same green, nothing new — named here so a second place that needs a
   * wash of the accent uses this value rather than guessing another alpha.
   */
  accentTint: 'var(--green-a05)',
  onAccent: 'var(--on-accent)',

  blue: 'var(--blue)',
  blueFill: 'var(--blue-a12)',

  red: 'var(--red)',
  redFill: 'var(--red-a10)',
  redSoft: 'var(--red-a35)',

  amber: 'var(--amber)',
  amberFill: 'var(--amber-a12)',

  shadow: '0 24px 60px var(--shade-a60)',

  /**
   * Edit dialogs sit above every other overlay.
   *
   * They are opened *from* other overlays — a drill-down list, an import
   * review — so anything less puts the form behind the thing that launched it.
   */
  z: 1200,
} as const

// ── Shared dialog chrome ────────────────────────────────────────────────────
//
// The header cluster is identical in every wizard-style dialog and is exactly
// the part that drifts: someone adds an emoji here, drops the wordmark there.
// Declared once and spread into each dialog's own style object, so the three
// cannot diverge without it being a deliberate edit to this file.

export const chrome: Record<string, CSSProperties> = {
  overlay: {
    position: 'fixed', inset: 0, colorScheme: 'var(--color-scheme)',
    background: DIALOG.overlay, backdropFilter: 'blur(4px)',
    display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: DIALOG.z,
  },
  header: {
    background: DIALOG.panelDeep, padding: '1rem 1.5rem',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
  },
  headerTitle: { color: DIALOG.text, fontSize: '15px', fontWeight: '500' },
  headerSub: { color: DIALOG.dim, fontSize: '12px', marginTop: '2px' },
  logoText: { color: DIALOG.accent, fontFamily: "'DM Serif Display', Georgia, serif", fontSize: '14px' },
  closeBtn: {
    background: 'var(--ink-a05)', border: `1px solid ${DIALOG.border}`,
    color: DIALOG.dim, fontSize: '20px', cursor: 'pointer', padding: 0,
    width: '28px', height: '28px', borderRadius: '8px', lineHeight: 1, flexShrink: 0,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  plBadge: {
    fontSize: '10px', fontWeight: '500', padding: '3px 8px', borderRadius: '20px',
    background: DIALOG.accentFill, color: DIALOG.accent, border: `0.5px solid ${DIALOG.accentSoft}`,
  },
  cashBadge: {
    fontSize: '10px', fontWeight: '500', padding: '3px 8px', borderRadius: '20px',
    background: DIALOG.blueFill, color: DIALOG.blue, border: '0.5px solid var(--blue-a30)',
  },
}
