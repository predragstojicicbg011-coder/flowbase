// A new build is recognised by its hashed asset names: every build gives
// index.html fresh /static/js/*.js and /static/css/*.css URLs, so a different
// set in the served page than in the running one means a deploy happened.
// Anything doubtful (offline, non-OK, no assets on either side) is "no".

const ASSET = /(?:src|href)\s*=\s*["']([^"']*\/static\/(?:js\/[^"']+\.js|css\/[^"']+\.css))["']/gi

const finish = (found: Iterable<string>): string[] => Array.from(new Set(found)).sort()

const pathOf = (url: string): string => {
  const i = url.indexOf('/static/')
  return i >= 0 ? url.slice(i) : url
}

export function assetSet(html: string): string[] {
  const found: string[] = []
  for (const m of html.matchAll(ASSET)) found.push(pathOf(m[1]))
  return finish(found)
}

export function currentAssets(doc: Document): string[] {
  const found: string[] = []
  doc.querySelectorAll('script[src], link[href]').forEach(el => {
    const url = el.getAttribute('src') || el.getAttribute('href') || ''
    if (/\/static\/(?:js\/.+\.js|css\/.+\.css)$/.test(url)) found.push(pathOf(url))
  })
  return finish(found)
}

export function isNewBuild(current: string[], fetched: string[]): boolean {
  if (current.length === 0 || fetched.length === 0) return false
  // A new build is one whose HTML names an asset this page does not have.
  // The page may hold MORE than its HTML lists — chunks webpack loads at run
  // time — and that is not a new build.
  const have = new Set(current)
  return fetched.some(a => !have.has(a))
}

export async function checkForNewBuild(
  fetcher: typeof fetch = fetch,
  doc: Document = document,
): Promise<string[] | null> {
  try {
    const res = await fetcher('/index.html', { cache: 'no-store' })
    if (!res.ok) return null
    const fetched = assetSet(await res.text())
    return isNewBuild(currentAssets(doc), fetched) ? fetched : null
  } catch {
    return null
  }
}
