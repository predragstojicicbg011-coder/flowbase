import React, { useState } from 'react'

export function Card({ children, style = {}, hoverable = false, onClick }: {
  children: React.ReactNode
  style?: React.CSSProperties
  hoverable?: boolean
  onClick?: () => void
}) {
  const [h, setH] = useState(false)
  return (
    <div
      onMouseEnter={() => hoverable && setH(true)}
      onMouseLeave={() => setH(false)}
      onClick={onClick}
      style={{
        background: 'var(--surface)',
        borderRadius: 12,
        border: `1px solid ${h ? 'var(--border-strong)' : 'var(--border)'}`,
        boxShadow: h ? '0 8px 28px var(--shade-a45)' : '0 2px 12px var(--shade-a25)',
        transition: 'all 0.18s',
        cursor: onClick ? 'pointer' : 'default',
        ...style,
      }}
    >
      {children}
    </div>
  )
}