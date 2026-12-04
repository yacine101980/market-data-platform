import { useEffect, useState, type FormEvent } from 'react'

type Product = {
  product_id: number
  name: string
  category: string
  price_cents: number
  status: string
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
): Promise<T> {
  const response = await fetch('/catalog-api/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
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

export default function Catalog() {
  const [products, setProducts] = useState<Product[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const [formMode, setFormMode] = useState<'create' | 'edit' | null>(null)
  const [form, setForm] = useState<ProductForm>(emptyForm)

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

  // Ouvrir le formulaire d'ajout
  function openCreate() {
    setForm(emptyForm)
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
        const input: Record<string, string | number> = {
          name: form.name.trim(),
          category: form.category.trim(),
          price_cents: priceCents,
        }

        if (form.description.trim()) {
          input.description = form.description.trim()
        }

        const selection = await mutationSelection('createProduct')

        await graphql(
          `mutation Create($input: CreateProductInput!) {
            createProduct(input: $input) ${selection}
          }`,
          { input },
        )

        setNotice('Produit ajouté avec succès.')
      } else {
        const input: Record<string, string | number> = {
          product_id: productId,
          name: form.name.trim(),
          category: form.category.trim(),
          price_cents: priceCents,
        }

        // Laisser vide conserve la description déjà enregistrée.
        if (form.description.trim()) {
          input.description = form.description.trim()
        }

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

  const filteredProducts = products.filter((product) => {
    const term = search.trim().toLowerCase()

    return (
      product.name.toLowerCase().includes(term) ||
      product.category.toLowerCase().includes(term) ||
      String(product.product_id).includes(term)
    )
  })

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
            onClick={() => void loadProducts()}
            disabled={loading || saving}
          >
            Actualiser
          </button>

          <button
            type="button"
            onClick={openCreate}
            disabled={saving}
          >
            + Ajouter un produit
          </button>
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
      {formMode && (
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
          placeholder="Rechercher un produit ou une catégorie..."
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />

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
                  <th>Statut</th>
                  <th>Actions</th>
                </tr>
              </thead>

              <tbody>
                {filteredProducts.map((product) => (
                  <tr key={product.product_id}>
                    <td>{product.product_id}</td>
                    <td>{product.name}</td>
                    <td>{product.category}</td>
                    <td>{formatPrice(product.price_cents)}</td>

                    <td>
                      <span className="status normal">
                        {product.status}
                      </span>
                    </td>

                    <td>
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {filteredProducts.length === 0 && (
              <p className="muted">Aucun produit trouvé.</p>
            )}
          </div>
        )}
      </section>
    </>
  )
}
