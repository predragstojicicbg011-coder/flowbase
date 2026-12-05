import React from 'react'
import { render, screen } from '@testing-library/react'
import { ReportCard } from './Reports'

jest.mock('../supabase', () => ({ supabase: {} }))

const neutral = { id: 'n', title: 'Neutralni izveštaj', desc: 'opis', icon: 'x', color: 'var(--neutral-700)', bg: 'var(--chip-gray-bg)' }
const coloured = { id: 'c', title: 'Obojeni izveštaj', desc: 'opis', icon: 'x', color: 'var(--green)', bg: 'var(--green-a08)' }


describe('ReportCard: the chosen card shows which one it is', () => {
  it('a Reference card, when chosen, is outlined in the Reference accent, not the invisible #444', () => {
    const { container } = render(<ReportCard report={neutral} active onClick={() => {}} onView={() => {}} />)
    const el = container.firstChild as HTMLElement
    expect(el.style.border).toBe('1.5px solid var(--text-2)')
    // Its chips keep their light background, so the button text stays readable.
    const btn = screen.getByRole('button')
    expect(btn.style.background).toBe('var(--chip-gray-bg)')
    expect(btn.style.color).toBe('var(--neutral-700)')
  })

  it('a coloured card, when chosen, is outlined in its own colour and tinted', () => {
    const { container } = render(<ReportCard report={coloured} active onClick={() => {}} onView={() => {}} />)
    const el = container.firstChild as HTMLElement
    expect(el.style.border).toBe('1.5px solid var(--green)')
    expect(el.style.background).toContain('color-mix')
  })

  it('a card not chosen has the quiet outline', () => {
    const { container } = render(<ReportCard report={neutral} active={false} onClick={() => {}} onView={() => {}} />)
    expect((container.firstChild as HTMLElement).style.border).toBe('1px solid var(--ink-a06)')
  })
})
