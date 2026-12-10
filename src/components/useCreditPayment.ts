import { useState, useEffect, useRef } from 'react'
import { supabase } from '../supabase'
import { closeCreditIfSettled } from '../services/closeCreditIfSettled'

export interface CreditOption {
  id: string
  name: string
  bank: string
  rate_description: string
  /**
   * The credit's own currency, which every instalment figure is in. A loan
   * may be indexed to EUR or taken in RSD; a payment booked against it goes
   * through the ordinary book-amount rules from this currency.
   */
  currency: string
  /**
   * `revolving` or `annuity`, and the transaction dialog cannot do without it
   * (Mintflow 3cba289).
   *
   * A revolving facility is repaid by a MOVEMENT, outside the schedule — there
   * is no scheduled principal row to tick — and an annuity never is. The
   * principal/interest choice is offered on the strength of this column, so a
   * list that left it out would read every line as an annuity and hide the one
   * question it exists to ask.
   */
  kind?: string | null
  /** The bounds `refuseMovement` weighs a repayment against. Null is no bound. */
  disbursement_date?: string | null
  maturity_date?: string | null
  /** The line's limit; null is none. A repayment ignores it. */
  credit_limit?: number | string | null
  /**
   * What the credit row says is owed. On a revolving line it is the net of
   * the movements, and a line that owes one with NO movement is refused a
   * movement until it is saved on Krediti (`refuseUnopenedLine`, Ruling R14).
   */
  principal_amount?: number | string | null
}

export interface CreditInstallment {
  id: string
  installment_no: number
  due_date: string
  principal_amount: number
  interest_amount: number
  total_amount: number
  status: string
  paid_amount?: number | null
}

/**
 * A saved credit payment opened in the entry dialog: the credit it paid, the
 * instalments it paid, and what it paid on each (its legs, in the credit's
 * own currency). See `useCreditPayment`.
 */
export interface OwnPayment {
  creditId: string
  installmentIds: string[]
  paidHere: Record<string, number>
}

/**
 * The columns of a credit a payment is offered against. Named once, because
 * two reads use them (the active list, and a saved payment's own credit read
 * by id); `creditPayment.callers.test.ts` reads this constant to hold that
 * `currency` is among them.
 */
const CREDIT_COLUMNS = 'id, name, bank, rate_description, currency, kind, disbursement_date, maturity_date, credit_limit, principal_amount'
const INSTALMENT_COLUMNS = 'id, installment_no, due_date, principal_amount, interest_amount, total_amount, status, paid_amount'

/** A credit as the picker holds it: a credit with no currency is a dinar credit. */
const asOption = (c: any): CreditOption => ({ ...c, currency: c.currency || 'RSD' })

/**
 * The credits a payment may pay, and the outstanding instalments of the one
 * picked.
 *
 * `own` is a saved credit payment being changed (Mintflow delivery 2, Task 8).
 * Its credit is offered even when it is no longer active -- the payment may
 * be what closed it -- and when that credit is picked its list also holds the
 * instalments the payment paid, PAID OR NOT, shown as they will stand once
 * the payment is removed (its own amount off, never below zero), and those
 * are the ones ticked instead of the first outstanding one -- except one the
 * owner marked unpaid by hand (outstanding, nothing paid), which is listed
 * unticked (Mintflow final review M2). Picking another credit lists that one
 * as always.
 */
export function useCreditPayment(own?: OwnPayment | null) {
  const [credits, setCredits] = useState<CreditOption[]>([])
  const [selectedCreditId, setSelectedCreditId] = useState('')
  const [creditInstallments, setCreditInstallments] = useState<CreditInstallment[]>([])
  const [selectedInstallmentIds, setSelectedInstallmentIds] = useState<string[]>([])
  // Read when the lists load, not a reason to load them again.
  const ownRef = useRef(own)
  ownRef.current = own

  useEffect(() => {
    let cancelled = false
    const load = async () => {
      const { data } = await supabase.from('credits').select(CREDIT_COLUMNS).eq('status', 'active').order('name')
      if (cancelled || !data) return
      const mine = ownRef.current?.creditId
      if (mine && !data.some((c: any) => c.id === mine)) {
        const { data: closed } = await supabase.from('credits').select(CREDIT_COLUMNS).eq('id', mine)
        if (cancelled) return
        setCredits([...data, ...(closed || [])].map(asOption))
        return
      }
      setCredits(data.map(asOption))
    }
    load()
    return () => { cancelled = true }
  }, [])

  useEffect(() => {
    if (!selectedCreditId) { setCreditInstallments([]); setSelectedInstallmentIds([]); return }
    const mine = ownRef.current && ownRef.current.creditId === selectedCreditId
      && ownRef.current.installmentIds.length > 0 ? ownRef.current : null
    const load = async () => {
      const { data } = await supabase
        .from('credit_installments')
        .select(INSTALMENT_COLUMNS)
        .eq('credit_id', selectedCreditId)
        .eq('status', 'outstanding')
        .order('due_date')
      if (!data) return
      if (!mine) {
        setCreditInstallments(data)
        // Auto-select first outstanding installment
        if (data.length > 0) setSelectedInstallmentIds([data[0].id])
        return
      }
      // The payment's own instalments, as its removal will leave them: its
      // own amount off, to the cent, and paid only when what is left still
      // covers the instalment (the dialog's own 0,01 tolerance; nothing paid
      // covers nothing, as Mintflow's `isCovered` has it).
      const { data: paid } = await supabase.from('credit_installments').select(INSTALMENT_COLUMNS).in('id', mine.installmentIds)
      const asRemoved = (i: CreditInstallment): CreditInstallment => {
        if (!mine.installmentIds.includes(i.id)) return i
        const left = Math.max(0, Math.round(((Number(i.paid_amount) || 0) - (mine.paidHere[i.id] || 0)) * 100) / 100)
        const total = Number(i.total_amount) || 0
        return { ...i, paid_amount: left, status: left > 0 && left >= total - 0.01 ? 'paid' : 'outstanding' }
      }
      const asRead = [...data, ...((paid || []) as CreditInstallment[]).filter(p => !data.some((o: CreditInstallment) => o.id === p.id))]
      // Marked unpaid by hand on Krediti (`credit_installment_mark_unpaid`):
      // outstanding with nothing paid while this payment's rows still name it.
      // It is listed but not ticked, so pressing Save does not pay it again
      // behind the owner's back; he ticks it himself if he wants it paid.
      const unpaidByHand = new Set(asRead
        .filter(i => mine.installmentIds.includes(i.id) && i.status === 'outstanding' && !((Number(i.paid_amount) || 0) > 0))
        .map(i => i.id))
      const merged = asRead
        .map(asRemoved)
        .sort((a, b) => String(a.due_date).localeCompare(String(b.due_date)))
      setCreditInstallments(merged)
      setSelectedInstallmentIds(mine.installmentIds.filter(id => merged.some(i => i.id === id) && !unpaidByHand.has(id)))
    }
    load()
  }, [selectedCreditId])

  const toggleInstallment = (id: string) =>
    setSelectedInstallmentIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    )

  /**
   * Tick nothing, deliberately (Mintflow 3cba289).
   *
   * A PRINCIPAL REPAYMENT SELECTS NO INSTALMENT, and the effect above has just
   * ticked the first outstanding one for whoever picked the credit. Leaving it
   * ticked would show a payment of the whole bank line beside an instalment it
   * is not paying, and the summary on the review step would count it.
   * `toggleAll` cannot be used for this: it is a toggle, and it ticks
   * everything when nothing is ticked.
   */
  const clearInstallments = () => setSelectedInstallmentIds([])

  const toggleAll = () =>
    setSelectedInstallmentIds(prev =>
      prev.length === creditInstallments.length ? [] : creditInstallments.map(i => i.id)
    )

  const selectedTotal = creditInstallments
    .filter(i => selectedInstallmentIds.includes(i.id))
    .reduce((s, i) => s + i.total_amount, 0)

  /** The selected credit's currency — what `selectedTotal` and every instalment are in. */
  const selectedCurrency = credits.find(c => c.id === selectedCreditId)?.currency || null

  const reset = () => {
    setSelectedCreditId('')
    setCreditInstallments([])
    setSelectedInstallmentIds([])
  }

  return {
    credits, selectedCreditId, setSelectedCreditId,
    creditInstallments, selectedInstallmentIds,
    toggleInstallment, toggleAll, clearInstallments, selectedTotal, selectedCurrency, reset,
  }
}

export async function closeCreditInstallments(
  txId: string,
  txDate: string,
  selectedInstallmentIds: string[],
  selectedCreditId: string
) {
  if (!selectedInstallmentIds.length) return
  await supabase
    .from('credit_installments')
    .update({ status: 'paid', paid_date: txDate, transaction_id: txId, updated_at: new Date().toISOString() })
    .in('id', selectedInstallmentIds)
  // Same check, same silence about a failure to close, through the one rule:
  // `closeCreditIfSettled` leaves a revolving line open when its last interest
  // instalment is paid, which the copy that was here did not (Mintflow 851caef).
  await closeCreditIfSettled(selectedCreditId)
}
