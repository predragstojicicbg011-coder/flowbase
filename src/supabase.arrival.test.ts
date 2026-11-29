// The arrival must be read before the Supabase client exists: the real client,
// once created, consumes a token fragment and clears it. This loads the REAL
// `src/supabase.ts` with a token in the fragment, over a `createClient` that
// does what supabase-js does to the address (empties the fragment), and asks
// what the arrival module saw. Were `./arrival` imported after the client was
// created, it would have read an empty fragment and said `none`.

export {}

afterEach(() => {
  jest.dontMock('@supabase/supabase-js')
  window.history.replaceState(null, '', '/')
})

it('captures the arrival before the client is created', () => {
  window.history.replaceState(null, '', '/#access_token=AT&expires_in=3600&refresh_token=RT&token_type=bearer&type=invite')
  const seenAtCreate: string[] = []
  let arrival: unknown
  jest.isolateModules(() => {
    jest.doMock('@supabase/supabase-js', () => ({
      createClient: () => {
        seenAtCreate.push(window.location.hash)
        window.location.hash = ''
        return { auth: {} }
      },
    }))
    require('./supabase')
    arrival = require('./arrival').arrival
  })
  expect(seenAtCreate).toHaveLength(1)
  expect(window.location.hash).toBe('')
  expect(arrival).toEqual({ kind: 'link', type: 'invite' })
})
