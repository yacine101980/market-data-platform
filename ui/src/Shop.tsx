import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { marketApi } from './marketApi'
import type { MarketSession } from './marketApi'
import './Shop.css'

type Product = {
  product_id: number
  name: string
  category: string
  description: string | null
  price_cents: number
}

type Order = {
  id: number
  status: string
  stage: string | null
  total_cents: number
  created_at: string
}

type View = 'catalog' | 'cart' | 'orders' | 'login'

type Props = {
  session: MarketSession | null | undefined
  login: (event: FormEvent<HTMLFormElement>) => Promise<void>
  logout: () => Promise<void>
  pending: boolean
  error: string
}

const money = (cents: number) =>
  (cents / 100).toLocaleString('fr-FR', {
    style: 'currency', currency: 'EUR'
  })

function currentView(): View {
  switch (window.location.pathname) {
    case '/cart': return 'cart'
    case '/login': return 'login'
    case '/my-orders': return 'orders'
    default: return 'catalog'
  }
}

const statuses: Record<string, string> = {
  PENDING: 'En attente',
  PAID: 'Payée',
  PAYMENT_FAILED: 'Paiement refusé',
  CANCELLED: 'Annulée',
  PREPARING: 'En préparation',
  SHIPPED: 'Expédiée',
  DELIVERED: 'Livrée'
}

export default function Shop({
  session, login, logout, pending, error
}: Props) {
  const [view, setView] = useState<View>(currentView)
  const [products, setProducts] = useState<Product[]>([])
  const [cart, setCart] = useState<Record<number, number>>({})
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [warehouse, setWarehouse] = useState(1)
  const [orders, setOrders] = useState<Order[]>([])
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [sending, setSending] = useState(false)
  const [message, setMessage] = useState('')
  const [catalogError, setCatalogError] = useState('')
  const [orderError, setOrderError] = useState('')

  const submission = useRef<{fingerprint: string; key: string} | null>(null)

  const customer = session?.roles.includes('customer') === true
  const accountId = session?.id

  function go(next: View) {
    const paths = {
      catalog: '/', cart: '/cart',
      orders: '/my-orders', login: '/login'
    }
    window.history.pushState({}, '', paths[next])
    setView(next)
    setMessage('')
    setOrderError('')
  }

  useEffect(() => {
    const back = () => setView(currentView())
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [])

  useEffect(() => {
    const controller = new AbortController()

    marketApi<{
      data?: { products: Product[] }
      errors?: unknown[]
    }>('/public/catalog', { signal: controller.signal })
      .then(result => {
        if (result.errors?.length || !result.data) {
          throw new Error('Catalogue indisponible.')
        }
        setProducts(result.data.products)
      })
      .catch(issue => {
        if (!controller.signal.aborted) {
          setCatalogError(String(issue.message))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [])

  useEffect(() => {
    setOrders([])
    if (!customer || view !== 'orders') return

    const controller = new AbortController()
    marketApi<{data: Order[]}>('/orders-api/v1/orders', {
      signal: controller.signal
    })
      .then(result => setOrders(result.data))
      .catch(issue => {
        if (!controller.signal.aborted) {
          setOrderError(issue.message)
        }
      })

    return () => controller.abort()
  }, [customer, accountId, view, refresh])

  const categories = [...new Set(products.map(p => p.category))].sort()

  const visible = products.filter(p =>
    (!category || p.category === category) &&
    (p.name + ' ' + p.category)
      .toLowerCase().includes(search.toLowerCase())
  )

  const selected = products.filter(p => cart[p.product_id] > 0)

  const total = selected.reduce(
    (sum, p) => sum + p.price_cents * cart[p.product_id], 0
  )

  const count = Object.values(cart).reduce((a, b) => a + b, 0)

  function add(id: number) {
    if (!cart[id] && Object.values(cart).filter(n => n > 0).length >= 10) {
      setMessage('Le panier accepte 10 produits différents au maximum.')
      return
    }
    setCart(old => ({
      ...old, [id]: Math.min(99, (old[id] || 0) + 1)
    }))
    setMessage('Produit ajouté au panier.')
  }

  async function submitOrder() {
    if (!customer || !selected.length || sending) return

    setSending(true)
    setOrderError('')

    const items = selected.map(p => ({
      product_id: p.product_id,
      quantity: cart[p.product_id]
    }))

    const fingerprint = JSON.stringify({accountId, warehouse, items})

    if (submission.current?.fingerprint !== fingerprint) {
      submission.current = {
        fingerprint, key: crypto.randomUUID()
      }
    }

    try {
      const result = await marketApi<Order>('/orders-api/v1/orders', {
        body: {
          idempotency_key: submission.current.key,
          warehouse_id: warehouse,
          items
        }
      })

      setCart({})
      submission.current = null
      go('orders')
      setMessage('Commande #' + result.id + ' enregistrée.')
      setRefresh(n => n + 1)
    } catch (issue) {
      setOrderError(issue instanceof Error ? issue.message : 'Commande impossible.')
    } finally {
      setSending(false)
    }
  }

  const loginForm = (
    <form className="shop-form" onSubmit={login}>
      <h2>Connexion client</h2>
      <p>Identifiez-vous pour commander et consulter vos commandes.</p>
      <label>Adresse e-mail
        <input name="email" type="email" required autoComplete="username"/>
      </label>
      <label>Mot de passe
        <input name="password" type="password" required autoComplete="current-password"/>
      </label>
      {error && <p role="alert" className="shop-error">{error}</p>}
      <button disabled={pending}>{pending ? 'Connexion...' : 'Se connecter'}</button>
    </form>
  )

  return (
    <div className="shop">
      <header className="shop-header">
        <a className="shop-brand" href="/">Market.</a>
        <nav>
          <button onClick={() => go('catalog')}>Catalogue</button>
          <button onClick={() => go('cart')}>Panier ({count})</button>
          {customer && <button onClick={() => go('orders')}>Mes commandes</button>}
          {!session && <button onClick={() => go('login')}>Connexion</button>}
          {session && <button onClick={() => void logout()}>Déconnexion</button>}
          <a href="/admin">Espace personnel</a>
        </nav>
      </header>

      <main className="shop-content">
        {message && <p className="shop-message" role="status">{message}</p>}
        {orderError && <p className="shop-error" role="alert">{orderError}</p>}

        {view === 'catalog' && <>
          <section className="shop-hero">
            <p>MARKET COLLECTION</p>
            <h1>Découvrez notre boutique</h1>
            <span>Maison, technologie, sport et bien plus.</span>
          </section>

          <div className="shop-filters">
            <input placeholder="Rechercher un produit"
              value={search} onChange={e => setSearch(e.target.value)}/>
            <select value={category} onChange={e => setCategory(e.target.value)}>
              <option value="">Toutes les catégories</option>
              {categories.map(c => <option key={c}>{c}</option>)}
            </select>
          </div>

          <p>{visible.length} produit(s)</p>
          {loading && <p>Chargement du catalogue...</p>}
          {catalogError && <p className="shop-error">{catalogError}</p>}

          <section className="shop-grid">
            {visible.map(p => (
              <article className="shop-product" key={p.product_id}>
                <img
                  className="shop-product-image"
                  src={`/product-${p.product_id}.png`}
                  onError={e => {
                    const image = e.currentTarget
                    if (image.getAttribute('src') !== '/product-placeholder.svg') {
                      image.src = '/product-placeholder.svg'
                    }
                  }}
                  alt={p.name}
                  loading="lazy"
                />
                {p.product_id <= 103 &&
                  <small>Visuel indicatif</small>}
                <span className="shop-category">{p.category}</span>
                <h2>{p.name}</h2>
                <p>{p.description || 'Disponible au catalogue Market.'}</p>
                <strong>{money(p.price_cents)}</strong>
                <button onClick={() => add(p.product_id)}>Ajouter au panier</button>
              </article>
            ))}
          </section>
        </>}

        {view === 'cart' && <section className="shop-panel">
          <h1>Mon panier</h1>
          {!selected.length && <p>Votre panier est vide.</p>}

          {selected.map(p => <div className="shop-cart-row" key={p.product_id}>
            
            <img
              className="shop-cart-image"
              src={`/product-${p.product_id}.png`}
                  onError={e => {
                    const image = e.currentTarget
                    if (image.getAttribute('src') !== '/product-placeholder.svg') {
                      image.src = '/product-placeholder.svg'
                    }
                  }}
              alt={p.name}
            />
            <strong>{p.name}</strong>
            <input type="number" min="1" max="99"
              aria-label={'Quantité ' + p.name}
              value={cart[p.product_id]}
              onChange={e => setCart(old => ({
                ...old,
                [p.product_id]: Math.max(1, Math.min(99, Number(e.target.value) || 1))
              }))}/>
            <span>{money(p.price_cents * cart[p.product_id])}</span>
            <button onClick={() => setCart(old => ({...old, [p.product_id]: 0}))}>
              Retirer
            </button>
          </div>)}

          <h2>Total : {money(total)}</h2>

          {selected.length > 0 && <>
            <label>Entrepôt de préparation
              <select value={warehouse}
                onChange={e => setWarehouse(Number(e.target.value))}>
                <option value={1}>Paris</option>
                <option value={2}>Lyon</option>
              </select>
            </label>

            {customer
              ? <button disabled={sending} onClick={() => void submitOrder()}>
                  {sending ? 'Enregistrement...' : 'Valider ma commande'}
                </button>
              : session
                ? <p>Déconnectez-vous du compte interne pour commander comme client.</p>
                : loginForm}
          </>}
        </section>}

        {view === 'login' && <section className="shop-panel">
          {customer
            ? <><h2>Vous êtes connecté</h2>
                <button onClick={() => go('cart')}>Revenir au panier</button></>
            : session
              ? <p>Compte interne connecté. <a href="/admin">Ouvrir le back-office</a></p>
              : loginForm}
        </section>}

        {view === 'orders' && <section className="shop-panel">
          <h1>Mes commandes</h1>
          {!customer ? (
            session ? <p>Cette page est réservée aux clients.</p> : loginForm
          ) : <>
            <button onClick={() => setRefresh(n => n + 1)}>Actualiser</button>
            {orders.length === 0 && <p>Aucune commande à afficher.</p>}
            {orders.map(order => <article className="shop-order" key={order.id}>
              <h2>Commande #{order.id}</h2>
              <p>{new Date(order.created_at).toLocaleString('fr-FR')}</p>
              <p>Statut : {statuses[order.status] || order.status}</p>
              <strong>{money(order.total_cents)}</strong>
            </article>)}
          </>}
        </section>}

        
        <details className="shop-credits">
          <summary>Credits des illustrations</summary>
          <p>101 : <a href="https://commons.wikimedia.org/wiki/File:Uproar_Wireless_by_Skull_Candy.jpg">Kskhh</a> - <a href="https://creativecommons.org/licenses/by-sa/4.0/">CC BY-SA 4.0</a>.</p>
          <p>102 : <a href="https://commons.wikimedia.org/wiki/File:Sports_shoes.jpg">Nicole Aspinall</a> - CC0.</p>
          <p>103 : <a href="https://commons.wikimedia.org/wiki/File:Bead_bag.jpg">Jeremyida002</a> - CC0.</p>
          <p>Images redimensionnees et placees sur fond blanc.</p>
          <p>Autres visuels : IKEA et Decathlon. Demonstration pedagogique.</p>
        </details>

        <footer>Market — Plateforme Data Engineering</footer>
      </main>
    </div>
  )
}
