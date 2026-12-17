import { useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import App from './App'
import Shop from './Shop'
import { marketApi, MarketApiError } from './marketApi'
import type { MarketSession as AuthorizedSession } from './marketApi'

export default function MarketSession() {
  const [session, setSession] = useState<AuthorizedSession | null>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function readSession() {
      try {
        const account = await marketApi<AuthorizedSession>('/session', { signal: controller.signal })
        if (!controller.signal.aborted) setSession(account)
      } catch (issue) {
        if (controller.signal.aborted) return
        if (issue instanceof MarketApiError && issue.status === 401) setSession(null)
        else setSession((current) => current ?? null)
      }
    }
    void readSession()
    const timer = window.setInterval(readSession, 30000)
    return () => { controller.abort(); window.clearInterval(timer) }
  }, [])

  async function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setPending(true)
    setError('')
    try {
      setSession(await marketApi<AuthorizedSession>('/session/login', {
        body: { email: fields.get('email'), password: fields.get('password') },
      }))
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Connexion indisponible.')
    } finally {
      setPending(false)
    }
  }

  async function logout() {
    try {
      await marketApi('/session/logout', { body: {} })
      setSession(null)
    } catch {
      setError('La déconnexion a échoué. Réessayer.')
    }
  }

  const adminPage = window.location.pathname === '/admin'

  if (!adminPage) {
    return <Shop session={session} login={login} logout={logout}
      pending={pending} error={error} />
  }

  if (session?.roles.includes('customer')) {
    return <main className="market-login">
      <section className="panel">
        <h1>Accès réservé au personnel</h1>
        <p>Votre compte client ne permet pas cet accès.</p>
        <a href="/">Retour à la boutique</a>
        <button onClick={() => void logout()}>Se déconnecter</button>
      </section>
    </main>
  }

  if (session) return <><App session={session} onLogout={() => void logout()} />{error && <p role="alert" className="error">{error}</p>}</>
  return (
    <main className="market-login">
      <section className="panel" aria-labelledby="login-title">
        <h1 id="login-title">Connexion du personnel</h1>
        <a href="/">Retour à la boutique</a>
        {session === undefined ? <p role="status">Vérification de la session…</p> : (
          <form onSubmit={login} className="market-form">
            <label>Adresse e-mail<input name="email" type="email" autoComplete="username" required /></label>
            <label>Mot de passe<input name="password" type="password" autoComplete="current-password" required /></label>
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" disabled={pending}>{pending ? 'Connexion…' : 'Se connecter'}</button>
          </form>
        )}
      </section>
    </main>
  )
}
