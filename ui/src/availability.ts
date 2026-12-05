export async function readAvailability(signal?: AbortSignal): Promise<Map<number, number>> {
  const response = await fetch('/api/v1/stock/availability', { signal })
  if (!response.ok) throw new Error(`Stock indisponible (${response.status})`)

  const { data } = await response.json() as { data?: { product_id: number; available_units: number }[] }
  if (!Array.isArray(data) || !data.every((row) => row &&
    Number.isSafeInteger(row.product_id) && row.product_id > 0 &&
    Number.isSafeInteger(row.available_units) && row.available_units >= 0)) {
    throw new Error('Données de stock invalides')
  }
  return new Map(data.map(({ product_id, available_units }) => [product_id, available_units]))
}
