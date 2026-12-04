import fs from 'fs'
import path from 'path'

/**
 * The theme census (Mintflow's docs/superpowers/specs/2026-12-04-themes-design.md,
 * ported by docs/superpowers/plans/2026-12-05-teme.md).
 *
 * Every colour in the app is a token from src/theme.css, so a raw colour
 * literal left in a component is a piece of Dark inside a Light page. This
 * scans src/**\/*.{ts,tsx} -- not tests, not the printed documents -- and
 * fails on any `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, `rgb(` or `rgba(` it
 * finds.
 *
 * The token for each literal is in Mintflow's
 * docs/superpowers/specs/2026-12-04-themes-token-map.md, and FlowBase's own
 * additions in docs/superpowers/specs/2026-12-05-teme-tokeni.md.
 *
 * Not scanned inside a file: comments -- a line that starts with `//`, and
 * block comments wherever they sit (the code after one on the same line is
 * scanned). Nothing else is exempt. Mintflow also honoured a
 * `// theme-census: print` region for two files whose print path shares a file
 * with the screen; FlowBase has no such file, so the marker means nothing
 * here. A file that prints keeps its literals by being on ALLOW, by a ruling
 * recorded in the plan's ledger.
 *
 * Also failed, in every scanned file including the pending ones: `fill="var(`
 * and `stroke="var(` -- `var()` is not valid in an SVG presentation
 * attribute, so the mark would not paint. Use `style={{ fill: 'var(--x)' }}`.
 * And src/index.css must hold no literal: its colours are tokens too.
 *
 * While the conversion is under way, PENDING lists the files not yet
 * converted. A batch converts its files and removes them from PENDING; the
 * list may only shrink. When it is empty, the census holds for the whole app,
 * and the last batch replaces the honesty check with one asserting it stays
 * empty.
 */

const SRC = __dirname
const ROOT = path.join(SRC, '..')

/** Printed and PDF documents. They keep their own colours in both themes. */
const ALLOW = [
  'src/services/iosStatement.ts',
  'src/services/partnerCardPrint.ts',
  'src/services/payroll/payrollPrint.ts',
  'src/components/usePrintFrame.ts',
  'src/components/PayrollRunPrint.tsx',
]

/**
 * Not yet converted. Generated on 2026-12-05 from the census itself: every
 * scanned file that held a literal then (89 files, 3185 literals). Remove a
 * file when its batch lands.
 */
const PENDING: string[] = [
  'src/App.tsx',
  'src/components/AccountBalancesPanel.tsx',
  'src/components/AdditionsTab.tsx',
  'src/components/AuthFrame.tsx',
  'src/components/AutoMatchPanel.tsx',
  'src/components/Badge.tsx',
  'src/components/BankStatementDialog.tsx',
  'src/components/BanksTab.tsx',
  'src/components/BudgetDrillModal.tsx',
  'src/components/BulkImport.tsx',
  'src/components/Card.tsx',
  'src/components/CashFlowTimeline.tsx',
  'src/components/CashPositionDialog.tsx',
  'src/components/ClosedPeriodsTab.tsx',
  'src/components/CompanyAccountsPanel.tsx',
  'src/components/CreditDialog.tsx',
  'src/components/DebtFlowsChart.tsx',
  'src/components/DebtPanels.tsx',
  'src/components/DisplayCurrencyToggle.tsx',
  'src/components/DocumentTypeTag.tsx',
  'src/components/DocumentViewerDialog.tsx',
  'src/components/EmployeeDialog.tsx',
  'src/components/EntriesModal.tsx',
  'src/components/ExpenseBranches.tsx',
  'src/components/ExpenseVisuals.tsx',
  'src/components/InlineCategoryAdd.tsx',
  'src/components/InvoiceDialog.tsx',
  'src/components/MetricCard.tsx',
  'src/components/MonthlyEntryList.tsx',
  'src/components/NewVersionNotice.tsx',
  'src/components/OpeningLogo.tsx',
  'src/components/OpeningProposals.tsx',
  'src/components/PageHeader.tsx',
  'src/components/PartnerCardDialog.tsx',
  'src/components/PartnerDialog.tsx',
  'src/components/PassthroughDialog.tsx',
  'src/components/PayrollComparison.tsx',
  'src/components/PayrollDialog.tsx',
  'src/components/PayrollImportDialog.tsx',
  'src/components/PayrollMonths.tsx',
  'src/components/PayrollPostingPanel.tsx',
  'src/components/PayrollSettingsTab.tsx',
  'src/components/PayslipDialog.tsx',
  'src/components/Pill.tsx',
  'src/components/QuickFillTab.tsx',
  'src/components/ReconcilePanel.tsx',
  'src/components/RegisterAccountsPanel.tsx',
  'src/components/RevolvingCredits.tsx',
  'src/components/SearchableSelect.tsx',
  'src/components/SefArchivePanel.tsx',
  'src/components/SefInboxDialog.tsx',
  'src/components/SefKeyCard.tsx',
  'src/components/SefLinkChips.tsx',
  'src/components/SefSalesInboxDialog.tsx',
  'src/components/SefSettingsTab.tsx',
  'src/components/Sidebar.tsx',
  'src/components/SpendPanels.tsx',
  'src/components/SplitScriptBuilder.tsx',
  'src/components/SystemCategoriesTab.tsx',
  'src/components/SystemCategoryNotice.tsx',
  'src/components/TimesheetGrid.tsx',
  'src/components/TimesheetImportDialog.tsx',
  'src/components/TimesheetPreliminaryPanel.tsx',
  'src/components/TransactionDialog.tsx',
  'src/components/UserManagement.tsx',
  'src/components/chartChrome.tsx',
  'src/components/dialogTheme.ts',
  'src/components/revenue/CustomerAdvancesSection.tsx',
  'src/components/revenue/LatePayersTable.tsx',
  'src/components/revenue/LeasesSection.tsx',
  'src/components/revenue/ProjectRevenueTable.tsx',
  'src/components/revenue/ReceivablesAgingPanel.tsx',
  'src/components/revenue/ReceivablesCards.tsx',
  'src/components/revenue/RevenueInvoiceList.tsx',
  'src/components/revenue/RevenuePlanGrid.tsx',
  'src/components/revenue/styles.ts',
  'src/pages/Budgeting.tsx',
  'src/pages/CashFlow.tsx',
  'src/pages/Credits.tsx',
  'src/pages/Dashboard.tsx',
  'src/pages/ExpenseAnalysis.tsx',
  'src/pages/HR.tsx',
  'src/pages/Partners.tsx',
  'src/pages/Payroll.tsx',
  'src/pages/Projects.tsx',
  'src/pages/Reports.tsx',
  'src/pages/Settings.tsx',
  'src/pages/Transactions.tsx',
  'src/services/advanceReceipt.ts',
]

const LITERAL = /(?<![&\w])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{4}|[0-9a-fA-F]{3})(?![0-9a-zA-Z_])|\brgba?\(/g
const SVG_VAR_ATTR = /\b(?:fill|stroke)\s*=\s*\{?\s*["'`]var\(/g

interface Hit { line: number; text: string }

/**
 * Where a `/*` opens a block comment on this line, from `from` on: not inside
 * a string, judged by an even number of quotes before it (`accept="image/*"`
 * is a string, not a comment).
 */
function blockStart(line: string, from: number): number {
  for (let k = line.indexOf('/*', from); k >= 0; k = line.indexOf('/*', k + 1)) {
    if ((line.slice(0, k).match(/['"`]/g) || []).length % 2 === 0) return k
  }
  return -1
}

/** A line's code with its block comments removed; `state` carries an open comment to the next line. */
function codeOf(line: string, state: { inBlock: boolean }): string {
  let out = ''
  let i = 0
  while (i < line.length) {
    if (state.inBlock) {
      const end = line.indexOf('*/', i)
      if (end < 0) return out
      state.inBlock = false
      i = end + 2
      continue
    }
    const start = blockStart(line, i)
    if (start < 0) { out += line.slice(i); break }
    out += line.slice(i, start)
    state.inBlock = true
    i = start + 2
  }
  return out
}

/**
 * The colour literals in a file's text, outside comments. A block comment
 * hides only itself: code after `/* … *\/` on the same line is read. A `//`
 * hides its line only when the line starts with it; after code it may be part
 * of a string (a URL), so the line is read whole.
 */
function literalsIn(text: string): Hit[] {
  const hits: Hit[] = []
  const state = { inBlock: false }
  text.split(/\r?\n/).forEach((line, i) => {
    const code = codeOf(line, state)
    if (/^\s*\/\//.test(code)) return
    for (const m of code.match(LITERAL) || []) hits.push({ line: i + 1, text: m })
  })
  return hits
}

/** `fill="var(` / `stroke="var(` anywhere in the file. */
function svgVarAttrsIn(text: string): Hit[] {
  const hits: Hit[] = []
  text.split(/\r?\n/).forEach((line, i) => {
    for (const m of line.match(SVG_VAR_ATTR) || []) hits.push({ line: i + 1, text: m })
  })
  return hits
}

/**
 * The custom properties a text reads -- `var(--name` and `cssVar('--name')` --
 * outside comments. A `var(--x)` naming a token theme.css does not declare
 * resolves to nothing: the colour silently disappears, in both themes.
 */
const VAR_USE = /var\(\s*(--[A-Za-z0-9_-]+)|\bcssVar\(\s*['"`](--[A-Za-z0-9_-]+)/g

function varNamesIn(text: string): Hit[] {
  const hits: Hit[] = []
  const state = { inBlock: false }
  text.split(/\r?\n/).forEach((line, i) => {
    const code = codeOf(line, state)
    if (/^\s*\/\//.test(code)) return
    for (const m of Array.from(code.matchAll(VAR_USE))) hits.push({ line: i + 1, text: m[1] || m[2] })
  })
  return hits
}

/** The custom properties a stylesheet declares (`--name:`), outside comments. */
function declaredIn(css: string): Set<string> {
  const state = { inBlock: false }
  const code = css.split(/\r?\n/).map(l => codeOf(l, state)).join('\n')
  return new Set(Array.from(code.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)).map(m => m[1]))
}

/** Every `var(--name)` whose name is not declared, as `file:line --name`. */
function undeclaredVars(files: SourceFile[], declared: Set<string>): string[] {
  const out: string[] = []
  for (const f of files) {
    for (const h of varNamesIn(f.text)) if (!declared.has(h.text)) out.push(`${f.file}:${h.line} ${h.text}`)
  }
  return out
}

interface SourceFile { file: string; text: string }

/** Every literal in a file that is neither allowed nor pending, as `file:line literal`. */
function offenders(files: SourceFile[], pending: string[]): string[] {
  const out: string[] = []
  for (const f of files) {
    if (pending.includes(f.file)) continue
    for (const h of literalsIn(f.text)) out.push(`${f.file}:${h.line} ${h.text}`)
  }
  return out
}

/** PENDING entries that are not scanned, or that hold no literal any more; and any listed twice. */
function stalePending(files: SourceFile[], pending: string[]): string[] {
  const scanned = new Map(files.map(f => [f.file, f.text]))
  const stale = pending.filter(f => !scanned.has(f) || literalsIn(scanned.get(f)!).length === 0)
  const twice = pending.filter((f, i) => pending.indexOf(f) !== i).map(f => `${f} (listed twice)`)
  return stale.concat(twice)
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, acc)
    else acc.push(p)
  }
  return acc
}

const rel = (p: string) => path.relative(ROOT, p).split(path.sep).join('/')

const SCANNED: SourceFile[] = walk(SRC)
  .map(rel)
  .filter(f => /\.(ts|tsx)$/.test(f))
  .filter(f => !/\.test\./.test(f))
  .filter(f => !ALLOW.includes(f))
  .sort()
  .map(file => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }))

describe('the theme census', () => {
  it('finds no colour literal outside the allow-list and the pending files', () => {
    expect(offenders(SCANNED, PENDING)).toEqual([])
  })

  it('finds no colour literal in src/index.css (theme.css is where colours are declared)', () => {
    const css = fs.readFileSync(path.join(SRC, 'index.css'), 'utf8')
    expect(literalsIn(css).map(h => `src/index.css:${h.line} ${h.text}`)).toEqual([])
  })

  it('finds no var() in an SVG fill or stroke attribute', () => {
    const found = SCANNED.flatMap(f => svgVarAttrsIn(f.text).map(h => `${f.file}:${h.line} ${h.text}`))
    expect(found).toEqual([])
  })

  it('finds every var(--name) in the app declared in src/theme.css', () => {
    // Every non-test source file, the allow-list included: a token that does
    // not exist paints nothing wherever it is used.
    const sources: SourceFile[] = walk(SRC)
      .map(rel)
      .filter(f => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f))
      .concat('src/index.css')
      .map(file => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }))
    const declared = declaredIn(fs.readFileSync(path.join(SRC, 'theme.css'), 'utf8'))
    expect(declared.has('--green')).toBe(true)
    expect(sources.length).toBeGreaterThan(SCANNED.length)
    expect(undeclaredVars(sources, declared)).toEqual([])
  })

  it('keeps PENDING honest: each one exists, is scanned, and still holds a literal', () => {
    // A file listed here has been converted (or moved): take it off PENDING.
    expect(stalePending(SCANNED, PENDING)).toEqual([])
  })

  it('names allow-listed files that exist', () => {
    expect(ALLOW.filter(f => !fs.existsSync(path.join(ROOT, f)))).toEqual([])
  })

  it('scans the app (a census that read nothing would pass)', () => {
    expect(SCANNED.length).toBeGreaterThan(100)
    expect(SCANNED.some(f => f.file === 'src/App.tsx')).toBe(true)
    expect(SCANNED.some(f => f.file === 'src/services/iosStatement.ts')).toBe(false)
  })
})

describe('the census rules, on fixtures', () => {
  const fixture = (text: string): SourceFile[] => [{ file: 'src/components/Fixture.tsx', text }]

  it('fails a file that is not pending when it gains a literal', () => {
    const text = "const s = { color: 'var(--text-1)' }\nconst t = { background: '#0D1B2C' }\n"
    expect(offenders(fixture(text), [])).toEqual(['src/components/Fixture.tsx:2 #0D1B2C'])
    // The same file, pending, is let through.
    expect(offenders(fixture(text), ['src/components/Fixture.tsx'])).toEqual([])
  })

  it('catches every literal form', () => {
    const forms = ["'#fff'", "'#FFFA'", "'#00D47E'", "'#00D47E1A'", "'rgb(1,2,3)'", "'rgba(255, 255, 255, 0.3)'", '`1px solid #DCE9F6`']
    for (const f of forms) expect(literalsIn(`const c = ${f}`)).toHaveLength(1)
  })

  it('lets tokens, ids, entities and anchors through', () => {
    const fine = [
      "const c = 'var(--green)'",
      "navigate('#/dashboard')",
      "const s = 'It&#39;s'",
      "const id = 'row#12'",
      "const issue = 'see #1234567890'",
      "const h = href.startsWith('#')",
    ]
    for (const f of fine) expect(literalsIn(f)).toEqual([])
  })

  it('skips comments, and only those', () => {
    const text = [
      '// was #0D1B2C before the themes',
      '/* rgba(0,0,0,0.5) */',
      '/**',
      ' * #fff in a doc comment',
      ' */',
      "const LIVE = { color: '#000' } // after the code",
      '{/* a JSX comment #111 */}',
    ].join('\n')
    expect(literalsIn(text)).toEqual([{ line: 6, text: '#000' }])
  })

  it('exempts nothing between print markers: FlowBase does not honour them', () => {
    const text = "// theme-census: print\nconst P = { color: '#000' }\n// theme-census: end\n"
    expect(literalsIn(text)).toEqual([{ line: 2, text: '#000' }])
  })

  it('reads the code after an inline block comment on the same line', () => {
    expect(literalsIn("/* x */ const c = { color: '#fff' }")).toEqual([{ line: 1, text: '#fff' }])
    expect(literalsIn("const a = 1 /* note */, b = { color: 'rgba(0,0,0,0.5)' }")).toHaveLength(1)
    // A multi-line comment ends mid-line; what follows it is code.
    expect(literalsIn("/* one\n   two */ const c = '#abc'")).toEqual([{ line: 2, text: '#abc' }])
  })

  it('does not take a /* inside a string for a comment', () => {
    expect(literalsIn("<input accept=\"image/*\" style={{ color: '#fff' }} />")).toEqual([{ line: 1, text: '#fff' }])
  })

  it('flags a PENDING entry that is converted, missing, or listed twice', () => {
    const files: SourceFile[] = [
      { file: 'src/components/Done.tsx', text: "const c = { color: 'var(--green)' }" },
      { file: 'src/components/Left.tsx', text: "const c = { color: '#00D47E' }" },
    ]
    expect(stalePending(files, ['src/components/Left.tsx'])).toEqual([])
    expect(stalePending(files, ['src/components/Done.tsx', 'src/components/Gone.tsx', 'src/components/Left.tsx', 'src/components/Left.tsx']))
      .toEqual(['src/components/Done.tsx', 'src/components/Gone.tsx', 'src/components/Left.tsx (listed twice)'])
  })

  it('fails a var() or cssVar() naming a token theme.css does not declare', () => {
    const declared = declaredIn(':root {\n  --green: #00D47E;\n  /* --ghost: #000; */\n}\n')
    expect(declared).toEqual(new Set(['--green']))
    const text = [
      "const ok = { color: 'var(--green)', border: '1px solid var( --green)' }",
      "const typo = { color: 'var(--gren)' }",
      "const fb = { stroke: 'var(--ghost, #000)' }",
      "const js = cssVar('--nope')",
      '// var(--in-a-comment) is not a use',
      '/* nor var(--in-a-block) */',
    ].join('\n')
    expect(undeclaredVars(fixture(text), declared)).toEqual([
      'src/components/Fixture.tsx:2 --gren',
      'src/components/Fixture.tsx:3 --ghost',
      'src/components/Fixture.tsx:4 --nope',
    ])
  })

  it('fails var() in an SVG presentation attribute, and lets the style form through', () => {
    expect(svgVarAttrsIn('<rect fill="var(--green)" />')).toHaveLength(1)
    expect(svgVarAttrsIn("<path stroke={'var(--red)'} />")).toHaveLength(1)
    expect(svgVarAttrsIn("<rect style={{ fill: 'var(--green)', stroke: 'var(--red)' }} />")).toEqual([])
  })
})
