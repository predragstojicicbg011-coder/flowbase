import React from 'react'
import { DOCUMENT_TYPE_LABEL, type DocumentType } from '../services/documentType'

/**
 * Beside a document's number: which kind of document it is, where it is not a
 * plain bill, and a warning when a credit or debit note is not linked to its
 * bill yet. A bill shows nothing.
 */
export default function DocumentTypeTag({ documentType, unlinked, priorPeriod }: { documentType: DocumentType | null | undefined; unlinked: boolean | null | undefined; priorPeriod?: boolean | null }) {
  if (!documentType || documentType === 'invoice') return null
  const credit = documentType === 'credit_note'
  return (
    <span style={{ display: 'inline-flex', gap: '4px', marginLeft: '6px', verticalAlign: 'middle' }}>
      <span style={{ fontSize: '9px', fontWeight: 700, padding: '1px 6px', borderRadius: '20px', whiteSpace: 'nowrap', background: credit ? 'var(--green-a15)' : 'var(--red-a15)', color: credit ? 'var(--green)' : 'var(--red)' }}>
        {DOCUMENT_TYPE_LABEL[documentType]}
      </span>
      {priorPeriod && (
        <span style={{ fontSize: '9px', fontWeight: 700, padding: '1px 6px', borderRadius: '20px', whiteSpace: 'nowrap', background: 'var(--text-2-a15)', color: 'var(--text-2)' }}>
          iz ranijeg perioda
        </span>
      )}
      {unlinked && (
        <span style={{ fontSize: '9px', fontWeight: 700, padding: '1px 6px', borderRadius: '20px', whiteSpace: 'nowrap', background: 'var(--amber-a15)', color: 'var(--amber)' }}>
          nije vezano
        </span>
      )}
    </span>
  )
}
