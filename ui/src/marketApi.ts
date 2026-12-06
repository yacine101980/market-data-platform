export type MarketSession = { id: number; roles: string[] }

export class MarketApiError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export async function marketApi<T>(url: string, options: { body?: object; signal?: AbortSignal } = {}): Promise<T> {
  const { body, signal } = options
  const result = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
  const data = await result.json()
  if (!result.ok) throw new MarketApiError(result.status, data.error || `Erreur HTTP ${result.status}`)
  return data as T
}
