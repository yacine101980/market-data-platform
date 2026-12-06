import { useState } from 'react'
import type { FormEvent } from 'react'
import { marketApi, MarketApiError } from '../marketApi'

type WarehouseOption = { id: number; name: string }
type StockPosition = { product_id: number; warehouse_id: number; quantity: number }
type Adjustment = { adjustment_key: string; product_id: number; warehouse_id: number; quantity_delta: number }
type AdjustmentResult = { adjustment: { remaining_quantity: number; already_processed: boolean } }
const maximumQuantity = 2147483647
const count = new Intl.NumberFormat('fr-FR')

export default function StockAdjustment({ productNames, warehouses, stocks, ready, onAdjusted }: {
  productNames: Record<number, string>
  warehouses: WarehouseOption[]
  stocks: StockPosition[]
  ready: boolean
  onAdjusted: () => void
}) {
  const [product, setProduct] = useState('')
  const [warehouse, setWarehouse] = useState('')
  const [movement, setMovement] = useState('add')
  const [quantity, setQuantity] = useState('')
  const [pending, setPending] = useState(false)
  const [retry, setRetry] = useState<Adjustment | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const current = stocks.find((row) => row.product_id === Number(product) && row.warehouse_id === Number(warehouse))?.quantity
  const available = ready && Object.keys(productNames).length > 0 && warehouses.length > 0

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending) return
    const units = Number(quantity)
    if (!retry && (!available || !productNames[Number(product)] || !warehouses.some(({ id }) => id === Number(warehouse)) ||
      !Number.isInteger(units) || units < 1 || units > maximumQuantity)) {
      setError('Sélectionnez un produit et un entrepôt, puis saisissez une quantité valide.')
      return
    }
    const request = retry ?? {
      adjustment_key: crypto.randomUUID(), product_id: Number(product), warehouse_id: Number(warehouse),
      quantity_delta: movement === 'add' ? units : -units,
    }
    setPending(true)
    setError('')
    setNotice('')
    try {
      const { adjustment } = await marketApi<AdjustmentResult>('/api/v1/stock/adjust', { body: request })
      const outcome = adjustment.already_processed ? 'Ajustement déjà enregistré.' : 'Ajustement enregistré.'
      setNotice(`${outcome} Quantité après ce mouvement · ${count.format(adjustment.remaining_quantity)}.`)
      setRetry(null)
      setQuantity('')
      onAdjusted()
    } catch (issue) {
      if (issue instanceof MarketApiError && issue.status < 500 && !retry) {
        setError(issue.message)
      } else {
        setRetry(request)
        setError(issue instanceof MarketApiError && issue.status < 500
          ? `${issue.message} Le résultat du premier essai reste à vérifier.`
          : 'Résultat non confirmé. Réessayez pour vérifier le même mouvement.')
      }
    } finally {
      setPending(false)
    }
  }

  return <details className="panel logistics-adjustment">
    <summary>Ajuster le stock</summary>
    {!available && <p className="muted">Le formulaire est disponible quand les produits et les entrepôts sont chargés.</p>}
    <form className="market-form" onSubmit={submit}>
      <fieldset className="market-fields logistics-adjustment-fields" disabled={!available || pending || retry !== null}>
        <legend>Mouvement de stock</legend>
        <label><span id="adjust-product-label">Produit</span><select aria-labelledby="adjust-product-label" value={product} onChange={(event) => setProduct(event.target.value)} required>
          <option value="">Sélectionner un produit</option>
          {Object.entries(productNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label><span id="adjust-warehouse-label">Entrepôt</span><select aria-labelledby="adjust-warehouse-label" value={warehouse} onChange={(event) => setWarehouse(event.target.value)} required>
          <option value="">Sélectionner un entrepôt</option>
          {warehouses.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select></label>
        <label><span id="adjust-movement-label">Opération</span><select aria-labelledby="adjust-movement-label" value={movement} onChange={(event) => setMovement(event.target.value)}>
          <option value="add">Ajouter des unités</option>
          <option value="remove">Retirer des unités</option>
        </select></label>
        <label><span id="adjust-quantity-label">Quantité</span><input aria-labelledby="adjust-quantity-label" type="number" min="1" max={maximumQuantity} step="1" value={quantity}
          onChange={(event) => setQuantity(event.target.value)} required /></label>
      </fieldset>
      {available && product && warehouse && <p className="muted">
        {current === undefined ? 'Aucun stock renseigné pour ce produit dans cet entrepôt.' : `Stock disponible · ${count.format(current)} unités.`}
      </p>}
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="catalog-success" role="status">{notice}</p>}
      <button type="submit" disabled={pending || (!available && !retry)}>
        {pending ? 'Enregistrement…' : retry ? 'Réessayer le même mouvement' : 'Enregistrer l’ajustement'}
      </button>
    </form>
  </details>
}
