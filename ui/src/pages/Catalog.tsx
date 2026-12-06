import { useEffect, useRef, useState, type FormEvent } from 'react'
import { readAvailability } from '../availability'

type AttributeValue = string | number | boolean | null | AttributeValue[] | Record<string, unknown>
type ProductAttributes = Record<string, AttributeValue>

type AttributeDraft = {
  id: number
  name: string
  value: string
  kind: 'text' | 'number' | 'boolean' | 'json'
}

type Product = {
  product_id: number
  name: string
  category: string
  price_cents: number
  status: string
  attributes?: ProductAttributes | null
}

type ProductForm = {
  product_id: string
  name: string
  category: string
  price: string
  description: string
}

type GraphQLTypeRef = {
  kind: string
  name?: string | null
  ofType?: GraphQLTypeRef | null
}

type MutationSchema = {
  __schema: {
    mutationType: {
      fields: Array<{
        name: string
        type: GraphQLTypeRef
      }>
    } | null
  }
}

const emptyForm: ProductForm = {
  product_id: '',
  name: '',
  category: '',
  price: '',
  description: '',
}

const PRODUCTS_QUERY = `
  query {
    products {
      product_id
      name
      category
      price_cents
      status
      attributes
    }
  }
`

const SEARCH_PRODUCTS_QUERY = `
  query SearchProducts($search: String!) {
    products(search: $search) {
      product_id
    }
  }
`

const MUTATIONS_QUERY = `
  query {
    __schema {
      mutationType {
        fields {
          name
          type {
            kind
            name
            ofType {
              kind
              name
              ofType {
                kind
                name
                ofType {
                  kind
                  name
                }
              }
            }
          }
        }
      }
    }
  }
`

async function graphql<T>(
  query: string,
  variables?: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch('/catalog-api/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal,
  })

  if (!response.ok) {
    throw new Error(`Erreur HTTP ${response.status}`)
  }

  const result: {
    data?: T | null
    errors?: Array<{ message: string }>
  } = await response.json()

  if (result.errors?.length) {
    throw new Error(
      result.errors.map((error) => error.message).join(' ; '),
    )
  }

  if (result.data == null) {
    throw new Error('Aucune donnée reçue de GraphQL')
  }

  return result.data
}

/*
  Le résultat d'une mutation peut être un objet ou un scalaire.
  Cette fonction consulte le schéma pour construire une mutation
  compatible avec le type réellement renvoyé par l'API.
*/
async function mutationSelection(name: string): Promise<string> {
  const schema = await graphql<MutationSchema>(MUTATIONS_QUERY)

  const field = schema.__schema.mutationType?.fields.find(
    (item) => item.name === name,
  )

  if (!field) {
    throw new Error(`Mutation GraphQL introuvable : ${name}`)
  }

  let returnType = field.type

  while (returnType.ofType) {
    returnType = returnType.ofType
  }

  if (
    returnType.kind === 'OBJECT' ||
    returnType.kind === 'INTERFACE' ||
    returnType.kind === 'UNION'
  ) {
    return '{ __typename }'
  }

  return ''
}

function formatPrice(cents: number): string {
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency: 'EUR',
  }).format(cents / 100)
}

function formatAttribute(value: AttributeValue): string {
  if (typeof value === 'string') return value
  if (typeof value === 'boolean') return value ? 'Oui' : 'Non'
  return JSON.stringify(value)
}

function attributeDraft(id: number, name: string, value: AttributeValue): AttributeDraft {
  if (typeof value === 'string') return { id, name, value, kind: 'text' }
  if (typeof value === 'number') return { id, name, value: String(value), kind: 'number' }
  if (typeof value === 'boolean') return { id, name, value: String(value), kind: 'boolean' }
  return { id, name, value: JSON.stringify(value), kind: 'json' }
}

function readAttributes(rows: AttributeDraft[]): ProductAttributes {
  const attributes = new Map<string, AttributeValue>()
  for (const row of rows) {
    const name = row.name.trim()
    if (!name) throw new Error('Un nom est obligatoire pour chaque attribut')
    if (attributes.has(name)) throw new Error(`L’attribut « ${name} » est en double`)

    switch (row.kind) {
      case 'number': {
        const number = Number(row.value.trim().replace(',', '.'))
        if (!row.value.trim() || !Number.isFinite(number)) {
          throw new Error(`Saisis un nombre valide pour « ${name} »`)
        }
        attributes.set(name, number)
        break
      }
      case 'boolean':
        attributes.set(name, row.value === 'true')
        break
      case 'json':
        try {
          attributes.set(name, JSON.parse(row.value))
        } catch {
          throw new Error(`Saisis un JSON valide pour « ${name} »`)
        }
        break
      default:
        attributes.set(name, row.value)
    }
  }
  return Object.fromEntries(attributes)
}

export default function Catalog({ canWrite = true }: { canWrite?: boolean }) {
  const [products, setProducts] = useState<Product[]>([])
  const [availability, setAvailability] = useState<Map<number, number> | null>(null)
  const [stockRefresh, setStockRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [indexedSearch, setIndexedSearch] = useState<{
    term: string
    products: Product[]
    ids: Set<number> | null
  } | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null)
  const [form, setForm] = useState<ProductForm>(emptyForm)
  const [attributeRows, setAttributeRows] = useState<AttributeDraft[]>([])
  const [attributesDirty, setAttributesDirty] = useState(false)
  const attributeId = useRef(0)

  // Récupération des produits MongoDB
  async function loadProducts() {
    try {
      setLoading(true)
      setError(null)

      const data = await graphql<{ products: Product[] }>(
        PRODUCTS_QUERY,
      )

      if (!Array.isArray(data.products)) {
        throw new Error('Liste des produits invalide')
      }

      setProducts(data.products)
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Erreur lors du chargement des produits',
      )
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadProducts()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(6000)])
    void readAvailability(signal).then(
      (stock) => { if (!controller.signal.aborted) setAvailability(stock) },
      () => { if (!controller.signal.aborted) setAvailability(null) },
    )
    return () => controller.abort()
  }, [stockRefresh])

  const searchTerm = search.trim()

  useEffect(() => {
    if (!searchTerm || loading || products.length === 0) return

    const controller = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const data = await graphql<{ products: Array<Pick<Product, 'product_id'>> }>(
          SEARCH_PRODUCTS_QUERY, { search: searchTerm }, controller.signal,
        )
        if (!controller.signal.aborted) {
          setIndexedSearch({
            term: searchTerm,
            products,
            ids: new Set(data.products.map((product) => product.product_id)),
          })
        }
      } catch {
        if (!controller.signal.aborted) {
          setIndexedSearch({ term: searchTerm, products, ids: null })
        }
      }
    }, 250)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [searchTerm, products, loading])

  // Ouvrir le formulaire d'ajout
  function openCreate() {
    setForm(emptyForm)
    setAttributeRows([])
    setAttributesDirty(false)
    setFormMode('create')
    setError(null)
    setNotice(null)
  }

  // Ouvrir le formulaire de modification
  function openEdit(product: Product) {
    setForm({
      product_id: String(product.product_id),
      name: product.name,
      category: product.category,
      price: (product.price_cents / 100).toFixed(2),
      description: '',
    })
    setAttributeRows(Object.entries(product.attributes ?? {}).map(
      ([name, value]) => attributeDraft(++attributeId.current, name, value),
    ))
    setAttributesDirty(false)

    setFormMode('edit')
    setError(null)
    setNotice(null)
  }

  function closeForm() {
    setFormMode(null)
    setForm(emptyForm)
  }

  function updateForm(field: keyof ProductForm, value: string) {
    setForm((previous) => ({
      ...previous,
      [field]: value,
    }))
  }

  function updateAttribute(id: number, updates: Partial<Omit<AttributeDraft, 'id'>>) {
    setAttributeRows((previous) => previous.map((row) => row.id === id ? { ...row, ...updates } : row))
    setAttributesDirty(true)
  }

  // Ajouter ou modifier un produit
  async function handleSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()

    if (!formMode || saving) return

    const productId = Number(form.product_id)

    // L'identifiant est nécessaire seulement pour modifier un produit.
    if (
      formMode === 'edit' &&
      (!Number.isInteger(productId) ||
        productId <= 0 ||
        productId > 2147483647)
    ) {
      setError('Identifiant du produit invalide')
      return
    }

    if (!form.name.trim() || !form.category.trim()) {
      setError('Le nom et la catégorie sont obligatoires')
      return
    }

    // Accepte 29,90 / 29.90 / 29,90 €, et refuse les montants invalides.
    const normalizedPrice = form.price
      .replace(/[€\s]/g, '')
      .replace(',', '.')

    if (!/^\d+(\.\d{1,2})?$/.test(normalizedPrice)) {
      setError('Saisis un prix valide, avec deux décimales au maximum')
      return
    }

    const priceValue = Number(normalizedPrice)
    const priceCents = Math.round(priceValue * 100)

    if (
      !Number.isFinite(priceValue) ||
      !Number.isSafeInteger(priceCents) ||
      priceCents > 2147483647
    ) {
      setError('Le prix doit être un montant valide et positif ou nul')
      return
    }

    try {
      setSaving(true)
      setError(null)
      setNotice(null)

      if (formMode === 'create') {
        // L'ID est généré par le microservice Catalogue : ne pas l'envoyer.
        const input: Record<string, string | number | ProductAttributes> = {
          name: form.name.trim(),
          category: form.category.trim(),
          price_cents: priceCents,
        }

        if (form.description.trim()) {
          input.description = form.description.trim()
        }
        if (attributesDirty) input.attributes = readAttributes(attributeRows)

        const selection = await mutationSelection('createProduct')

        await graphql(
          `mutation Create($input: CreateProductInput!) {
            createProduct(input: $input) ${selection}
          }`,
          { input },
        )

        setNotice('Produit ajouté avec succès.')
      } else {
        const input: Record<string, string | number | ProductAttributes> = {
          product_id: productId,
          name: form.name.trim(),
          category: form.category.trim(),
          price_cents: priceCents,
        }

        // Laisser vide conserve la description déjà enregistrée.
        if (form.description.trim()) {
          input.description = form.description.trim()
        }
        if (attributesDirty) input.attributes = readAttributes(attributeRows)

        const selection = await mutationSelection('updateProduct')

        await graphql(
          `mutation Update($input: UpdateProductInput!) {
            updateProduct(input: $input) ${selection}
          }`,
          { input },
        )

        setNotice('Produit modifié avec succès.')
      }

      closeForm()
      await loadProducts()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erreur lors de l’enregistrement',
      )
    } finally {
      setSaving(false)
    }
  }

  // Archiver sans supprimer physiquement le produit
  async function handleArchive(product: Product) {
    const confirmed = window.confirm(
      `Voulez-vous vraiment archiver le produit "${product.name}" ?`,
    )

    if (!confirmed || saving) return

    try {
      setSaving(true)
      setError(null)
      setNotice(null)

      const selection = await mutationSelection('archiveProduct')

      await graphql(
        `mutation Archive($product_id: Int!) {
          archiveProduct(product_id: $product_id) ${selection}
        }`,
        { product_id: product.product_id },
      )

      setNotice(`Produit "${product.name}" archivé avec succès.`)
      await loadProducts()
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Erreur lors de l’archivage',
      )
    } finally {
      setSaving(false)
    }
  }

  const currentSearch = indexedSearch?.term === searchTerm && indexedSearch.products === products
    ? indexedSearch
    : null
  const searchPending = Boolean(searchTerm && products.length > 0 && !currentSearch)
  const lowerSearchTerm = searchTerm.toLowerCase()
  const filteredProducts = products.filter((product) => (
    currentSearch?.ids?.has(product.product_id) ||
    product.name.toLowerCase().includes(lowerSearchTerm) ||
    product.category.toLowerCase().includes(lowerSearchTerm) ||
    String(product.product_id).includes(lowerSearchTerm)
  ))

  const totalCategories = new Set(
    products.map((product) => product.category),
  ).size

  return (
    <>
      <header className="page-header">
        <div>
          <h1>Catalogue</h1>
          <p>Gestion des produits Market</p>
        </div>

        <div className="catalog-actions">
          <button
            type="button"
            onClick={() => {
              void loadProducts()
              setStockRefresh((previous) => previous + 1)
            }}
            disabled={loading || saving}
          >
            Actualiser
          </button>

          {canWrite && <button
            type="button"
            onClick={openCreate}
            disabled={saving}
          >
            + Ajouter un produit
          </button>}
        </div>
      </header>

      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}

      {notice && (
        <p className="catalog-success" role="status">
          {notice}
        </p>
      )}

      {/* INDICATEURS */}
      <section className="kpis">
        <div className="card">
          <p>Produits actifs</p>
          <h2>{products.length}</h2>
        </div>

        <div className="card">
          <p>Catégories</p>
          <h2>{totalCategories}</h2>
        </div>
      </section>

      {/* FORMULAIRE AJOUT / MODIFICATION */}
      {canWrite && formMode && (
        <section className="panel">
          <h2>
            {formMode === 'create'
              ? 'Ajouter un produit'
              : 'Modifier un produit'}
          </h2>

          <form onSubmit={(event) => void handleSave(event)}>
            <div className="catalog-form-grid">
              {formMode === 'edit' && (
                <label>
                  Identifiant du produit
                  <input
                    type="number"
                    value={form.product_id}
                    disabled
                  />
                </label>
              )}

              <label>
                Nom du produit
                <input
                  type="text"
                  value={form.name}
                  disabled={saving}
                  onChange={(event) =>
                    updateForm('name', event.target.value)
                  }
                  required
                />
              </label>

              <label>
                Catégorie
                <input
                  type="text"
                  value={form.category}
                  disabled={saving}
                  onChange={(event) =>
                    updateForm('category', event.target.value)
                  }
                  required
                />
              </label>

              <label>
                Prix (€)
                <input
                  type="text"
                  inputMode="decimal"
                  placeholder="Exemple : 29,90"
                  value={form.price}
                  disabled={saving}
                  onChange={(event) =>
                    updateForm('price', event.target.value)
                  }
                  required
                />
              </label>

              <label className="catalog-description">
                {formMode === 'create'
                  ? 'Description (facultative)'
                  : 'Nouvelle description (facultative)'}
                <textarea
                  rows={3}
                  value={form.description}
                  disabled={saving}
                  onChange={(event) =>
                    updateForm('description', event.target.value)
                  }
                  placeholder={
                    formMode === 'edit'
                      ? 'Laisser vide pour conserver la description actuelle'
                      : 'Description du produit'
                  }
                />
              </label>
            </div>

            <fieldset className="catalog-attributes" disabled={saving}>
              <legend>Attributs du produit</legend>
              {attributeRows.map((row) => (
                <div className="catalog-attribute-row" key={row.id}>
                  <label>
                    Nom de l’attribut
                    <input value={row.name} onChange={(event) => updateAttribute(row.id, { name: event.target.value })} required />
                  </label>
                  <label>
                    Type
                    <select value={row.kind} onChange={(event) => {
                      const kind = event.target.value as AttributeDraft['kind']
                      updateAttribute(row.id, { kind, value: kind === 'boolean' ? 'false' : '' })
                    }}>
                      <option value="text">Texte</option>
                      <option value="number">Nombre</option>
                      <option value="boolean">Oui ou non</option>
                      <option value="json">Liste ou objet JSON</option>
                    </select>
                  </label>
                  <label>
                    Valeur
                    {row.kind === 'boolean' ? (
                      <select value={row.value} onChange={(event) => updateAttribute(row.id, { value: event.target.value })}>
                        <option value="false">Non</option>
                        <option value="true">Oui</option>
                      </select>
                    ) : (
                      <input
                        value={row.value}
                        inputMode={row.kind === 'number' ? 'decimal' : 'text'}
                        onChange={(event) => updateAttribute(row.id, { value: event.target.value })}
                      />
                    )}
                  </label>
                  <button
                    type="button"
                    className="catalog-secondary"
                    aria-label={`Retirer l’attribut ${row.name || 'sans nom'}`}
                    onClick={() => {
                      setAttributeRows((previous) => previous.filter((attribute) => attribute.id !== row.id))
                      setAttributesDirty(true)
                    }}
                  >
                    Retirer
                  </button>
                </div>
              ))}
              <button type="button" className="catalog-secondary" onClick={() => {
                const id = ++attributeId.current
                setAttributeRows((previous) => [...previous, attributeDraft(id, '', '')])
                setAttributesDirty(true)
              }}>
                Ajouter un attribut
              </button>
            </fieldset>

            <div className="catalog-actions">
              <button type="submit" disabled={saving}>
                {saving
                  ? 'Enregistrement...'
                  : formMode === 'create'
                    ? 'Créer le produit'
                    : 'Enregistrer les modifications'}
              </button>

              <button
                type="button"
                className="catalog-secondary"
                onClick={closeForm}
                disabled={saving}
              >
                Annuler
              </button>
            </div>
          </form>
        </section>
      )}

      {/* LISTE DES PRODUITS */}
      <section className="panel">
        <h2>Liste des produits</h2>

        <input
          className="catalog-search"
          type="search"
          aria-label="Rechercher dans le catalogue"
          placeholder="Nom, description, catégorie ou ID…"
          value={search}
          onChange={(event) => {
            if (event.target.value.trim() !== searchTerm) setIndexedSearch(null)
            setSearch(event.target.value)
          }}
        />

        {currentSearch?.ids === null && (
          <p className="muted" role="status">Recherche par description indisponible.</p>
        )}

        {loading ? (
          <p className="muted">Chargement des produits...</p>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Produit</th>
                  <th>Catégorie</th>
                  <th>Prix</th>
                  <th>Stock disponible</th>
                  <th>Statut</th>
                  {canWrite && <th>Actions</th>}
                </tr>
              </thead>

              <tbody>
                {filteredProducts.map((product) => (
                  <tr key={product.product_id}>
                    <td>{product.product_id}</td>
                    <td>
                      {product.name}
                      {product.attributes && Object.keys(product.attributes).length > 0 && (
                        <details className="catalog-product-attributes">
                          <summary>Attributs</summary>
                          <dl>
                            {Object.entries(product.attributes).map(([name, value]) => (
                              <div key={name}>
                                <dt>{name}</dt>
                                <dd>{formatAttribute(value)}</dd>
                              </div>
                            ))}
                          </dl>
                        </details>
                      )}
                    </td>
                    <td>{product.category}</td>
                    <td>{formatPrice(product.price_cents)}</td>
                    <td>{availability ? availability.get(product.product_id) ?? 'Non renseigné' : 'Indisponible'}</td>

                    <td>
                      <span className="status normal">
                        {product.status}
                      </span>
                    </td>

                    {canWrite && <td>
                      <div className="catalog-row-actions">
                        <button
                          type="button"
                          className="catalog-secondary"
                          disabled={saving}
                          onClick={() => openEdit(product)}
                        >
                          Modifier
                        </button>

                        <button
                          type="button"
                          className="catalog-danger"
                          disabled={saving}
                          onClick={() => void handleArchive(product)}
                        >
                          Archiver
                        </button>
                      </div>
                    </td>}
                  </tr>
                ))}
              </tbody>
            </table>

            {filteredProducts.length === 0 && (
              <p className="muted" role="status">
                {searchPending ? 'Recherche en cours…' : 'Aucun produit trouvé.'}
              </p>
            )}
          </div>
        )}
      </section>
    </>
  )
}
