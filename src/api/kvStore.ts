const KV_PREFIX = '/api/v1/kvstore'

function kvUrl(key: string): string {
  const segments = key.split('/').filter(Boolean).map(encodeURIComponent)
  return `${KV_PREFIX}/${segments.join('/')}`
}

export async function kvGet(key: string): Promise<string | null> {
  const r = await fetch(kvUrl(key))
  if (r.status === 404) return null
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(text || `KV GET failed (${r.status})`)
  }
  const text = await r.text()
  return text.length ? text : null
}

export async function kvPut(key: string, value: string): Promise<void> {
  const r = await fetch(kvUrl(key), {
    method: 'PUT',
    headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
    body: value,
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(text || `KV PUT failed (${r.status})`)
  }
}

export async function kvDelete(key: string): Promise<void> {
  const r = await fetch(kvUrl(key), { method: 'DELETE' })
  if (r.status === 404) return
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(text || `KV DELETE failed (${r.status})`)
  }
}
