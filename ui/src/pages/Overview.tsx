import { useEffect, useState } from 'react'
import { readAvailability } from '../availability'

type Warehouse = {
  id: number
  name: string
  occupied_units: number
  fill_rate_pct: number | null
  status: string
}

type OverviewData = {
  orders: number | null
  products: number[] | null
  warehouses: Warehouse[] | null
  availability: Map<number, number> | null
}

type StockAlert = {
  event_id: string
  product_id: number
  warehouse_id: number
  remaining_quantity: number
}

type SalesSummary = { status: 'disabled' } | {
  status: 'ready'
  paid_order_count: number
  revenue_cents: number
  average_order_cents: number | null
  orders_by_hour?: { hour_start: string; paid_order_count: number }[]
  order_peak?: { window_start: string; window_end: string; paid_order_count: number; threshold: number; active: boolean }
}

type OrderAlert = { occurred_at: string } & (
  { order_id: number; type: 'payment_failed' | 'reservation_expired' } |
  { cart_ref: string; type: 'cart_abandoned' }
)

const countFormat = new Intl.NumberFormat('fr-FR')
const fillFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })
const percentageFormat = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 })
const euroFormat = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })

async function readJson<T>(url: string, options: RequestInit): Promise<T> {
  const response = await fetch(url, options)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

async function readOrders(signal: AbortSignal) {
  const result = await readJson<{ data?: { orders: string | number }[] }>(
    '/orders-api/summary', { signal },
  )
  const rawCount = result.data?.[0]?.orders
  const count = typeof rawCount === 'string' && /^\d+$/.test(rawCount)
    ? Number(rawCount)
    : rawCount
  if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
    throw new Error('Nombre de commandes invalide')
  }
  return count
}

async function readProducts(signal: AbortSignal) {
  const result = await readJson<{ data?: { products: { product_id: number }[] }; errors?: unknown[] }>(
    '/catalog-api/graphql', {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'query OverviewProducts { products { product_id } }' }),
    },
  )
  if (result.errors?.length || !Array.isArray(result.data?.products)) {
    throw new Error('Liste de produits invalide')
  }
  return result.data.products.map(({ product_id }) => product_id)
}

async function readWarehouses(signal: AbortSignal) {
  const result = await readJson<{ data?: Warehouse[] }>('/api/warehouses', { signal })
  if (!Array.isArray(result.data) || !result.data.every((warehouse) =>
    warehouse && Number.isFinite(warehouse.occupied_units) && typeof warehouse.name === 'string',
  )) {
    throw new Error('Liste des entrepôts invalide')
  }
  return result.data
}

function valueOrNull<T>(result: PromiseSettledResult<T>) {
  return result.status === 'fulfilled' ? result.value : null
}

function Overview({ showOrderAlerts = false }: { showOrderAlerts?: boolean }) {
  const [data, setData] = useState<OverviewData | null>(null)
  const [stockAlerts, setStockAlerts] = useState<StockAlert[] | null>()
  const [sales, setSales] = useState<SalesSummary | null>()
  const [orderAlerts, setOrderAlerts] = useState<OrderAlert[] | null>()
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const timeout = window.setTimeout(() => controller.abort(), 8000)
    let active = true

    void Promise.allSettled([
      readOrders(controller.signal),
      readProducts(controller.signal),
      readWarehouses(controller.signal),
      readAvailability(controller.signal),
    ]).then(([orders, products, warehouses, availability]) => {
      window.clearTimeout(timeout)
      if (active) {
        setData({
          orders: valueOrNull(orders), products: valueOrNull(products),
          warehouses: valueOrNull(warehouses), availability: valueOrNull(availability),
        })
      }
    })

    return () => {
      active = false
      window.clearTimeout(timeout)
      controller.abort()
    }
  }, [refresh])

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined

    async function pollDashboard() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
        const [stockResult, salesResult, orderResult] = await Promise.allSettled([
          readJson<{ alerts: StockAlert[] }>('/analytics-api/v1/dashboard/summary', { signal }),
          readJson<SalesSummary>('/analytics-api/v1/dashboard/sales', { signal }),
          showOrderAlerts ? readJson<{ data: OrderAlert[] }>('/orders-api/v1/order-alerts', { signal }) : Promise.resolve({ data: [] }),
        ])
        if (!controller.signal.aborted) {
          const alerts = valueOrNull(stockResult)?.alerts
          setStockAlerts(Array.isArray(alerts) ? alerts : null)
          setSales(valueOrNull(salesResult))
          const recent = valueOrNull(orderResult)?.data
          setOrderAlerts(Array.isArray(recent) ? recent : null)
        }
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(pollDashboard, 5000)
      }
    }

    void pollDashboard()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [refresh, showOrderAlerts])

  const warehouses = data?.warehouses
  const alerts = warehouses?.filter((warehouse) => warehouse.status === 'SATURATION_PROCHE') ?? []
  const occupied = warehouses?.reduce((total, warehouse) => total + warehouse.occupied_units, 0) ?? null
  const tracked = data?.products?.filter((product) => data.availability?.has(product)) ?? []
  const stockoutRate = tracked.length
    ? tracked.filter((product) => data?.availability?.get(product) === 0).length / tracked.length
    : null
  const hourlyOrders = sales?.status === 'ready' ? sales.orders_by_hour : undefined
  const orderPeak = sales?.status === 'ready' ? sales.order_peak : undefined
  const maxHourlyOrders = Math.max(1, ...(hourlyOrders ?? []).map(({ paid_order_count }) => paid_order_count))
  const indicators = [
    ['Commandes enregistrées', data?.orders ?? null],
    ['Produits actifs', data?.products?.length ?? null],
    ['Unités en stock', occupied],
    ['Entrepôts en alerte', warehouses ? alerts.length : null],
  ] as const

  return (
    <>
      <header className="page-header">
        <h1>Vue d’ensemble</h1>
        <button type="button" disabled={!data} onClick={() => {
          setData(null)
          setRefresh((previous) => previous + 1)
        }}>
          Actualiser
        </button>
      </header>

      {data ? (
        <>
          <section className="kpis" aria-label="Indicateurs Market">
            {indicators.map(([label, count]) => (
              <article className="card" key={label}>
                <p>{label}</p>
                {count === null ? <p className="muted">Indisponible</p> : <h2>{countFormat.format(count)}</h2>}
              </article>
            ))}
            <article className="card">
              <p>Rupture parmi les produits suivis</p>
              {stockoutRate === null ? <p className="muted">Indisponible</p> : <h2>{percentageFormat.format(stockoutRate)}</h2>}
            </article>
          </section>

          <section className="panel" aria-labelledby="overview-alerts-heading">
            <h2 id="overview-alerts-heading">Alertes de saturation</h2>
            {warehouses === null ? (
              <p role="status">Service Stock indisponible.</p>
            ) : alerts.length > 0 ? (
              <ul>
                {alerts.map((warehouse) => (
                  <li key={warehouse.id}>
                    {warehouse.name} · {warehouse.fill_rate_pct === null
                      ? 'saturation proche'
                      : `${fillFormat.format(warehouse.fill_rate_pct)} % d’occupation`}
                  </li>
                ))}
              </ul>
            ) : (
              <p>Aucune alerte de saturation.</p>
            )}
          </section>
        </>
      ) : <p role="status">Chargement des indicateurs…</p>}

      <section className="panel" aria-labelledby="overview-sales-heading">
        <h2 id="overview-sales-heading">Ventes du jour</h2>
        {sales?.status === 'ready' ? (
          <dl className="kpis">
            <div className="card">
              <dt>Commandes payées</dt>
              <dd>{countFormat.format(sales.paid_order_count)}</dd>
            </div>
            <div className="card">
              <dt>Chiffre d’affaires</dt>
              <dd>{euroFormat.format(sales.revenue_cents / 100)}</dd>
            </div>
            <div className="card">
              <dt>Panier moyen</dt>
              <dd>{sales.average_order_cents === null ? '—' : euroFormat.format(sales.average_order_cents / 100)}</dd>
            </div>
          </dl>
        ) : (
          <p role="status">
            {sales?.status === 'disabled' ? 'En attente du flux Commandes.' : 'Ventes indisponibles pour le moment.'}
          </p>
        )}
      </section>

      {hourlyOrders && (
        <section className="panel" aria-labelledby="overview-hourly-heading">
          <h2 id="overview-hourly-heading">Commandes payées par heure</h2>
          {hourlyOrders.length > 0 ? (
            <ul className="hourly-sales">
              {hourlyOrders.map(({ hour_start, paid_order_count }) => (
                <li key={hour_start}>
                  <time dateTime={hour_start} title={hour_start}>{hour_start.slice(11, 16)}</time>
                  <span className="hourly-sales-track" aria-hidden="true">
                    <span style={{ width: `${100 * paid_order_count / maxHourlyOrders}%` }} />
                  </span>
                  <span>{countFormat.format(paid_order_count)}</span>
                </li>
              ))}
            </ul>
          ) : <p>Aucune commande payée aujourd’hui.</p>}
        </section>
      )}

      {showOrderAlerts && <section className="panel" aria-labelledby="checkout-alerts-heading" aria-live="polite">
        <h2 id="checkout-alerts-heading">Alertes de commande</h2>
        {orderPeak?.active && <p><strong>Pic de commandes payées</strong> · {orderPeak.paid_order_count} dans la fenêtre courante (seuil {orderPeak.threshold}).</p>}
        {orderAlerts === undefined ? <p>Chargement des alertes…</p> : orderAlerts === null ? (
          <p>Alertes de commande indisponibles.</p>
        ) : orderAlerts.length === 0 && !orderPeak?.active ? <p>Aucune alerte récente.</p> : (
          orderAlerts.length > 0 && <ul>{orderAlerts.map((alert) => (
            <li key={alert.type === 'cart_abandoned' ? alert.cart_ref : alert.order_id}>
              {alert.type === 'cart_abandoned' ? 'Panier abandonné' :
                `${alert.type === 'payment_failed' ? 'Paiement refusé' : 'Réservation expirée'} · commande #${alert.order_id}`} ·{' '}
              <time dateTime={alert.occurred_at}>{new Date(alert.occurred_at).toLocaleTimeString('fr-FR')}</time>
            </li>
          ))}</ul>
        )}
      </section>}

      <section className="panel" aria-labelledby="stock-alerts-heading" aria-live="polite">
        <h2 id="stock-alerts-heading">Alertes de stock critique</h2>
        {stockAlerts === undefined ? (
          <p>Chargement des alertes…</p>
        ) : stockAlerts === null ? (
          <p>Alertes de stock indisponibles.</p>
        ) : stockAlerts.length === 0 ? (
          <p>Aucune alerte de stock critique.</p>
        ) : (
          <ul>
            {stockAlerts.map((alert) => (
              <li key={alert.event_id}>
                Produit {alert.product_id} ·{' '}
                {warehouses?.find((warehouse) => warehouse.id === alert.warehouse_id)?.name
                  ?? `Entrepôt ${alert.warehouse_id}`} ·{' '}
                <strong>
                  {countFormat.format(alert.remaining_quantity)} {alert.remaining_quantity === 1 ? 'unité restante' : 'unités restantes'}
                </strong>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

export default Overview
