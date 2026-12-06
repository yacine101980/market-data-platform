import { useEffect, useState } from 'react'
import { marketApi } from '../marketApi'

type ServiceHealth = { name: string; status: string; duration_ms: number; details?: { saga_retries: number; outbox_pending: number; circuits: Record<string, string> } }
type Traffic = { requests: number; errors: number; server_errors: number; latency_total_ms: number }
type Monitoring = { checked_at: string; services: ServiceHealth[]; traffic: Record<string, Traffic> }

const labels: Record<string, string> = { ok: 'Opérationnel', reachable: 'Joignable', degraded: 'Dégradé', unavailable: 'Indisponible' }

export default function Observability() {
  const [snapshot, setSnapshot] = useState<Monitoring | null>(null)
  const [error, setError] = useState('')
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    async function read() {
      try {
        const status = await marketApi<Monitoring>('/observability-api/status', { signal: controller.signal })
        if (!controller.signal.aborted) { setSnapshot(status); setError('') }
      } catch (issue) {
        if (!controller.signal.aborted) setError(issue instanceof Error ? issue.message : 'Supervision indisponible.')
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(read, 5000)
      }
    }
    void read()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [refresh])

  return <>
    <header className="page-header">
      <div><h1>Observabilité</h1><p>{snapshot ? `Vérifié à ${new Date(snapshot.checked_at).toLocaleTimeString('fr-FR')}` : 'État des services'}</p></div>
      <button type="button" onClick={() => setRefresh((value) => value + 1)}>Actualiser</button>
    </header>
    {error && <p className="error" role="alert">{error}</p>}
    {!snapshot && !error && <p role="status">Vérification en cours…</p>}
    {snapshot && <>
      <section className="panel"><h2>Services</h2><div className="table-wrapper"><table>
        <thead><tr><th>Service</th><th>État</th><th>Latence</th><th>File de traitement</th></tr></thead>
        <tbody>{snapshot.services.map((item) => <tr key={item.name}>
          <td>{item.name}</td><td>{labels[item.status] ?? item.status}</td><td>{item.duration_ms} ms</td>
          <td>{item.details ? <>
            {item.details.saga_retries} en reprise · {item.details.outbox_pending} à publier
            {Object.entries(item.details.circuits).filter(([, state]) => state !== 'closed').map(([dependency]) => (
              <div key={dependency}>Circuit {dependency} en pause</div>
            ))}
          </> : '—'}</td>
        </tr>)}</tbody>
      </table></div></section>
      <section className="panel"><h2>Trafic depuis le démarrage de la passerelle</h2><div className="table-wrapper"><table>
        <thead><tr><th>Route</th><th>Requêtes</th><th>Erreurs HTTP</th><th>Erreurs serveur</th><th>Latence moyenne</th></tr></thead>
        <tbody>{Object.entries(snapshot.traffic).map(([route, stat]) => <tr key={route}>
          <td>{route}</td><td>{stat.requests}</td><td>{stat.errors}</td><td>{stat.server_errors}</td>
          <td>{Math.round(stat.latency_total_ms / stat.requests)} ms</td>
        </tr>)}</tbody>
      </table></div></section>
    </>}
  </>
}
