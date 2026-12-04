import React from 'react'

type Color = 'green' | 'red' | 'amber' | 'blue' | 'purple' | 'pink' | 'neutral'

const palette: Record<Color, [string, string]> = {
  green:   ['var(--pill-green-fg)', 'var(--pill-green-bg)'],
  red:     ['var(--pill-red-fg)', 'var(--pill-red-bg)'],
  amber:   ['var(--pill-amber-fg)', 'var(--pill-amber-bg)'],
  blue:    ['var(--pill-blue-fg)', 'var(--pill-blue-bg)'],
  purple:  ['var(--pill-purple-fg)', 'var(--pill-purple-bg)'],
  pink:    ['var(--pill-pink-fg)', 'var(--pill-pink-bg)'],
  neutral: ['var(--pill-neutral-fg)', 'var(--pill-neutral-bg)'],
}

export function Pill({ children, color = 'blue', size = 'sm' }: {
  children: React.ReactNode
  color?: Color
  size?: 'sm' | 'md'
}) {
  const [fg, bg] = palette[color] ?? palette.blue
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      padding: size === 'sm' ? '2px 9px' : '4px 11px',
      borderRadius: 9999,
      background: bg,
      color: fg,
      fontSize: size === 'sm' ? '10.5px' : '11.5px',
      fontWeight: 600,
      letterSpacing: '0.02em',
      whiteSpace: 'nowrap',
    }}>
      {children}
    </span>
  )
}