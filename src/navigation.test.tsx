import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from 'react-router-dom'
import { useAddressGo, useAddressSearch } from './navigation'

// Ported from Mintflow (33f1e73, bd3da68). Invented line ids.

/** A button that goes to `href` when there is somewhere to go, and says so when there is not. */
function GoButton({ href }: { href: string }) {
  const go = useAddressGo()
  return go ? <button onClick={() => go(href)}>idi</button> : <span>nema rutera</span>
}

function Where() {
  const { pathname, search } = useLocation()
  return <span>{`na ${pathname}${search}`}</span>
}

function Search() {
  return <span>{`upit: ${useAddressSearch() || 'prazan'}`}</span>
}

describe('reading the address from a page', () => {
  it('is empty outside a router, where the page render tests mount it bare', () => {
    render(<Search />)
    expect(screen.getByText('upit: prazan')).toBeTruthy()
  })

  it('is the query of the address inside one', () => {
    render(<MemoryRouter initialEntries={['/transactions?drawdown=line-a']}><Search /></MemoryRouter>)
    expect(screen.getByText('upit: ?drawdown=line-a')).toBeTruthy()
  })
})

describe('going to an address from a page', () => {
  it('is nothing outside a router, where the page render tests mount it bare', () => {
    render(<GoButton href="/transactions?drawdown=line-a" />)
    expect(screen.getByText('nema rutera')).toBeTruthy()
  })

  it('goes to the address, query and all, inside one', () => {
    render(
      <MemoryRouter initialEntries={['/credits']}>
        <Routes>
          <Route path="/credits" element={<GoButton href="/transactions?drawdown=line-a" />} />
          <Route path="/transactions" element={<Where />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('idi'))
    expect(screen.getByText('na /transactions?drawdown=line-a')).toBeTruthy()
  })
})

describe('replacing the address', () => {
  function Replace({ href }: { href: string }) {
    const go = useAddressGo()
    return go ? <button onClick={() => go(href, { replace: true })}>zameni</button> : null
  }
  function Back() {
    const navigate = useNavigate()
    return <button onClick={() => navigate(-1)}>nazad</button>
  }

  it('changes it without adding a step to Back', () => {
    render(
      <MemoryRouter initialEntries={['/credits', '/transactions?drawdown=line-a']} initialIndex={1}>
        <Routes>
          <Route path="/credits" element={<Where />} />
          <Route path="/transactions" element={<><Replace href="/transactions" /><Back /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByText('zameni'))
    expect(screen.getByText('na /transactions')).toBeTruthy()
    fireEvent.click(screen.getByText('nazad'))
    expect(screen.getByText('na /credits')).toBeTruthy()
  })
})
