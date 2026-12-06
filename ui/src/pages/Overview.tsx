import { useEffect, useState } from 'react'
import type { KeyboardEvent } from 'react'
import './Overview.css'
import { readAvailability } from '../availability'

type Warehouse = {
  id: number
  name: string
  occupied_units: number
  fill_rate_pct: number | null
  status: string
}

type Product = { product_id: number; name: string }

type OverviewData = {
  orders: number | null
  products: Product[] | null
  warehouses: Warehouse[] | null
  availability: Map<number, number> | null
}

type StockAlert = {
  event_id: string
  product_id: number
  warehouse_id: number
  remaining_quantity: number
  occurred_at?: string
}

type HourlySale = { hour_start: string; paid_order_count: number }

type SalesSummary = { status: 'disabled' } | {
  status: 'ready'
  business_date?: string
  paid_order_count: number
  revenue_cents: number
  average_order_cents: number | null
  orders_by_hour?: HourlySale[]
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
const syncTimeFormat = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'medium' })
const timeFormat = new Intl.DateTimeFormat('fr-FR', { timeStyle: 'short' })
const dateFormat = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', timeZone: 'UTC' })
const dateTimeFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
const hourLabel = (hour: number) => `${String(hour).padStart(2, '0')} h`
const paidOrdersLabel = (count: number) => `${countFormat.format(count)} ${count === 1 ? 'commande payée' : 'commandes payées'}`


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
  const result = await readJson<{ data?: { products: Product[] }; errors?: unknown[] }>(
    '/catalog-api/graphql', {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: 'query OverviewProducts { products { product_id name } }' }),
    },
  )
  if (result.errors?.length || !Array.isArray(result.data?.products)) {
    throw new Error('Liste de produits invalide')
  }
  return result.data.products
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

function HourlySales({ sales }: { sales: HourlySale[] }) {
  const [pickedHour, setPickedHour] = useState<number | null>(null)
  const totals = Array<number>(24).fill(0)
  for (const { hour_start, paid_order_count } of sales) {
    const hour = Number(hour_start.slice(11, 13))
    if (Number.isInteger(hour) && hour >= 0 && hour < 24) totals[hour] += paid_order_count
  }
  const maximum = Math.max(...totals)
  const selected = pickedHour ?? totals.indexOf(maximum)

  function selectWithKeyboard(event: KeyboardEvent<HTMLButtonElement>, hour: number) {
    const next = { ArrowLeft: Math.max(0, hour - 1), ArrowRight: Math.min(23, hour + 1), Home: 0, End: 23 }[event.key]
    if (next === undefined) return
    event.preventDefault()
    setPickedHour(next)
    event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(`[data-hour="${next}"]`)?.focus()
  }

  return <section className="overview-trend" aria-labelledby="overview-hourly-heading">
    <div className="overview-trend-head">
      <h3 id="overview-hourly-heading">Commandes payées par heure</h3>
      {maximum > 0 && <p><strong>{hourLabel(selected)}</strong> · {paidOrdersLabel(totals[selected])}</p>}
    </div>
    {maximum === 0 ? <p className="overview-empty">Aucune commande payée aujourd’hui.</p> : <>
      <div className="overview-bars" role="group" aria-label="Ventes par heure, utilisez les flèches pour changer d’heure">
        {totals.map((total, hour) => <button key={hour} type="button" className="overview-bar" data-hour={hour}
          tabIndex={hour === selected ? 0 : -1} aria-pressed={hour === selected}
          aria-label={`${hourLabel(hour)}, ${paidOrdersLabel(total)}`} title={`${hourLabel(hour)} · ${paidOrdersLabel(total)}`}
          onKeyDown={(event) => selectWithKeyboard(event, hour)} onClick={() => setPickedHour(hour)}>
          <span aria-hidden="true" style={{ height: `${100 * total / maximum}%` }} />
        </button>)}
      </div>
      <div className="overview-chart-hours" aria-hidden="true"><span>00 h</span><span>06 h</span><span>12 h</span><span>18 h</span><span>23 h</span></div>
    </>}
  </section>
}

function Overview({ showOrderAlerts = false }: { showOrderAlerts?: boolean }) {
  const [data, setData] = useState<OverviewData | null>(null)
  const [stockAlerts, setStockAlerts] = useState<StockAlert[] | null>()
  const [sales, setSales] = useState<SalesSummary | null>()
  const [orderAlerts, setOrderAlerts] = useState<OrderAlert[] | null>()
  const [refresh, setRefresh] = useState(0)
  const [stockRefresh, setStockRefresh] = useState(-1)
  const [liveRefresh, setLiveRefresh] = useState<{ request: number; checkedAt: Date } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined

    async function pollIndicators() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
      const [orders, products, warehouses, availability] = await Promise.allSettled([
        readOrders(signal), readProducts(signal), readWarehouses(signal), readAvailability(signal),
      ])
      if (controller.signal.aborted) return
      setData({ orders: valueOrNull(orders), products: valueOrNull(products),
        warehouses: valueOrNull(warehouses), availability: valueOrNull(availability) })
      setStockRefresh(refresh)
      timer = window.setTimeout(pollIndicators, 15000)
    }

    void pollIndicators()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [refresh])

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined

    async function pollDashboard() {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
      const [stockResult, salesResult, orderResult] = await Promise.allSettled([
        readJson<{ alerts: StockAlert[] }>('/analytics-api/v1/dashboard/summary', { signal }),
        readJson<SalesSummary>('/analytics-api/v1/dashboard/sales', { signal }),
        showOrderAlerts ? readJson<{ data: OrderAlert[] }>('/orders-api/v1/order-alerts', { signal }) : Promise.resolve({ data: [] }),
      ])
      if (controller.signal.aborted) return
      const alerts = valueOrNull(stockResult)?.alerts
      const recent = valueOrNull(orderResult)?.data
      setStockAlerts(Array.isArray(alerts) ? alerts : null)
      setSales(valueOrNull(salesResult))
      setOrderAlerts(Array.isArray(recent) ? recent : null)
      setLiveRefresh({ request: refresh, checkedAt: new Date() })
      timer = window.setTimeout(pollDashboard, 5000)
    }

    void pollDashboard()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [refresh, showOrderAlerts])

  const refreshing = stockRefresh !== refresh || liveRefresh?.request !== refresh
  const partial = Object.values(data ?? {}).some((value) => value === null) || stockAlerts === null || sales === null || orderAlerts === null
  const warehouses = data?.warehouses
  const capacityAlerts = warehouses?.filter((warehouse) => warehouse.status === 'SATURATION_PROCHE') ?? []
  const occupied = warehouses?.reduce((total, warehouse) => total + warehouse.occupied_units, 0) ?? null
  const productNames = new Map(data?.products?.map(({ product_id, name }) => [product_id, name]))
  const tracked = [...productNames.keys()].filter((id) => data?.availability?.has(id))
  const stockoutRate = tracked.length
    ? tracked.filter((id) => data?.availability?.get(id) === 0).length / tracked.length
    : null
  const orderPeak = sales?.status === 'ready' ? sales.order_peak : undefined
  const indicators = [
    ['Commandes enregistrées', data?.orders ?? null],
    ['Produits actifs', data?.products?.length ?? null],
    ['Unités en stock', occupied],
    ['Entrepôts en alerte', warehouses ? capacityAlerts.length : null],
  ] as const
  const stockByUrgency = stockAlerts?.toSorted((left, right) => left.remaining_quantity - right.remaining_quantity)
  const warehousesByOccupancy = warehouses?.toSorted((left, right) => (right.fill_rate_pct ?? -1) - (left.fill_rate_pct ?? -1))

  return (
    <div className="overview">
      <header className="page-header overview-heading">
        <h1>Vue d’ensemble</h1>
        <div className="overview-refresh">
          <p data-sync={refreshing ? 'pending' : partial ? 'partial' : 'ready'}>
            {refreshing ? 'Actualisation…' : partial ? 'Données partielles' : 'Actualisation automatique'}
            {liveRefresh && <> · <time title="Dernier relevé des ventes et alertes" dateTime={liveRefresh.checkedAt.toISOString()}>
              {syncTimeFormat.format(liveRefresh.checkedAt)}
            </time></>}
          </p>
          <button type="button" className="overview-refresh-button" disabled={refreshing} onClick={() => setRefresh(refresh + 1)}>
            Actualiser
          </button>
        </div>
      </header>

      {data ? <dl className="overview-kpis" aria-label="Indicateurs Market">
        {indicators.map(([label, count]) => <div key={label}>
          <dt>{label}</dt><dd>{count === null ? <span>Indisponible</span> : countFormat.format(count)}</dd>
        </div>)}
        <div>
          <dt>Rupture parmi les produits suivis</dt>
          <dd>{stockoutRate === null ? <span>Indisponible</span> : percentageFormat.format(stockoutRate)}</dd>
        </div>
      </dl> : <p role="status">Chargement des indicateurs…</p>}

      <div className="overview-feature">
        <section className="overview-panel overview-sales" aria-labelledby="overview-sales-heading">
          <div className="overview-revenue">
            <div className="overview-panel-heading">
              <h2 id="overview-sales-heading">Ventes du jour</h2>
              {sales?.status === 'ready' && sales.business_date &&
                <time dateTime={sales.business_date}>{dateFormat.format(new Date(sales.business_date))}</time>}
            </div>
            {sales?.status === 'ready' ? <dl className="overview-sales-kpis">
              <div><dt>Chiffre d’affaires</dt><dd>{euroFormat.format(sales.revenue_cents / 100)}</dd></div>
              <div><dt>Commandes payées</dt><dd>{countFormat.format(sales.paid_order_count)}</dd></div>
              <div><dt>Panier moyen</dt><dd>{sales.average_order_cents === null ? '—' : euroFormat.format(sales.average_order_cents / 100)}</dd></div>
            </dl> : <p role="status">{sales === undefined ? 'Chargement des ventes…' : sales?.status === 'disabled'
              ? 'En attente du flux Commandes.' : 'Ventes indisponibles pour le moment.'}</p>}
          </div>
          {sales?.status === 'ready' && sales.orders_by_hour && <HourlySales key={sales.business_date} sales={sales.orders_by_hour} />}
        </section>

        <section className="overview-panel overview-capacity" aria-labelledby="overview-alerts-heading">
          <div className="overview-panel-heading">
            <h2 id="overview-alerts-heading">Occupation des entrepôts</h2>
            {!!capacityAlerts.length && <span className="overview-count overview-count-warning">{countFormat.format(capacityAlerts.length)} en alerte</span>}
          </div>
          {warehouses === undefined ? <p role="status">Chargement des entrepôts…</p> : warehouses === null ? (
            <p role="status">Service Stock indisponible.</p>
          ) : warehousesByOccupancy?.length ? <ul className="overview-warehouses">
            {warehousesByOccupancy.map((warehouse) => <li key={warehouse.id}>
              <div className="overview-entity">
                <strong>{warehouse.name}</strong>
                {warehouse.fill_rate_pct !== null && <span>{fillFormat.format(warehouse.fill_rate_pct)} %</span>}
              </div>
              {warehouse.fill_rate_pct !== null && <meter min={0} max={100}
                value={Math.min(100, Math.max(0, warehouse.fill_rate_pct))} aria-label={`Occupation de ${warehouse.name}`}
                data-warning={warehouse.status === 'SATURATION_PROCHE'} />}
              <small>{countFormat.format(warehouse.occupied_units)} unités{warehouse.status === 'SATURATION_PROCHE' && ' · Saturation proche'}
                {warehouse.fill_rate_pct === null && ' · Taux indisponible'}</small>
            </li>)}
          </ul> : <p className="overview-empty">Aucun entrepôt renseigné.</p>}
        </section>
      </div>

      <div className="overview-alerts">
        {showOrderAlerts && <section className="overview-panel" aria-labelledby="checkout-alerts-heading" aria-live="polite">
          <div className="overview-panel-heading">
            <h2 id="checkout-alerts-heading">Alertes de commande</h2>
            {!!orderAlerts?.length && <span className="overview-count">{countFormat.format(orderAlerts.length)} sur 1 h</span>}
          </div>
          {orderPeak?.active && <div className="overview-peak" role="status">
            <strong>Pic de commandes payées</strong>
            <span>{countFormat.format(orderPeak.paid_order_count)} dans la fenêtre courante (seuil {countFormat.format(orderPeak.threshold)})</span>
          </div>}
          {orderAlerts === undefined ? <p>Chargement des alertes…</p> : orderAlerts === null ? (
            <p>Alertes de commande indisponibles.</p>
          ) : orderAlerts.length === 0 && !orderPeak?.active ? <p className="overview-empty">Aucune alerte récente.</p> : (
            orderAlerts.length > 0 && <ul className="overview-events">{orderAlerts.map((alert) => (
              <li key={alert.type === 'cart_abandoned' ? alert.cart_ref : alert.order_id} data-tone={alert.type === 'payment_failed' ? 'critical' : 'warning'}>
                <p><strong>{alert.type === 'cart_abandoned' ? 'Panier abandonné' :
                  `${alert.type === 'payment_failed' ? 'Paiement refusé' : 'Réservation expirée'} · commande #${alert.order_id}`}</strong></p>
                <time dateTime={alert.occurred_at}>{timeFormat.format(new Date(alert.occurred_at))}</time>
              </li>
            ))}</ul>
          )}
        </section>}

        <section className="overview-panel" aria-labelledby="stock-alerts-heading" aria-live="polite">
          <div className="overview-panel-heading">
            <h2 id="stock-alerts-heading">Alertes de stock critique</h2>
            {!!stockAlerts?.length && <span className="overview-count overview-count-warning">{countFormat.format(stockAlerts.length)}</span>}
          </div>
          {stockAlerts === undefined ? <p>Chargement des alertes…</p> : stockAlerts === null ? (
            <p>Alertes de stock indisponibles.</p>
          ) : stockByUrgency?.length ? <ul className="overview-events">
            {stockByUrgency.map((alert) => <li key={alert.event_id} data-tone={alert.remaining_quantity === 0 ? 'critical' : 'warning'}>
              <p><strong>{productNames.get(alert.product_id) ?? `Produit ${alert.product_id}`}</strong>
                <small>{warehouses?.find((warehouse) => warehouse.id === alert.warehouse_id)?.name ?? `Entrepôt ${alert.warehouse_id}`}
                  {alert.occurred_at && <> · <time dateTime={alert.occurred_at}>{dateTimeFormat.format(new Date(alert.occurred_at))}</time></>}</small></p>
              <span className="overview-stock-level">
                {countFormat.format(alert.remaining_quantity)} {alert.remaining_quantity === 1 ? 'unité restante' : 'unités restantes'}
              </span>
            </li>)}
          </ul> : <p className="overview-empty">Aucune alerte de stock critique.</p>}
        </section>
      </div>
    </div>
  )
}

export default Overview
