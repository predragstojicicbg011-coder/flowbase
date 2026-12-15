/**
 * The address on which Krediti asks Transakcije for a new drawdown.
 *
 * In Mintflow these live in `atlasLinks` (33f1e73, bd3da68); FlowBase has no
 * Atlas, so they have a file of their own. The address carries only the
 * line's id: what the line is, and whether it can be drawn on, the dialog
 * reads from the database, because an address can name anything.
 */

/** The page a drawdown is recorded on. */
const TRANSACTIONS = '/transactions'
/** The query key that names the line. */
const KEY = 'drawdown'
/** An id as the database writes one: a uuid, or a short invented one in tests. */
const ID = /^[A-Za-z0-9-]{1,64}$/

/** Transakcije, opening a new drawdown on this revolving line. */
export function drawdownHref(creditId: string): string {
  return `${TRANSACTIONS}?${new URLSearchParams({ [KEY]: creditId }).toString()}`
}

/** The line the address asks a drawdown on, or null when it names none, or nothing that is an id. */
export function readDrawdownAddress(search: string): string | null {
  const id = new URLSearchParams(search).get(KEY)
  return id && ID.test(id) ? id : null
}

/**
 * Transakcije's address with the drawdown taken off, everything else kept --
 * or null when it named none. Once the dialog is open the line has been used:
 * replaced, so a reload or a Back does not open it a second time.
 */
export function withoutDrawdown(search: string): string | null {
  const params = new URLSearchParams(search)
  if (!params.has(KEY)) return null
  params.delete(KEY)
  const rest = params.toString()
  return rest ? `${TRANSACTIONS}?${rest}` : TRANSACTIONS
}
