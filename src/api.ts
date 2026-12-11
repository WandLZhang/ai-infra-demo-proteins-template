import type { BackendId, LaneStatus } from './types'
import { iapFetch, IAP_RELOAD_MESSAGE } from './iapSession'

const rawStateServer = (import.meta as any).env?.VITE_STATE_SERVER as string | undefined
export const STATE_SERVER = rawStateServer !== undefined
  ? rawStateServer.replace(/\/+$/, '')
  : 'http://localhost:8080'

const rawGcsOrigin = (import.meta as any).env?.VITE_GCS_ORIGIN as string | undefined
export const GCS_ORIGIN = (rawGcsOrigin !== undefined && rawGcsOrigin !== ''
  ? rawGcsOrigin
  : 'https://storage.googleapis.com').replace(/\/+$/, '')

export const GCS_BUCKET = 'wz-nih-demo-shared'
const GCS_BASE = `${GCS_ORIGIN}/${GCS_BUCKET}`

export async function submitRun(proteinId: string): Promise<{ already_running: boolean }> {
  const payload = { protein_id: proteinId }
  console.info('submitRun request:', { url: `${STATE_SERVER}/api/submit`, payload })
  const resp = await iapFetch(`${STATE_SERVER}/api/submit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    timeoutMs: 20_000,
    userInitiated: true,
  })
  if (resp.status === 401) throw new Error(IAP_RELOAD_MESSAGE)
  if (resp.status === 502) {
    throw new Error("Backend error (HTTP 502) from state server. Don't reload; check Cloud Run logs.")
  }
  if (!resp.ok) throw new Error(`Submit failed: HTTP ${resp.status}`)
  const data = await resp.json()
  console.info('submitRun response:', { status: resp.status, data })
  return data
}

// Cloud Run scales the state server to zero after about 15 idle minutes, and booting an instance
// added 2.9 s to the first submit on 2026-10-02. The page calls this on load and every few minutes
// while it waits for Enter, so the submit reaches a warm instance.
export async function wakeStateServer(): Promise<void> {
  const resp = await iapFetch(`${STATE_SERVER}/api/health`, { cache: 'no-store', timeoutMs: 15_000 })
  if (!resp.ok) throw new Error(`State server health: HTTP ${resp.status}`)
}

export interface LaneStatusBlob {
  backend_id: string
  state: string
  started_at?: string
  completed_at?: string | null
  elapsed_ms?: number
  cost_accumulated?: number
  result?: {
    output_gcs_path: string
    output_chars: number
    solve_time_ms: number
    model: string
    silicon: string
    seq_len: number
  } | null
  error?: string | null
}

export interface SlurmEvent {
  ts: string
  type: string
  msg: string
  backend?: string
  vm?: string | null
  zone?: string
  region?: string
  partition?: string
  project?: string
  nodeset?: string
  job_id?: string
  elapsed_ms?: number
  cost?: number
  protein_id?: string
  seq_len?: number
  error?: string
  /** GCS object name, set by pollEvents. Unique per event, so it keys de-duplication. */
  _name?: string
}

/** The shared backend's current job/manifest.json: which protein, and when the run started. */
export async function getManifest(): Promise<{ protein_id?: string, submitted_at?: string } | null> {
  try {
    return await fetchGcsJson('job/manifest.json')
  } catch {
    return null
  }
}

/** submitted_at of the shared backend's current job/manifest.json. */
export async function getManifestSubmittedAt(): Promise<string | null> {
  return (await getManifest())?.submitted_at ?? null
}

const ALL_BACKENDS: BackendId[] = [
  'af2-tpu', 'af2-gpu', 'esmfold-tpu', 'esmfold-gpu', 'boltz2-tpu', 'boltz2-gpu',
]

async function fetchGcsJson(path: string): Promise<any | null> {
  // Per-attempt timeout so one hung request can't stall the one-at-a-time poll loop.
  const resp = await iapFetch(`${GCS_BASE}/${path}?t=${Date.now()}`, { cache: 'no-store', timeoutMs: 8_000 })
  if (!resp.ok) return null
  return resp.json()
}

export interface JobStatus {
  lanes: Record<string, LaneStatusBlob>
  all_complete: boolean
}

export async function pollStatus(): Promise<JobStatus> {
  const lanes: Record<string, LaneStatusBlob> = {}

  const results = await Promise.all(
    ALL_BACKENDS.map(async (bid) => {
      const blob = await fetchGcsJson(`job/${bid}.json`)
      return { bid, blob }
    })
  )

  let anyNonIdle = false
  for (const { bid, blob } of results) {
    lanes[bid] = blob || { backend_id: bid, state: 'idle' }
    if (lanes[bid].state !== 'idle') anyNonIdle = true
  }

  const all_complete = anyNonIdle && ALL_BACKENDS.every(
    b => lanes[b]?.state === 'done' || lanes[b]?.state === 'failed'
  )

  return { lanes, all_complete }
}

// Names of the event objects currently in the run log, sorted, slurmctld events excluded.
export async function listEventNames(): Promise<string[]> {
  const listResp = await iapFetch(
    `${GCS_ORIGIN}/storage/v1/b/${GCS_BUCKET}/o?prefix=job/log/&delimiter=/&t=${Date.now()}`,
    { cache: 'no-store', timeoutMs: 8_000 }
  )
  if (!listResp.ok) return []
  const listData = await listResp.json()
  const allItems: { name: string }[] = listData.items || []
  return allItems.map(i => i.name).filter(n => !n.includes('slurmctld')).sort((a, b) => a.localeCompare(b))
}

// Downloads only the event objects whose names aren't in `seen`. Re-downloading every object on
// every poll made a poll outlast the 2 s interval once the log held a run's worth of events.
export async function pollEvents(seen: ReadonlySet<string> = new Set()): Promise<SlurmEvent[]> {
  const names = (await listEventNames()).filter(n => !seen.has(n))
  const events: SlurmEvent[] = await Promise.all(
    names.map(async (name) => {
      const data = await fetchGcsJson(name)
      return data ? ({ ...data, _name: name } as SlurmEvent) : null
    })
  ).then(results => results.filter(Boolean) as SlurmEvent[])

  return events
}

export interface TpuStatus {
  esmfold: boolean
  boltz2: boolean
  status: 'ready' | 'loading' | 'offline'
  ts: string
}

export async function pollTpuStatus(): Promise<TpuStatus | null> {
  return fetchGcsJson('tpu-status.json')
}

export function blobToLaneStatus(blob: LaneStatusBlob, backendId: BackendId): Partial<LaneStatus> {
  return {
    backendId,
    state: blob.state as LaneStatus['state'],
    startedAt: blob.started_at ? new Date(blob.started_at).getTime() : null,
    completedAt: blob.completed_at ? new Date(blob.completed_at).getTime() : null,
    elapsedMs: blob.elapsed_ms || 0,
    costAccumulated: blob.cost_accumulated || 0,
    result: blob.result ? {
      pdb: '',
      plddt_mean: 0,
      solve_time_ms: blob.result.solve_time_ms,
      device_kind: blob.result.silicon === 'tpu' ? 'TPU v6e' : 'GPU',
      num_devices: 1,
      seq_len: blob.result.seq_len,
      model: blob.result.model,
    } : null,
    error: blob.error || null,
  }
}
