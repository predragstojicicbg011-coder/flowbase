// ─── loadPartnerCard ────────────────────────────────────────────────────────
//
// Everything one partner's card needs, from where it lives. A loader and
// nothing else: what the figures mean is buildPartnerCard's (partnerCard.ts).
//
//   documents   v_invoice_status for the partner (deleted ones are hidden by
//               RLS, payroll children are not in the view)
//   payments    invoice_transaction_links of those documents, with the
//               transaction's date and bank; links of deleted transactions
//               are left out
//   usage       advance_usage of the final invoices (its source an advance
//               invoice, or a proforma used directly)
//   coverage    advance_coverage of the proformas
//   direct      direct transactions with the partner (no bill)
//   withDocs    which documents have a PDF (SEF or uploaded)
//   voided      our invoices SEF holds as stornoed, cancelled or rejected
//               (sef_inbox, direction 'sales'), marked on the document
//   archive     SEF invoices from before books start (sef_archive), matched
//               to the partner by PIB when read, so two partners with the
//               same PIB both get them. Listed below the balance and NEVER
//               given to buildPartnerCard: they are not in the books. Read
//               apart from the card's Od/Do and currency (each in its own
//               currency); empty without books start or without a PIB.
//
// IN DINARS OR IN EUROS, as booked: every amount the card adds up is read from
// the `_rsd` or the `_eur` column. The card's fields keep the `_rsd` names and
// hold whichever was asked for.

import { fetchAllPages, fetchByIds } from '../utils/fetchAllPages'
import { invoicesWithDocuments } from './sef/invoiceDocuments'
import { voidedLabel } from './sef/salesDraft'
import type { CardCoverage, CardDirect, CardDocument, CardPayment, CardUsage } from './partnerCard'
import { isRefundRow } from './refund'
import { loadBooksStart, srDate } from './sef/archiveClient'

/** One SEF invoice from before books start, as the card lists it. */
export interface ArchiveCardRow {
  id: string
  direction: 'purchase' | 'sales'
  /** Issue date, else turnover date. */
  date: string | null
  number: string | null
  /** In the invoice's own currency. */
  amount: number | null
  currency: string | null
  /** SEF's raw status (sefStatusWord turns it into a word). */
  status: string | null
  /** Its PDF is already kept: opening it asks SEF nothing. */
  hasPdf: boolean
  /** A received invoice still New on SEF: fetching its PDF would mark it Seen. */
  isNew: boolean
}

export interface PartnerCardData {
  documents: CardDocument[]
  payments: CardPayment[]
  usage: CardUsage[]
  coverage: CardCoverage[]
  direct: CardDirect[]
  withDocs: Set<string>
  /** Books start (YYYY-MM-DD), or null when it is not set (no archive section then). */
  booksStart: string | null
  /** SEF invoices from before books start. Not part of the balance. */
  archive: ArchiveCardRow[]
  /** Why the archive could not be read; the rest of the card stands. */
  archiveError: string | null
}

/** What the balance is built from: the archive is left out on purpose. */
export function balanceInput(data: PartnerCardData) {
  const { documents, payments, usage, coverage, direct } = data
  return { documents, payments, usage, coverage, direct }
}

/** „Fakture sa SEF-a pre 01.11.2026 (ne ulaze u saldo)“ */
export const archiveSectionTitle = (booksStart: string) => `Fakture sa SEF-a pre ${srDate(booksStart)} (ne ulaze u saldo)`

/** „Ulazna“ / „Izlazna“ */
export const archiveDirectionWord = (direction: 'purchase' | 'sales') => (direction === 'sales' ? 'Izlazna' : 'Ulazna')

const digitsOf = (v: unknown) => String(v ?? '').replace(/\D/g, '')
const textOrNull = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)
const amountOrNull = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

async function loadArchive(client: any, partnerId: string, companyId: string | null)
  : Promise<{ booksStart: string | null; archive: ArchiveCardRow[]; archiveError: string | null }> {
  let booksStart: string | null
  try {
    booksStart = await loadBooksStart(client)
  } catch (e) {
    return { booksStart: null, archive: [], archiveError: e instanceof Error ? e.message : String(e) }
  }
  if (!booksStart) return { booksStart: null, archive: [], archiveError: null }
  try {
    const { data: partner, error } = await client.from('partners').select('tax_id').eq('id', partnerId).maybeSingle()
    if (error) throw error
    const pib = digitsOf(partner?.tax_id)
    if (!pib) return { booksStart, archive: [], archiveError: null }
    // SEF writes the PIB with or without "RS"; the pattern finds both, and
    // only an exact match on the digits is kept (a longer number that merely
    // contains this one is another partner).
    const rows = await fetchAllPages<any>((from, to) => {
      let q = client.from('sef_archive')
        .select('id, direction, document_number, partner_vat_number, issue_date, turnover_date, amount, currency, sef_status, pdf_path')
        .ilike('partner_vat_number', `%${pib}%`)
      if (companyId) q = q.eq('company_id', companyId)
      return q.order('issue_date', { ascending: true }).order('id').range(from, to)
    })
    const archive = rows
      .filter(r => digitsOf(r.partner_vat_number) === pib)
      .map((r): ArchiveCardRow => {
        const direction = r.direction === 'sales' ? 'sales' : 'purchase'
        const status = textOrNull(r.sef_status)
        return {
          id: r.id, direction,
          date: textOrNull(r.issue_date) ?? textOrNull(r.turnover_date),
          number: textOrNull(r.document_number),
          amount: amountOrNull(r.amount),
          currency: textOrNull(r.currency),
          status,
          hasPdf: !!textOrNull(r.pdf_path),
          isNew: direction === 'purchase' && (status ?? '').toLowerCase() === 'new',
        }
      })
      .sort((a, b) => (a.date ?? '9999').localeCompare(b.date ?? '9999') || (a.number ?? '').localeCompare(b.number ?? '') || a.id.localeCompare(b.id))
    return { booksStart, archive, archiveError: null }
  } catch (e: any) {
    const why = e instanceof Error ? e.message : (e?.message ?? String(e))
    return { booksStart, archive: [], archiveError: `Fakture sa SEF-a pre početka knjiga nisu mogle da se učitaju: ${why}` }
  }
}

export type CardCurrency = 'RSD' | 'EUR'

export async function loadPartnerCard(client: any, partnerId: string, companyId: string | null, currency: CardCurrency = 'RSD'): Promise<PartnerCardData> {
  const c = currency === 'EUR' ? 'eur' : 'rsd'
  const scoped = (q: any) => (companyId ? q.eq('company_id', companyId) : q)

  const documents = await fetchAllPages<any>((from, to) =>
    scoped(client.from('v_invoice_status')
      .select(`id, invoice_number, invoice_date, due_date, type, document_type, currency, amount, amount_${c}, adjusts_invoice_id, prior_period, advance_open, advance_deducted_${c}`)
      .eq('partner_id', partnerId))
      .order('invoice_date', { ascending: true }).order('id').range(from, to))
  const ids = documents.map(d => d.id)
  const proformaIds = documents.filter(d => d.document_type === 'proforma').map(d => d.id)

  const revenueIds = documents.filter(d => d.type === 'revenue').map(d => d.id)

  const [links, usage, coverage, direct, withDocs, sales, archived] = await Promise.all([
    fetchByIds<any>(ids, chunk => client.from('invoice_transaction_links')
      .select(`invoice_id, transaction_id, allocated_amount_${c}, transactions(transaction_date, deleted_at, type, tx_subtype, note, banks!transactions_bank_id_fkey(name))`)
      .in('invoice_id', chunk)),
    fetchByIds<any>(ids, chunk => client.from('advance_usage').select(`final_invoice_id, advance_invoice_id, amount, amount_${c}`).in('final_invoice_id', chunk)),
    fetchByIds<any>(proformaIds, chunk => client.from('advance_coverage').select('proforma_id, amount').in('proforma_id', chunk)),
    fetchAllPages<any>((from, to) =>
      scoped(client.from('transactions')
        // `type`, `amount` and `amount_rsd` are what the refund rule reads
        // (services/refund.ts), whichever currency the card is in.
        .select(`id, transaction_date, type, amount, amount_rsd${c === 'rsd' ? '' : `, amount_${c}`}, tx_subtype, note, deleted_at, banks!transactions_bank_id_fkey(name)`)
        .eq('partner_id', partnerId).eq('type', 'direct').is('deleted_at', null))
        .order('transaction_date', { ascending: true }).order('id').range(from, to)),
    invoicesWithDocuments(client, ids),
    fetchByIds<any>(revenueIds, chunk => client.from('sef_inbox').select('imported_invoice_id, sef_status')
      .eq('direction', 'sales').in('imported_invoice_id', chunk)),
    loadArchive(client, partnerId, companyId),
  ])
  const voided = new Map<string, string>()
  for (const r of sales || []) {
    const label = voidedLabel(r.sef_status)
    if (r.imported_invoice_id && label) voided.set(r.imported_invoice_id, label)
  }

  // A direct transaction linked to a bill (a reconciled direct payment, a
  // currency difference) is in the balance through its link: not "no bill".
  const linkedTx = new Set((links || []).map((l: any) => l.transaction_id))

  return {
    documents: documents.map(d => ({
      ...d, amount: Number(d.amount) || 0, amount_rsd: Number(d[`amount_${c}`]) || 0,
      advance_open: d.advance_open == null ? null : Number(d.advance_open),
      advance_deducted_rsd: Number(d[`advance_deducted_${c}`]) || 0,
      ...(voided.has(d.id) ? { voided: voided.get(d.id) } : {}),
    })),
    payments: (links || [])
      .filter((l: any) => l.transactions && !l.transactions.deleted_at)
      .map((l: any) => ({
        invoice_id: l.invoice_id, transaction_id: l.transaction_id, date: l.transactions.transaction_date,
        amount_rsd: Number(l[`allocated_amount_${c}`]) || 0, bank: l.transactions.banks?.name ?? null,
        kind: l.transactions.type === 'direct' && String(l.transactions.note || '').startsWith('Kursna razlika') ? 'fx' as const : 'payment' as const,
        direction: l.transactions.tx_subtype === 'revenue' ? 'in' as const : l.transactions.tx_subtype === 'expense' ? 'out' as const : null,
      })),
    usage: (usage || []).map((u: any) => ({
      final_invoice_id: u.final_invoice_id, advance_invoice_id: u.advance_invoice_id, amount_rsd: Number(u[`amount_${c}`]) || 0,
      amount: Number(u.amount) || 0,
    })),
    coverage: (coverage || []).map((c: any) => ({ proforma_id: c.proforma_id, amount: Number(c.amount) || 0 })),
    // An unlinked direct payment shows its size; the direction is what carries
    // the sign. A refund (an expense booked with a minus) is money that came
    // back, so on the card it is money in, not a payment out.
    direct: (direct || []).filter((t: any) => !linkedTx.has(t.id)).map((t: any) => {
      const figure = Number(t[`amount_${c}`]) || 0
      const isRefund = isRefundRow(t)
      return {
        id: t.id, date: t.transaction_date, amount_rsd: Math.abs(figure),
        bank: t.banks?.name ?? null, note: t.note ?? null,
        direction: t.tx_subtype === 'revenue' || isRefund ? 'in' : 'out',
      }
    }),
    withDocs,
    booksStart: archived.booksStart,
    archive: archived.archive,
    archiveError: archived.archiveError,
  }
}
