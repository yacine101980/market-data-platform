import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { marketApi, MarketApiError } from '../marketApi'

type Client = { id: number; name: string }
type Warehouse = { id: number; name: string }
type Product = { product_id: number; name: string; price_cents: number }
type Item = { product_id: number; quantity: number; unit_price_cents?: number }
type Order = { id: number; customer_id: number; status: string; stage: string | null; total_cents: number; items: Item[]; last_error: string | null; created_at: string; reservation_expires_at: string | null; closed_reason: string | null }
type Payment = { status: string; operator_id: number; amount_cents: number; limit_cents?: number }
// Plafond appliqué par le service Paiement (PAYMENT_LIMIT_CENTS, 200 € par défaut) : sert à prévenir le caissier.
const paymentLimitCents = 20000

const euros = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' })
const dates = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' })
const statuses: Record<string, string> = {
  PENDING: 'En cours', PAID: 'Payée', PAYMENT_FAILED: 'Paiement refusé', CANCELLED: 'Annulée',
  RESERVING: 'Réservation du stock', AWAITING_PAYMENT: 'En attente de règlement', SETTLING: 'Enregistrement du paiement',
  COMPENSATING: 'Restitution du stock', PREPARING: 'En préparation', SHIPPED: 'Expédiée', DELIVERED: 'Livrée',
}

function heartbeat(id: string, signal?: AbortSignal) {
  return marketApi<{ refresh_after_seconds: number }>(`/orders-api/v1/order-drafts/${id}/heartbeat`, { body: {}, signal })
}

export default function Orders({ canWrite }: { canWrite: boolean }) {
  const [orders, setOrders] = useState<Order[]>([])
  const [clients, setClients] = useState<Client[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [products, setProducts] = useState<Product[]>([])
  const [items, setItems] = useState<Item[]>([{ product_id: 0, quantity: 1 }])
  const [customer, setCustomer] = useState(0)
  const [warehouse, setWarehouse] = useState(0)
  const [selected, setSelected] = useState<number | null>(null)
  const [payment, setPayment] = useState<Payment | null>(null)
  const [attempt, setAttempt] = useState<{ key: string; draftId: string } | null>(null)
  const draft = useRef<string | null>(null)
  const hasItems = items.some(({ product_id, quantity }) => product_id > 0 && quantity > 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [pollError, setPollError] = useState('')

  function applyOrder(order: Order) {
    setOrders((current) => [order, ...current.filter(({ id }) => id !== order.id)].sort((a, b) => b.id - a.id).slice(0, 50))
  }

  useEffect(() => {
    if (!canWrite) return
    const controller = new AbortController()
    const signal = controller.signal
    void Promise.all([
      marketApi<{ data: Client[] }>('/orders-api/customers', { signal }),
      marketApi<{ data: Warehouse[] }>('/api/warehouses', { signal }),
      marketApi<{ data: { products: Product[] } }>('/catalog-api/graphql', {
        signal, body: { query: '{ products { product_id name price_cents } }' },
      }),
    ]).then(([customers, facilities, catalogue]) => {
      setClients(customers.data)
      setWarehouses(facilities.data)
      setProducts(catalogue.data.products)
    }).catch(() => { if (!signal.aborted) setError('Les références de commande sont indisponibles.') })
    return () => controller.abort()
  }, [canWrite])

  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function refresh() {
      try {
        const current = await marketApi<{ data: Order[] }>('/orders-api/v1/orders', { signal: controller.signal })
        if (!controller.signal.aborted) {
          setOrders(current.data)
          setPollError('')
        }
      } catch {
        if (!controller.signal.aborted) setPollError('Actualisation des commandes indisponible.')
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2000)
      }
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [])

  const order = orders.find(({ id }) => id === selected)
  const currentStatus = order?.status
  useEffect(() => {
    if (!canWrite || selected === null || (currentStatus !== 'PAID' && currentStatus !== 'PAYMENT_FAILED')) return
    const controller = new AbortController()
    void marketApi<Payment>(`/payments-api/v1/payments/${selected}`, { signal: controller.signal })
      .then(setPayment).catch(() => { if (!controller.signal.aborted) setPayment(null) })
    return () => controller.abort()
  }, [canWrite, selected, currentStatus])

  useEffect(() => {
    if (!hasItems || !canWrite) {
      draft.current = null
      return
    }
    const controller = new AbortController()
    let timer: number | undefined
    async function refresh() {
      const id = draft.current ??= crypto.randomUUID()
      let delay = 3000
      try {
        const result = await heartbeat(id, controller.signal)
        delay = result.refresh_after_seconds * 1000
      } catch (issue) {
        if (issue instanceof MarketApiError && issue.status === 409) delay = 15000
      }
      if (!controller.signal.aborted) timer = window.setTimeout(refresh, delay)
    }
    void refresh()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [hasItems, canWrite])

  function changeItem(index: number, update: Partial<Item>) {
    setItems((current) => current.map((item, position) => position === index ? { ...item, ...update } : item))
    setAttempt(null)
  }

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    try {
      let submission = attempt
      if (!submission) {
        let id = draft.current ??= crypto.randomUUID()
        try {
          await heartbeat(id)
        } catch (issue) {
          if (!(issue instanceof MarketApiError && issue.status === 409)) throw issue
          id = draft.current = crypto.randomUUID()
          await heartbeat(id)
        }
        submission = { key: crypto.randomUUID(), draftId: id }
        setAttempt(submission)
      }
      const created = await marketApi<Order>('/orders-api/v1/orders', {
        body: { idempotency_key: submission.key, draft_id: submission.draftId, customer_id: customer, warehouse_id: warehouse, items },
      })
      applyOrder(created)
      setSelected(created.id)
      setPayment(null)
      setAttempt(null)
      setItems([{ product_id: 0, quantity: 1 }])
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Création indisponible.')
      if (issue instanceof MarketApiError && issue.status < 500) setAttempt(null)
    } finally {
      setBusy(false)
    }
  }

  async function decide(id: number, decision: 'APPROVED' | 'REJECTED') {
    setBusy(true)
    setError('')
    try {
      applyOrder(await marketApi<Order>(`/orders-api/v1/orders/${id}/payment`, { body: { decision } }))
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Paiement indisponible.')
    } finally {
      setBusy(false)
    }
  }

  return <>
    <header className="page-header"><div><h1>Commandes</h1><p>Réservations et règlements enregistrés</p></div></header>
    {error && <p className="error" role="alert">{error}</p>}
    {pollError && <p className="error" role="status">{pollError}</p>}
    {canWrite && <section className="panel">
      <h2>Nouvelle commande</h2>
      <form className="market-form" onSubmit={create}>
        <div className="market-fields">
          <label><span id="order-customer-label">Client</span><select disabled={busy} aria-labelledby="order-customer-label" value={customer || ''} onChange={(event) => { setCustomer(Number(event.target.value)); setAttempt(null) }} required>
            <option value="">Sélectionner un client</option>
            {clients.map((client) => <option key={client.id} value={client.id}>{client.name}</option>)}
          </select></label>
          <label><span id="order-warehouse-label">Entrepôt</span><select disabled={busy} aria-labelledby="order-warehouse-label" value={warehouse || ''} onChange={(event) => { setWarehouse(Number(event.target.value)); setAttempt(null) }} required>
            <option value="">Sélectionner un entrepôt</option>
            {warehouses.map((facility) => <option key={facility.id} value={facility.id}>{facility.name}</option>)}
          </select></label>
        </div>
        {items.map((item, index) => <div className="market-fields" key={index}>
          <label><span id={`order-item-label-${index}`}>Article {index + 1}</span><select disabled={busy} aria-labelledby={`order-item-label-${index}`} value={item.product_id || ''} onChange={(event) => changeItem(index, { product_id: Number(event.target.value) })} required>
            <option value="">Sélectionner un article</option>
            {products.map((product) => <option key={product.product_id} value={product.product_id}>{product.name} · {euros.format(product.price_cents / 100)}</option>)}
          </select></label>
          <label><span id={`order-quantity-label-${index}`}>Quantité</span><input disabled={busy} aria-labelledby={`order-quantity-label-${index}`} type="number" min="1" max="1000" required value={item.quantity || ''} onChange={(event) => changeItem(index, { quantity: Number(event.target.value) })} /></label>
          {items.length > 1 && <button type="button" disabled={busy} className="catalog-secondary" onClick={() => { setItems((current) => current.filter((_, position) => position !== index)); setAttempt(null) }}>Retirer</button>}
        </div>)}
        <div className="catalog-actions">
          {items.length < 10 && <button type="button" disabled={busy} className="catalog-secondary" onClick={() => { setItems((current) => [...current, { product_id: 0, quantity: 1 }]); setAttempt(null) }}>Ajouter un article</button>}
          <button type="submit" disabled={busy}>Réserver et créer la commande</button>
        </div>
      </form>
    </section>}
    {order && <section className="panel" aria-live="polite">
      <h2>Commande #{order.id}</h2>
      <p>{statuses[order.stage === 'DONE' ? order.status : order.stage ?? order.status] ?? order.status} · {euros.format(order.total_cents / 100)}</p>
      {order.stage === 'DONE' && order.closed_reason === 'reservation_expired' && <p>Réservation expirée. Le stock a été restitué.</p>}
      <ul>{order.items.map((item) => <li key={item.product_id}>
        {item.quantity} × {products.find(({ product_id }) => product_id === item.product_id)?.name ?? `Article ${item.product_id}`}
      </li>)}</ul>
      {order.last_error && <p>Le service reprendra le traitement automatiquement.</p>}
      {payment && <p>Règlement enregistré · opérateur nº {payment.operator_id}</p>}
      {payment?.status === 'REJECTED' && payment.limit_cents !== undefined && payment.amount_cents > payment.limit_cents &&
        <p>Paiement refusé automatiquement : le montant dépasse le plafond de {euros.format(payment.limit_cents / 100)}. Le stock a été restitué.</p>}
      {canWrite && order.stage === 'AWAITING_PAYMENT' && <div className="catalog-actions">
        {order.reservation_expires_at && <p>Réservation jusqu’au {dates.format(new Date(order.reservation_expires_at))}.</p>}
        {order.total_cents > paymentLimitCents && <p>Montant supérieur à {euros.format(paymentLimitCents / 100)} : Paiement refusera l’encaissement et le stock sera restitué.</p>}
        <button type="button" disabled={busy} onClick={() => void decide(order.id, 'APPROVED')}>Confirmer l’encaissement</button>
        <button type="button" disabled={busy} className="catalog-danger" onClick={() => void decide(order.id, 'REJECTED')}>Refuser le paiement</button>
      </div>}
    </section>}
    <section className="panel">
      <h2>Dernières commandes</h2>
      {!orders.length ? <p>Aucune commande.</p> : <div className="table-wrapper"><table>
        <thead><tr><th>Commande</th><th>Client</th><th>Date</th><th>Statut</th><th>Total</th></tr></thead>
        <tbody>{orders.map((entry) => <tr key={entry.id}>
          <td><button type="button" className="catalog-secondary" onClick={() => { setSelected(entry.id); setPayment(null) }}>#{entry.id}</button></td>
          <td>{clients.find(({ id }) => id === entry.customer_id)?.name ?? entry.customer_id}</td>
          <td>{dates.format(new Date(entry.created_at))}</td>
          <td>{statuses[entry.stage === 'DONE' ? entry.status : entry.stage ?? entry.status] ?? entry.status}</td>
          <td>{euros.format(entry.total_cents / 100)}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
  </>
}
