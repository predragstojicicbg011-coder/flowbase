import { assetSet, currentAssets, isNewBuild, checkForNewBuild } from './newVersion'

const html = (js: string[], css: string[], extra = '') =>
  '<!doctype html><html><head>' +
  css.map(h => '<link href="' + h + '" rel="stylesheet">').join('') +
  extra +
  js.map(s => '<script defer="defer" src="' + s + '"></script>').join('') +
  '</head><body></body></html>'

describe('assetSet', () => {
  it('returns the sorted js and css assets of a CRA page', () => {
    const page = html(
      ['/static/js/main.bbb.js', '/static/js/453.aaa.chunk.js'],
      ['/static/css/main.ccc.css'],
    )
    expect(assetSet(page)).toEqual([
      '/static/css/main.ccc.css',
      '/static/js/453.aaa.chunk.js',
      '/static/js/main.bbb.js',
    ])
  })
  it('ignores URLs outside /static/ and de-duplicates', () => {
    const page = html(
      ['/static/js/main.bbb.js', '/static/js/main.bbb.js', 'https://cdn.example.com/x.js', '/other/y.js'],
      ['/favicon.css'],
      '<link rel="icon" href="/favicon.ico">',
    )
    expect(assetSet(page)).toEqual(['/static/js/main.bbb.js'])
  })
  it('is empty for a page with no assets', () => {
    expect(assetSet('<html></html>')).toEqual([])
  })
})

describe('currentAssets', () => {
  it('reads the live DOM', () => {
    document.head.innerHTML =
      '<script src="/static/js/main.1.js"></script><link href="/static/css/main.1.css" rel="stylesheet">'
    expect(currentAssets(document)).toEqual(['/static/css/main.1.css', '/static/js/main.1.js'])
    document.head.innerHTML = ''
  })
})

describe('isNewBuild', () => {
  it('is false for identical sets', () => {
    expect(isNewBuild(['/static/js/a.js'], ['/static/js/a.js'])).toBe(false)
  })
  it('is false when either side is empty', () => {
    expect(isNewBuild([], ['/static/js/a.js'])).toBe(false)
    expect(isNewBuild(['/static/js/a.js'], [])).toBe(false)
    expect(isNewBuild([], [])).toBe(false)
  })
  it('is false when the page has loaded extra chunks the HTML does not list', () => {
    expect(isNewBuild(['/static/js/123.abc.chunk.js', '/static/js/main.a.js'], ['/static/js/main.a.js'])).toBe(false)
  })
  it('is true when the HTML lists an asset the page does not have', () => {
    expect(isNewBuild(['/static/js/a.js'], ['/static/js/b.js'])).toBe(true)
    expect(isNewBuild(['/static/js/a.js'], ['/static/js/a.js', '/static/js/b.js'])).toBe(true)
  })
})

describe('checkForNewBuild', () => {
  const doc = () => {
    document.head.innerHTML = '<script src="/static/js/main.old.js"></script>'
    return document
  }
  afterEach(() => { document.head.innerHTML = '' })

  it('fetches index.html uncached and returns the new set', async () => {
    const d = doc()
    const fetcher = jest.fn().mockResolvedValue({ ok: true, text: async () => html(['/static/js/main.new.js'], []) })
    await expect(checkForNewBuild(fetcher as any, d)).resolves.toEqual(['/static/js/main.new.js'])
    expect(fetcher).toHaveBeenCalledWith('/index.html', { cache: 'no-store' })
  })
  it('returns null for the same build', async () => {
    const d = doc()
    const fetcher = jest.fn().mockResolvedValue({ ok: true, text: async () => html(['/static/js/main.old.js'], []) })
    await expect(checkForNewBuild(fetcher as any, d)).resolves.toBeNull()
  })
  it('returns null on a 404 or 500', async () => {
    const d = doc()
    for (const status of [404, 500]) {
      const fetcher = jest.fn().mockResolvedValue({ ok: false, status, text: async () => html(['/static/js/main.new.js'], []) })
      await expect(checkForNewBuild(fetcher as any, d)).resolves.toBeNull()
    }
  })
  it('returns null when offline (fetch rejects)', async () => {
    const d = doc()
    const fetcher = jest.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(checkForNewBuild(fetcher as any, d)).resolves.toBeNull()
  })
  it('returns null when the fetched page has no assets', async () => {
    const d = doc()
    const fetcher = jest.fn().mockResolvedValue({ ok: true, text: async () => '<html>maintenance</html>' })
    await expect(checkForNewBuild(fetcher as any, d)).resolves.toBeNull()
  })
})
