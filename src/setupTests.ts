// jest-dom adds custom jest matchers for asserting on DOM nodes.
// allows you to do things like:
// expect(element).toHaveTextContent(/react/i)
// learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom';

// jsdom u jest-u 27 ne nudi TextEncoder/TextDecoder, a trebaju ih
// react-router@7 i nas importHash.ts. Uzimamo Node-ovu implementaciju.
import { TextEncoder, TextDecoder } from 'util';

if (typeof global.TextEncoder === 'undefined') {
  (global as any).TextEncoder = TextEncoder;
}
if (typeof global.TextDecoder === 'undefined') {
  (global as any).TextDecoder = TextDecoder;
}

// Testovi nikad ne zovu pravu bazu, a src/supabase.ts pravi klijenta cim se
// ucita. Bez .env (svez klon FlowBase-a, CI) createClient bi pukao, a sa
// .env-om klijenta testovi bi drzali adresu njegove baze. Zato uvek lazna,
// lokalna adresa.
process.env.REACT_APP_SUPABASE_URL = 'http://localhost:54321';
process.env.REACT_APP_SUPABASE_ANON_KEY = 'test-anon-key';

// Isto i za ime klijenta: Jest ucitava .env, pa bi testovi u repou klijenta
// videli njegovo ime umesto FlowBase podrazumevanih vrednosti na koje
// racunaju. Testovi uvek rade na podrazumevanim vrednostima.
delete process.env.REACT_APP_APP_NAME;
delete process.env.REACT_APP_COMPANY_NAME;
delete process.env.REACT_APP_COMPANY_SHORT;
delete process.env.REACT_APP_TAGLINE;

// ── Theme tokens survive jsdom's style parser ───────────────────────────────
//
// Every colour in the app is `var(--token)` (src/theme.css). jsdom's
// CSSStyleDeclaration (cssstyle 2.3) predates custom properties: it DROPS
// `color: var(--green)`, `background: var(--surface)`, `border: 1px solid
// var(--border)` as invalid, silently. A test asserting `style.color` then
// compares '' with '' and passes whatever colour the component chose.
//
// A browser keeps such a value as written (a pending substitution), and so
// does this: a value containing `var(` is stored as given instead of going
// through the property's parser. Like a browser, a shorthand holding a var()
// is not split into longhands (`borderTop` set, `borderTopColor` empty).
// Values without `var(` take the parser exactly as before.
{
  const proto = (window as any).CSSStyleDeclaration?.prototype
  const skip = new Set(['cssText', 'cssFloat', 'parentRule', 'length'])
  const dashed = (key: string) =>
    key.includes('-') ? key : key.replace(/^webkit/, '-webkit').replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  if (proto && typeof proto._setProperty === 'function') {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (skip.has(key)) continue
      const d = Object.getOwnPropertyDescriptor(proto, key)
      if (!d || typeof d.set !== 'function' || typeof d.get !== 'function') continue
      const set = d.set
      const name = dashed(key)
      Object.defineProperty(proto, key, {
        ...d,
        set(this: any, v: unknown) {
          if (typeof v === 'string' && v.includes('var(')) this._setProperty(name, v)
          else set.call(this, v)
        },
      })
    }
  }
}

// ── No var() in an SVG presentation attribute ───────────────────────────────
//
// `var()` is not valid in `fill="…"`, `stroke="…"`, `stop-color="…"` or
// `flood-color="…"`: a browser ignores the attribute and the mark does not
// paint, in Dark too. The census catches a var() written into the attribute
// in source, but not `fill={C.grid}` once `C.grid` is a token -- the colour reaches the
// attribute through a variable. So every test that renders an SVG checks the
// DOM it leaves behind: any such attribute holding `var(` fails the test.
// Put the colour in `style={{ fill: … }}` instead, where var() works.
//
// Runs before Testing Library's own cleanup (hooks of one block run in the
// order they were registered, and this file registers first), so the
// rendered tree is still in document.body.
const SVG_COLOUR_ATTRS = ['fill', 'stroke', 'stop-color', 'flood-color']

afterEach(() => {
  const bad: string[] = []
  for (const el of Array.from(document.body.querySelectorAll(SVG_COLOUR_ATTRS.map(a => `[${a}]`).join(',')))) {
    for (const a of SVG_COLOUR_ATTRS) {
      const v = el.getAttribute(a)
      if (v !== null && v.trim().startsWith('var(')) bad.push(`<${el.tagName.toLowerCase()} ${a}="${v}">`)
    }
  }
  if (bad.length > 0) {
    throw new Error(
      `var() in an SVG presentation attribute does not paint: ${bad.join(', ')}. `
      + 'Move the colour into style={{ fill: …, stroke: … }}.',
    )
  }
})
