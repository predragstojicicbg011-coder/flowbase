import React from 'react'

// ── Badge types ───────────────────────────────────────────
type StatusType = 'paid' | 'unpaid' | 'partial' | 'overdue'
type TxType     = 'direct' | 'invoice_payment' | 'passthrough'
type AlertLevel = 'ok' | 'warn' | 'info'

// ── Status Badge ──────────────────────────────────────────
export function StatusBadge({ status }: { status: StatusType }) {
  const map: Record<StatusType, { bg: string; color: string; label: string }> = {
    paid:    { bg: 'var(--chip-green-bg)', color: 'var(--chip-green-fg)', label: 'plaćeno' },
    unpaid:  { bg: 'var(--chip-gray-bg)', color: 'var(--chip-gray-fg)', label: 'neplaćeno' },
    partial: { bg: 'var(--entity-const-a12)', color: 'var(--chip-amber-fg)', label: 'delimično' },
    overdue: { bg: 'var(--chip-red-bg)', color: 'var(--chip-red-fg)', label: 'u kašnjenju' },
  }
  const v = map[status] ?? map.unpaid
  return <Pill bg={v.bg} color={v.color}>{v.label}</Pill>
}

// ── Transaction Type Badge ────────────────────────────────
export function TxBadge({ type }: { type: TxType }) {
  const map: Record<TxType, { bg: string; color: string; label: string }> = {
    direct:          { bg: 'var(--chip-green-bg)', color: 'var(--chip-green-fg)', label: 'direktna' },
    invoice_payment: { bg: 'var(--chip-blue-bg)', color: 'var(--chip-blue-fg)', label: 'plać. fakture' },
    passthrough:     { bg: 'var(--purple-a10)', color: 'var(--chip-violet-fg)', label: 'prolazna' },
  }
  const v = map[type] ?? map.direct
  return <Pill bg={v.bg} color={v.color}>{v.label}</Pill>
}

// ── Alert Dot ─────────────────────────────────────────────
export function AlertDot({ level }: { level: AlertLevel }) {
  const colors: Record<AlertLevel, string> = {
    ok:   'var(--entity-constel)',
    warn: 'var(--entity-const)',
    info: 'var(--entity-sfbc)',
  }
  return (
    <div style={{
      width: '6px', height: '6px', borderRadius: '50%',
      background: colors[level], flexShrink: 0, marginTop: '5px',
    }}/>
  )
}

// ── Trend Badge ───────────────────────────────────────────
export function TrendBadge({ pct, up }: { pct: number; up: boolean }) {
  return (
    <span style={{
      fontSize: '10px', fontWeight: '600', padding: '2px 7px', borderRadius: '9999px',
      background: up ? 'var(--chip-green-bg)' : 'var(--chip-red-bg)',
      color: up ? 'var(--chip-green-fg-3)' : 'var(--chip-red-fg)',
    }}>
      {up ? '↑' : '↓'} {Math.abs(pct)}%
    </span>
  )
}

// ── Portal Badge ──────────────────────────────────────────
export function PortalBadge({ children }: { children: React.ReactNode }) {
  return (
    <div style={{
      display: 'inline-flex', alignItems: 'center', gap: '6px',
      background: 'var(--chip-green-bg)', color: 'var(--chip-green-fg-2)', fontSize: '11px',
      fontWeight: '500', padding: '4px 12px', borderRadius: '9999px',
      letterSpacing: '0.06em', textTransform: 'uppercase',
    }}>
      <div style={{ width: '6px', height: '6px', borderRadius: '50%', background: 'var(--entity-constel)' }}/>
      {children}
    </div>
  )
}

// ── Shared pill primitive ─────────────────────────────────
function Pill({ bg, color, children }: { bg: string; color: string; children: React.ReactNode }) {
  return (
    <span style={{
      fontSize: '10px', fontWeight: '500', padding: '2px 9px',
      borderRadius: '9999px', background: bg, color, whiteSpace: 'nowrap',
    }}>
      {children}
    </span>
  )
}
