// ─── companyAccounts ────────────────────────────────────────────────────────
//
// A company's own bank accounts (`company_bank_accounts`), as Settings and the
// account balances read them. The bank link and the opening balance came with
// 20261130140000; a database without them still answers, so a missing column
// reads as "not linked" and "not entered".

export interface CompanyAccount {
  id: string
  company_id: string
  bank_id: string | null
  bank_name: string
  account_number: string
  currency: string
  is_primary: boolean
  swift: string | null
  iban: string | null
  opening_balance: number
  opening_balance_set: boolean
}

export function toCompanyAccount(r: any): CompanyAccount {
  return {
    id: r.id,
    company_id: r.company_id,
    bank_id: r.bank_id ?? null,
    bank_name: r.bank_name ?? '',
    account_number: r.account_number ?? '',
    currency: r.currency ?? 'RSD',
    is_primary: !!r.is_primary,
    swift: r.swift ?? null,
    iban: r.iban ?? null,
    opening_balance: Number(r.opening_balance ?? 0) || 0,
    opening_balance_set: !!r.opening_balance_set,
  }
}

/** The company's accounts, the primary ones first. */
export async function loadCompanyAccounts(client: { from: (t: string) => any }, companyId: string): Promise<CompanyAccount[]> {
  const { data, error } = await client.from('company_bank_accounts').select('*')
    .eq('company_id', companyId).order('is_primary', { ascending: false })
  if (error) throw new Error(`Računi firme nisu učitani: ${error.message}`)
  return (data || []).map(toCompanyAccount)
}
