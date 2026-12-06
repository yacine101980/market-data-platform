
import { useEffect, useRef, useState } from 'react'
import './App.css'
import Catalog from './pages/Catalog'
import Overview from './pages/Overview'
import Orders from './pages/Orders'
import Observability from './pages/Observability'
import StockAdjustment from './pages/StockAdjustment'
import type { MarketSession } from './marketApi'

type Warehouse = {
  id: number
  name: string
  capacity_units: number
  occupied_units: number
  available_capacity_units: number
  fill_rate_pct: number
  status: string
}

type WarehouseResponse = {
  service: string
  count: number
  data: Warehouse[]
}

type Stock = {
  product_id: number
  warehouse_id: number
  quantity: number
}

type StockResponse = {
  service: string
  count: number
  data: Stock[]
}

type StockAlert = { event_id: string; product_id: number; warehouse_id: number; remaining_quantity: number }

type CatalogProduct = {
  product_id: number
  name: string
}

type CatalogResponse = {
  data?: {
    products: CatalogProduct[]
  }
  errors?: Array<{ message: string }>
}



const roleNames: Record<string, string> = {
  admin: 'Administrateur', cashier: 'Caissier', analyst: 'Analyste', logistics: 'Logisticien', catalog_manager: 'Gestionnaire Catalogue',
}

function App({ session, onLogout }: { session?: MarketSession; onLogout?: () => void } = {}) {
  const [productNames, setProductNames] = useState<Record<number, string>>({})
  const [activePage, setActivePage] = useState<'overview' | 'catalog' | 'logistics' | 'orders' | 'observability'>(session ? 'overview' : 'logistics')
  const hasRole = (...roles: string[]) => !!session?.roles.some((role) => roles.includes(role))
  const [catalogReady, setCatalogReady] = useState(false)
  const [stocks, setStocks] = useState<Stock[]>([])
  const [warehouses, setWarehouses] = useState<Warehouse[]>([])
  const [stockAlerts, setStockAlerts] = useState<StockAlert[] | null>()
  const [loading, setLoading] = useState(true)
  const warehouseRequest = useRef(0)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (activePage !== 'logistics') return
    const controller = new AbortController()
    let timer: number | undefined
    async function readAlerts() {
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
        const response = await fetch('/analytics-api/v1/dashboard/summary', { signal })
        if (!response.ok) throw new Error('Synthèse Stock indisponible')
        const data = await response.json() as { alerts?: StockAlert[] }
        if (!controller.signal.aborted) setStockAlerts(Array.isArray(data.alerts) ? data.alerts : null)
      } catch {
        if (!controller.signal.aborted) setStockAlerts(null)
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(readAlerts, 5000)
      }
    }
    void readAlerts()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [activePage])

  async function loadWarehouses() {
    const request = ++warehouseRequest.current
    try {
      setLoading(true)
      setError(null)

      const [warehouseResponse, stockResponse] = await Promise.all([
        fetch('/api/warehouses'),
        fetch('/api/stock'),
      ])

      if (!warehouseResponse.ok || !stockResponse.ok) {
        throw new Error('Impossible de récupérer les données logistiques')
      }

      const warehouseResult: WarehouseResponse = await warehouseResponse.json()
      const stockResult: StockResponse = await stockResponse.json()

      if (
        !Array.isArray(warehouseResult.data) ||
        !Array.isArray(stockResult.data)
      ) {
        throw new Error('Format de réponse API invalide')
      }

      if (request === warehouseRequest.current) {
        setWarehouses(warehouseResult.data)
        setStocks(stockResult.data)
      }
    } catch (err) {
      if (request === warehouseRequest.current) setError(err instanceof Error ? err.message : 'Erreur inconnue')
    } finally {
      if (request === warehouseRequest.current) setLoading(false)
    }
  }

  // Récupérer les noms des produits actifs depuis GraphQL / MongoDB.
  // En cas d'indisponibilité du Catalogue, les stocks restent visibles.
  async function loadProductNames() {
    setCatalogReady(false)
    try {
      const response = await fetch('/catalog-api/graphql', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          query: `
            query {
              products {
                product_id
                name
              }
            }
          `,
        }),
      })

      if (!response.ok) {
        throw new Error(`Erreur HTTP ${response.status} (Catalogue)`)
      }

      const result: CatalogResponse = await response.json()

      if (result.errors?.length || !Array.isArray(result.data?.products)) {
        throw new Error(
          result.errors?.map((item) => item.message).join(' ; ') ??
            'Réponse GraphQL invalide',
        )
      }

      const names: Record<number, string> = {}
      for (const product of result.data.products) {
        names[product.product_id] = product.name
      }

      setProductNames(names)
      setCatalogReady(true)
    } catch (err) {
      console.warn('Catalogue indisponible :', err)
    }
  }

  // Recharger les libellés à chaque retour sur la page Logistique.
  useEffect(() => {
    if (activePage === 'logistics') {
      void loadProductNames()
    }
  }, [activePage])

  // Actualisation automatique des données logistiques
  useEffect(() => {
    if (activePage !== 'logistics') return

    void loadWarehouses()

    const interval = setInterval(() => {
      void loadWarehouses()
    }, 10000)

    return () => clearInterval(interval)
  }, [activePage])

  const totalCapacity = warehouses.reduce(
    (sum, warehouse) => sum + warehouse.capacity_units,
    0,
  )

  const totalOccupied = warehouses.reduce(
    (sum, warehouse) => sum + warehouse.occupied_units,
    0,
  )

  const saturated = warehouses.filter(
    (warehouse) => warehouse.fill_rate_pct > 90,
  ).length

  return (
    <div className="app">
      {/* BARRE LATÉRALE */}
      <aside className="sidebar">
        <h2>Market</h2>
        <p className="sidebar-subtitle">Plateforme Data</p>

        <nav>
          <button
            type="button"
            className={`nav-item ${activePage === 'overview' ? 'active' : ''}`}
            aria-current={activePage === 'overview' ? 'page' : undefined}
            onClick={() => setActivePage('overview')}
          >
            Vue d'ensemble
          </button>

          {hasRole('admin', 'cashier', 'analyst', 'logistics') && <button
            type="button" className={`nav-item ${activePage === 'orders' ? 'active' : ''}`}
            aria-current={activePage === 'orders' ? 'page' : undefined} onClick={() => setActivePage('orders')}
          >Commandes</button>}

          <button
            type="button"
            className={`nav-item ${activePage === 'catalog' ? 'active' : ''}`}
            onClick={() => setActivePage('catalog')}
          >
            Catalogue
          </button>

          <button
            type="button"
            className={`nav-item ${activePage === 'logistics' ? 'active' : ''}`}
            onClick={() => setActivePage('logistics')}
          >
            Logistique
          </button>

          {hasRole('admin', 'analyst', 'logistics') && <button
            type="button" className={`nav-item ${activePage === 'observability' ? 'active' : ''}`}
            aria-current={activePage === 'observability' ? 'page' : undefined} onClick={() => setActivePage('observability')}
          >Observabilité</button>}
        </nav>

        <p className="sidebar-footer">
          Market · Projet Data Engineering
        </p>
        {session && <p className="sidebar-role">{session.roles.map((role) => roleNames[role] ?? role).join(' · ')}
          {hasRole('analyst') && session.roles.length === 1 && ' · Lecture seule'}</p>}
        {onLogout && <button type="button" className="catalog-secondary" onClick={onLogout}>Se déconnecter</button>}
      </aside>

      {/* CONTENU PRINCIPAL */}
      <main className="content">
        {activePage === 'overview' ? (
          <Overview showOrderAlerts={!!session} />
        ) : activePage === 'catalog' ? (
          // PAGE CATALOGUE - MongoDB / GraphQL
          <Catalog canWrite={!session || hasRole('admin', 'catalog_manager')} />
        ) : activePage === 'orders' ? (
          <Orders canWrite={hasRole('admin', 'cashier')} />
        ) : activePage === 'observability' ? (
          <Observability />
        ) : (
          // PAGE LOGISTIQUE - PostgreSQL / API Stock
          <>
            <header className="page-header">
              <div>
                <h1>Logistique</h1>
                <p>Suivi des entrepôts et des capacités de stockage</p>
              </div>

              <button
                onClick={() => {
                  void loadWarehouses()
                  void loadProductNames()
                }}
                disabled={loading}
              >
                Actualiser
              </button>
            </header>

            {(!session || hasRole('admin', 'logistics', 'catalog_manager')) && <StockAdjustment
              productNames={productNames} warehouses={warehouses} stocks={stocks} ready={catalogReady && !error}
              onAdjusted={() => { void loadWarehouses() }} />}

            {loading && <p>Chargement des données...</p>}

            {error && (
              <div className="error" role="alert">
                Impossible de récupérer les données logistiques : {error}
              </div>
            )}

            {!loading && !error && (
              <>
                {/* INDICATEURS LOGISTIQUES */}
                <section className="kpis">
                  <div className="card">
                    <p>Nombre d'entrepôts</p>
                    <h2>{warehouses.length}</h2>
                  </div>

                  <div className="card">
                    <p>Capacité totale</p>
                    <h2>{totalCapacity.toLocaleString('fr-FR')}</h2>
                  </div>

                  <div className="card">
                    <p>Unités stockées</p>
                    <h2>{totalOccupied.toLocaleString('fr-FR')}</h2>
                  </div>

                  <div className="card">
                    <p>Entrepôts en alerte</p>
                    <h2>{saturated}</h2>
                  </div>
                </section>

                <section className="panel" aria-labelledby="logistics-stock-alerts" aria-live="polite">
                  <h2 id="logistics-stock-alerts">Alertes de stock critique</h2>
                  {stockAlerts === undefined ? <p>Chargement des alertes…</p> : stockAlerts === null ? (
                    <p>Alertes de stock indisponibles.</p>
                  ) : stockAlerts.length === 0 ? <p>Aucune alerte de stock critique.</p> : (
                    <ul>
                      {stockAlerts.map((alert) => (
                        <li key={alert.event_id}>
                          {productNames[alert.product_id] ?? `Produit ${alert.product_id}`} · {' '}
                          {warehouses.find(({ id }) => id === alert.warehouse_id)?.name ?? `Entrepôt ${alert.warehouse_id}`} · {' '}
                          <strong>{alert.remaining_quantity.toLocaleString('fr-FR')} en stock</strong>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* REMPLISSAGE DES ENTREPÔTS */}
                <section className="panel">
                  <h2>Remplissage des entrepôts</h2>

                  <div className="warehouse-grid">
                    {warehouses.map((warehouse) => (
                      <article
                        className="warehouse-card"
                        key={warehouse.id}
                      >
                        <div className="warehouse-heading">
                          <h3>{warehouse.name}</h3>

                          <span
                            className={
                              warehouse.status === 'NORMAL'
                                ? 'status normal'
                                : 'status alert'
                            }
                          >
                            {warehouse.status === 'NORMAL'
                              ? 'Normal'
                              : 'Saturation proche'}
                          </span>
                        </div>

                        <div className="percentage">
                          {warehouse.fill_rate_pct.toFixed(2)} %
                        </div>

                        <div className="progress">
                          <div
                            className={
                              warehouse.fill_rate_pct > 90
                                ? 'progress-fill alert-fill'
                                : 'progress-fill'
                            }
                            style={{
                              width: `${Math.min(
                                Math.max(warehouse.fill_rate_pct, 0),
                                100,
                              )}%`,
                            }}
                          />
                        </div>

                        <p className="muted">
                          {warehouse.occupied_units} unités sur{' '}
                          {warehouse.capacity_units}
                        </p>

                        <p>
                          Capacité restante :{' '}
                          <strong>
                            {warehouse.available_capacity_units}
                          </strong>
                        </p>
                      </article>
                    ))}
                  </div>
                </section>

                {/* TABLEAU DES ENTREPÔTS */}
                <section className="panel">
                  <h2>Détail des entrepôts</h2>

                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Entrepôt</th>
                          <th>Capacité</th>
                          <th>Occupé</th>
                          <th>Disponible</th>
                          <th>Remplissage</th>
                          <th>Statut</th>
                        </tr>
                      </thead>

                      <tbody>
                        {warehouses.map((warehouse) => (
                          <tr key={warehouse.id}>
                            <td>{warehouse.name}</td>
                            <td>{warehouse.capacity_units}</td>
                            <td>{warehouse.occupied_units}</td>
                            <td>{warehouse.available_capacity_units}</td>
                            <td>
                              {warehouse.fill_rate_pct.toFixed(2)} %
                            </td>
                            <td>{warehouse.status}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>

                {/* STOCKS DISPONIBLES */}
                <section className="panel">
                  <h2>Stocks disponibles par produit</h2>

                  <div className="table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Produit</th>
                          <th>Entrepôt</th>
                          <th>Quantité disponible</th>
                          <th>Statut</th>
                        </tr>
                      </thead>

                      <tbody>
                        {stocks.map((stock) => {
                          const warehouse = warehouses.find(
                            (item) => item.id === stock.warehouse_id,
                          )

                          return (
                            <tr
                              key={`${stock.product_id}-${stock.warehouse_id}`}
                            >
                              <td>
                                {productNames[stock.product_id] ??
                                  `Produit ${stock.product_id}`}
                              </td>

                              <td>
                                {warehouse?.name ??
                                  `Entrepôt ${stock.warehouse_id}`}
                              </td>

                              <td>{stock.quantity}</td>

                              <td>
                                <span
                                  className={
                                    stock.quantity <= 5
                                      ? 'status alert'
                                      : 'status normal'
                                  }
                                >
                                  {stock.quantity === 0
                                    ? 'Rupture'
                                    : stock.quantity <= 5
                                      ? 'Stock faible'
                                      : 'Disponible'}
                                </span>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>

                  {stocks.length === 0 && (
                    <p className="muted">
                      Aucun stock disponible.
                    </p>
                  )}
                </section>
              </>
            )}
          </>
        )}
      </main>
    </div>
  )
}

export default App
