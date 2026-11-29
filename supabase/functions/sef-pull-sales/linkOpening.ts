// After a pull has stored rows, the database is asked to link the ones that are
// an opening-balance invoice (sef_inbox_link_opening, once per company). The
// answer goes into the pass result; a refusal is reported there and never fails
// the pass. This file is copied verbatim into sef-pull-sales (each function is
// deployed on its own); a test keeps the two copies equal.

type RpcClient = {
  rpc: (name: string, args: Record<string, unknown>) =>
    PromiseLike<{ data: unknown; error: { message: string } | null }>
}

export async function linkOpening(
  supabase: RpcClient, companyId: string,
): Promise<{ linked_opening: number } | { linked_opening_error: string }> {
  try {
    const { data, error } = await supabase.rpc('sef_inbox_link_opening', { p_company: companyId })
    if (error) return { linked_opening_error: error.message }
    return { linked_opening: Number(data ?? 0) }
  } catch (e) {
    return { linked_opening_error: e instanceof Error ? e.message : String(e) }
  }
}
