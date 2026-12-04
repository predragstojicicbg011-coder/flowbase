import { useState, useEffect } from 'react'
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

export function useCreditPayment() {
  const [credits, setCredits] = useState<CreditOption[]>([])
  const [selectedCreditId, setSelectedCreditId] = useState('')
  const [creditInstallments, setCreditInstallments] = useState<CreditInstallment[]>([])
  const [selectedInstallmentIds, setSelectedInstallmentIds] = useState<string[]>([])

  useEffect(() => {
    supabase
      .from('credits')
      .select('id, name, bank, rate_description, currency, kind, disbursement_date, maturity_date, credit_limit, principal_amount')
      .eq('status', 'active')
      .order('name')
      .then(({ data }) => {
        if (data) setCredits(data.map((c: any) => ({ ...c, currency: c.currency || 'RSD' })))
      })
  }, [])

  useEffect(() => {
    if (!selectedCreditId) { setCreditInstallments([]); setSelectedInstallmentIds([]); return }
    supabase
      .from('credit_installments')
      .select('id, installment_no, due_date, principal_amount, interest_amount, total_amount, status, paid_amount')
      .eq('credit_id', selectedCreditId)
      .eq('status', 'outstanding')
      .order('due_date')
      .then(({ data }) => {
        if (data) {
          setCreditInstallments(data)
          // Auto-select first outstanding installment
          if (data.length > 0) setSelectedInstallmentIds([data[0].id])
        }
      })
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
