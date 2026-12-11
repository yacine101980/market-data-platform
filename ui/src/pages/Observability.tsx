import { useEffect, useState } from 'react'
import { marketApi } from '../marketApi'
import './Observability.css'

type Bulkhead = { name: string; limit: number; queue_limit: number; active: number; queued: number; rejected: number; completed: number }
type ServiceHealth = { name: string; status: string; duration_ms: number; details?: { saga_retries: number; outbox_pending: number; circuits: Record<string, string>; bulkheads?: Bulkhead[] } }
type Traffic = { requests: number; errors: number; server_errors: number; latency_total_ms: number }
type Topic = { topic: string; partition: number; offset: number; messages_per_second: number | null }
type Consumer = { consumer: string; topic: string; partition: number; offset: number; high: number; lag: number; input_rows_per_second: number | null; processed_rows_per_second: number | null }
type Alert = { name: string; severity: string; state: string; since: string | null; summary: string; labels: Record<string, string> }
type Monitoring = {
  checked_at: string; services: ServiceHealth[]; traffic: Record<string, Traffic>; bulkheads?: Bulkhead[]
  stream?: { progress_up: boolean; topics: Topic[]; consumers: Consumer[] }; alerts?: Alert[] | null
}

const labels: Record<string, string> = { ok: 'Opérationnel', reachable: 'Joignable', degraded: 'Dégradé', unavailable: 'Indisponible' }
const severityLabels: Record<string, string> = { critical: 'Critique', warning: 'Avertissement' }
const number = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 })
const rate = (value: number | null | undefined) => value === null || value === undefined ? '—' : `${number.format(value)} /s`
const since = (value: string | null) => value ? new Date(value).toLocaleTimeString('fr-FR') : '—'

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

  const stream = snapshot?.stream
  const alerts = snapshot?.alerts
  const firing = alerts?.filter((alert) => alert.state === 'firing') ?? []
  const topics = stream?.topics ?? []
  const measured = topics.filter((topic) => topic.messages_per_second !== null)
  const totalRate = measured.length ? measured.reduce((sum, topic) => sum + (topic.messages_per_second ?? 0), 0) : null
  const maxLag = stream?.consumers.length ? Math.max(...stream.consumers.map((row) => row.lag)) : null
  const compartments = snapshot ? [
    ...(snapshot.bulkheads ?? []).map((entry) => ({ service: 'Passerelle', ...entry })),
    ...snapshot.services.flatMap((service) => (service.details?.bulkheads ?? []).map((entry) => ({ service: service.name, ...entry }))),
  ] : []

  return <>
    <header className="page-header">
      <div><h1>Observabilité</h1><p>{snapshot ? `Vérifié à ${new Date(snapshot.checked_at).toLocaleTimeString('fr-FR')}` : 'État des services'}</p></div>
      <button type="button" onClick={() => setRefresh((value) => value + 1)}>Actualiser</button>
    </header>
    {error && <p className="error" role="alert">{error}</p>}
    {!snapshot && !error && <p role="status">Vérification en cours…</p>}
    {snapshot && <>
      <section className="kpis" aria-label="Indicateurs">
        <article className="card"><p>Alertes actives</p><h2>{alerts === null || alerts === undefined ? '—' : firing.length}</h2>
          <span className="muted">{alerts === null || alerts === undefined ? 'Prometheus non joignable' : `${alerts.length - firing.length} en observation`}</span></article>
        <article className="card"><p>Débit Kafka</p><h2>{totalRate === null ? '—' : `${number.format(totalRate)} msg/s`}</h2>
          <span className="muted">{topics.length ? `${topics.length} partition(s) suivie(s)` : 'Kafka non joignable'}</span></article>
        <article className="card"><p>Retard maximal Spark</p><h2>{maxLag === null ? '—' : number.format(maxLag)}</h2>
          <span className="muted">message(s) non traité(s)</span></article>
        <article className="card"><p>Spark Streaming</p><h2>{stream?.progress_up ? 'Actif' : 'Arrêté'}</h2>
          <span className="muted">{stream?.progress_up ? 'Progression publiée' : 'Dernière position conservée'}</span></article>
      </section>

      <section className="panel"><h2>Alertes actives</h2>
        {alerts === null || alerts === undefined ? <p className="muted">Prometheus ne répond pas : lancer la stack avec compose.observability.yml.</p>
          : alerts.length === 0 ? <p className="muted">Aucune alerte en cours.</p>
          : <div className="table-scroll"><table>
            <thead><tr><th>Gravité</th><th>Alerte</th><th>Détail</th><th>État</th><th>Depuis</th></tr></thead>
            <tbody>{alerts.map((alert, index) => <tr key={`${alert.name}-${index}`}>
              <td><span className={`status ${alert.severity === 'critical' ? 'alert' : 'warning'}`}>{severityLabels[alert.severity] ?? alert.severity}</span></td>
              <td>{alert.name}</td>
              <td>{alert.summary || Object.entries(alert.labels).map(([key, value]) => `${key}=${value}`).join(', ') || '—'}</td>
              <td>{alert.state === 'firing' ? 'Déclenchée' : 'En observation'}</td>
              <td>{since(alert.since)}</td>
            </tr>)}</tbody>
          </table></div>}
      </section>

      <section className="panel"><h2>Débit Kafka</h2>
        {topics.length === 0 ? <p className="muted">Kafka ne répond pas.</p> : <div className="table-scroll"><table>
          <thead><tr><th>Topic</th><th>Partition</th><th>Messages écrits</th><th>Débit d'écriture</th></tr></thead>
          <tbody>{topics.map((topic) => <tr key={`${topic.topic}-${topic.partition}`}>
            <td>{topic.topic}</td><td>{topic.partition}</td><td>{number.format(topic.offset)}</td>
            <td>{topic.messages_per_second === null ? 'Mesure en cours' : rate(topic.messages_per_second)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <section className="panel"><h2>Lecture Spark (lag)</h2>
        {!stream?.consumers.length ? <p className="muted">Aucune position Spark connue pour l'instant.</p> : <div className="table-scroll"><table>
          <thead><tr><th>Consommateur</th><th>Topic</th><th>Position</th><th>Retard</th><th>Lu</th><th>Traité</th></tr></thead>
          <tbody>{stream.consumers.map((row) => <tr key={`${row.consumer}-${row.topic}-${row.partition}`}>
            <td>{row.consumer}</td><td>{row.topic}:{row.partition}</td><td>{number.format(row.offset)} / {number.format(row.high)}</td>
            <td><span className={`status ${row.lag > 1000 ? 'alert' : row.lag > 0 ? 'warning' : 'normal'}`}>{number.format(row.lag)}</span></td>
            <td>{rate(row.input_rows_per_second)}</td><td>{rate(row.processed_rows_per_second)}</td>
          </tr>)}</tbody>
        </table></div>}
      </section>

      <section className="panel"><h2>Services</h2><div className="table-scroll"><table>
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

      {compartments.length > 0 && <section className="panel"><h2>Bulkheads (appels en parallèle par dépendance)</h2><div className="table-scroll"><table>
        <thead><tr><th>Appelant</th><th>Dépendance</th><th>En cours</th><th>En attente</th><th>Refusés</th></tr></thead>
        <tbody>{compartments.map((entry) => <tr key={`${entry.service}-${entry.name}`}>
          <td>{entry.service}</td><td>{entry.name}</td><td>{entry.active} / {entry.limit}</td><td>{entry.queued} / {entry.queue_limit}</td>
          <td>{entry.rejected ? <span className="status alert">{entry.rejected}</span> : 0}</td>
        </tr>)}</tbody>
      </table></div></section>}

      <section className="panel"><h2>Trafic depuis le démarrage de la passerelle</h2><div className="table-scroll"><table>
        <thead><tr><th>Route</th><th>Requêtes</th><th>Erreurs HTTP</th><th>Erreurs serveur</th><th>Latence moyenne</th></tr></thead>
        <tbody>{Object.entries(snapshot.traffic).map(([route, stat]) => <tr key={route}>
          <td>{route}</td><td>{stat.requests}</td><td>{stat.errors}</td><td>{stat.server_errors}</td>
          <td>{Math.round(stat.latency_total_ms / stat.requests)} ms</td>
        </tr>)}</tbody>
      </table></div></section>
    </>}
  </>
}
