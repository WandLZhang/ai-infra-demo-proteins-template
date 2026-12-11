import React, { useState, useCallback, useRef, useEffect } from 'react'
import './hud.css'

import InfraMap, { type ZoneInfo } from './components/InfraMap'
import type { MarkerState } from './components/ZoneMarker'
import SideLadder from './components/SideLadder'
import InfoButton from './components/InfoButton'
import ProteinViewer from './components/ProteinViewer'
import type { Protein, ModelId, BackendId, LaneStatus, PredictResponse } from './types'
import { BACKENDS } from './backends'
import { submitRun, pollStatus, pollEvents, listEventNames, pollTpuStatus, wakeStateServer, getManifest, type TpuStatus, type SlurmEvent } from './api'
import {
  IAP_CLICK_TO_REFRESH_MESSAGE,
  IAP_REFRESHING_MESSAGE,
  IAP_RELOAD_MESSAGE,
  subscribeIapSessionState,
  triggerManualIapRefresh,
  type IapSessionState,
} from './iapSession'
import { theme, accentAlpha, useConfig } from './config'
import SetupWizard from './components/SetupWizard'
import { STORY_NODES_FOR_BACKEND, consoleUrlForEvent, nodeLabel, showNodeNames } from './storyNodes'

const PROTEINS: Protein[] = [
  { id: 'brca1', name: 'BRCA1 BRCT', sequence: 'NAMEESVSREKPELTASTERVNKRMS...', uniprotId: 'P38398', description: 'Breast cancer tumor suppressor — DNA repair', residueCount: 260 },
  { id: 'p53', name: 'p53 DBD', sequence: 'SSSVPSQKTYQGSYGFRLGFLHSG...', uniprotId: 'P04637', description: 'Tumor suppressor — guardian of the genome', residueCount: 139 },
  { id: 'ace2', name: 'ACE2 PD', sequence: 'QSTIEEQAKTFLDKFNHEAEDLF...', uniprotId: 'Q9BYF1', description: 'SARS-CoV-2 receptor — COVID-19 entry point', residueCount: 597 },
  { id: 'hemoglobin', name: 'Hemoglobin α', sequence: 'MVLSPADKTNVKAAWGKVGAHAG...', uniprotId: 'P69905', description: 'Oxygen transport — sickle cell disease target', residueCount: 142 },
  { id: 'insulin', name: 'Insulin receptor', sequence: 'LRELGQGSFGMVYEGNARDIIK...', uniprotId: 'P06213', description: 'Diabetes — receptor tyrosine kinase', residueCount: 144 },
  { id: 'cftr', name: 'CFTR NBD1', sequence: 'NLTTTEVVMENVTAFWEEGFGEL...', uniprotId: 'P13569', description: 'Cystic fibrosis transmembrane regulator', residueCount: 251 },
]

const urlParams = new URLSearchParams(window.location.search)
// ?follow=1 follows runs started outside this tab. Off by default: the map opens on the home campus, as every
// demo does, and the presenter's Enter on the login node submits the run.
const FOLLOW = urlParams.get('follow') === '1'
// A link with ?run=<the run's submitted_at>, opened after the run has started, attaches the map to it at once
// instead of waiting on home for the next run.
const RUN_LINK = urlParams.get('run')

// UX phases: zoomed on the home building (config.home.buildingName) → terminal → submit → zoom out → catalog → catalog2 → results
type Phase = 'home' | 'dispatching' | 'running' | 'catalog' | 'catalog2' | 'catalog3' | 'catalog4' | 'md1' | 'md2' | 'md3' | 'pd1' | 'pd2' | 'img' | 'tpu1' | 'tpu2' | 'tpu3' | 'models1' | 'models2' | 'models3' | 'pse' | 'done'

// Enter / ArrowRight advance along SLIDE_ORDER and ArrowLeft walks it back, so the two directions
// can't drift apart. The summit cut presents 10 slides after home; 'models1' is the last manual slide.
const SLIDE_ORDER: Phase[] = [
  'running', 'catalog', 'pd1', 'img', 'catalog2', 'catalog4', 'md1', 'tpu1', 'tpu3', 'models1',
]

function initLaneStatus(backendId: BackendId): LaneStatus {
  const b = BACKENDS.find(b => b.id === backendId)!
  return { backendId, state: 'idle', startedAt: null, completedAt: null, elapsedMs: 0, costAccumulated: 0, result: null, error: null, talkTrackSlide: b.talkTrackSlide, talkTrackLabel: b.talkTrackLabel }
}

// The terminal has to read in a split-view window, so each event gets one short line built from its own fields,
// and the steps between allocation and the result get none. An event this doesn't know prints its message.
function secsLabel(ms: number): string {
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 20_000 ? 1 : 0)} s`
  const s = Math.round(ms / 1000)
  return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`
}
function terminalLine(ev: SlurmEvent & Record<string, any>): string | null {
  const b: string = ev.backend || ''
  const ms = ev.elapsed_ms, cost = ev.cost
  if (ev.type === 'loading' || ev.type === 'inferring') return null
  if (ev.type === 'sched_allocate' && ev.partition && ev.region) return `sched: ${ev.partition} node in ${ev.region}`
  if (ev.type === 'allocate' && ev.zone) return `${b} → ${ev.zone}`
  if (ev.type === 'done' && typeof ms === 'number' && typeof cost === 'number') return `${b} done · ${secsLabel(ms)} · $${cost.toFixed(4)}`
  return ev.msg
}


export default function App() {
  const { config } = useConfig()
  const [wizardOpen, setWizardOpen] = useState(false)
  const [lanes, setLanes] = useState<Record<BackendId, LaneStatus>>(
    Object.fromEntries(BACKENDS.map(b => [b.id, initLaneStatus(b.id)])) as Record<BackendId, LaneStatus>
  )
  const [phase, setPhase] = useState<Phase>('home')
  const [currentProtein, setCurrentProtein] = useState<Protein>(PROTEINS[0])
  const [proteinMenuOpen, setProteinMenuOpen] = useState(false)
  const [selectedZone, setSelectedZone] = useState<ZoneInfo | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [dispatchLines, setDispatchLines] = useState<string[]>([])
  // Shown on the home terminal. The dispatch lines only render off home, so a failed submit
  // written there was invisible and the presenter saw nothing happen.
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [iapState, setIapState] = useState<IapSessionState>('ok')
  const iapExpired = iapState !== 'ok'
  const [infoOpen, setInfoOpen] = useState(false)
  const lineQueue = useRef<import('./api').SlurmEvent[]>([])
  const dripRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const [zoneStates, setZoneStates] = useState<Record<string, MarkerState>>({})
  const [vmStates, setVmStates] = useState<Record<string, { name: string, zone: string, state: string, href: string, partition?: string }>>({})
  const [tpuStatus, setTpuStatus] = useState<TpuStatus | null>(null)

  const isMd = phase === 'md1' || phase === 'md2' || phase === 'md3'
  const isPd1 = phase === 'pd1'  // pd1 stays zoomed on us-central1 with Hyperdisk hub
  const isTpu = phase === 'tpu1' || phase === 'tpu2' || phase === 'tpu3'
  // The protein panel shows on the science slides and on the models3 ecosystem close.
  const isModels = phase === 'models1' || phase === 'models2' || phase === 'models3'
  const sideLadderHighlight: BackendId[] =
    phase === 'tpu2' ? ['af2-tpu', 'esmfold-tpu', 'boltz2-tpu'] :
    phase === 'tpu3' ? ['esmfold-tpu', 'esmfold-gpu'] :
    []
  // The ladder's TPU-vs-GPU cost ratio waits for the TPU slides, where the talk makes that comparison (summit 20e5eb5).
  const showCostRatio = SLIDE_ORDER.indexOf(phase) >= SLIDE_ORDER.indexOf('tpu1')
  const mapCenter = phase === 'home'
    ? config.home.cameraLatLng  // camera offset S+E of the home marker so the spinner sits above the terminal
    : isMd || isPd1
      ? { lat: 41.2588, lng: -95.8519 }    // us-central1 (Council Bluffs, IA)
      : isTpu
        ? { lat: 39.9623, lng: -83.0007 }  // us-east5 (Columbus, OH) — TPU east
        : { lat: 39.5, lng: -98.35 }
  const mapZoom = phase === 'home' ? (config.home.zoom ?? 12) : isMd || isPd1 || isTpu ? 6 : 5
  const mdLayer: 'storage' | 'compute' | 'topology' | null =
    phase === 'md1' ? 'storage' :
    phase === 'md2' ? 'compute' :
    phase === 'md3' ? 'topology' : null
  const showHyperdiskHub = phase === 'pd1'
  const showPartitionChips = phase === 'pd2'
  const showSliceViz = phase === 'img'

  // GCS names of event objects already queued for this run, or belonging to an earlier run.
  const seenEvents = useRef<Set<string>>(new Set())
  // Bumped by every startPolling. A poll that began under an older run drops its results.
  const pollGen = useRef(0)
  // True once this tab has seen a lane in a live state during the current run. The first poll lands
  // before predict.sh clears the previous run's blobs, which all read done or failed, so stopping on
  // all_complete alone ended polling about 2 s into every run and froze the terminal and ladder.
  const sawRunActive = useRef(false)
  // One poll at a time. A poll fetches every event object and takes longer than the 2 s interval, so
  // overlapping polls stacked up and could both ingest the same new events, printing lines twice.
  const pollBusy = useRef(false)
  const terminalRef = useRef<HTMLDivElement>(null)
  const terminalDone = useRef(false)
  // True while this tab's own submit is in flight, so the follower doesn't take the same run twice.
  const submitting = useRef(false)
  // True once this tab has submitted or attached to a run, so stepping back to home never re-submits.
  const everRan = useRef(false)

  const consoleUrl = consoleUrlForEvent

  const startPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current)
    if (dripRef.current) clearTimeout(dripRef.current)
    lineQueue.current = []
    terminalDone.current = false
    sawRunActive.current = false
    pollBusy.current = false
    const drainNext = () => {
      if (lineQueue.current.length === 0) {
        dripRef.current = setTimeout(drainNext, 500) as any
        return
      }
      const ev = lineQueue.current.shift()! as any

      // ── Terminal: one short line per event, or none ──
      if (!terminalDone.current && ev.type !== 'node_up') {
        if (ev.type === 'complete') {
          terminalDone.current = true
        } else {
          const line = terminalLine(ev)
          if (line) setDispatchLines(prev => [...prev, showNodeNames(line)])
        }
      }

      // ── Side ladder: update lane state from structured fields ──
      const bid = ev.backend as BackendId | undefined
      if (bid && BACKENDS.some(b => b.id === bid)) {
        switch (ev.type) {
          case 'dispatch':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'queued' } }))
            break
          case 'sched_allocate':
          case 'allocate':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'allocating' } }))
            break
          case 'loading':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'loading' } }))
            break
          case 'inferring':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'inferring' } }))
            break
          case 'done':
            setLanes(prev => ({
              ...prev,
              [bid]: {
                ...prev[bid],
                state: 'done',
                elapsedMs: ev.elapsed_ms || prev[bid].elapsedMs,
                costAccumulated: ev.cost || prev[bid].costAccumulated,
                completedAt: new Date(ev.ts).getTime(),
              },
            }))
            break
          case 'failed':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'failed', error: ev.error || 'unknown' } }))
            break
          case 'requeue':
            setLanes(prev => ({ ...prev, [bid]: { ...prev[bid], state: 'queued' } }))
            break
        }
      }

      // ── Map markers: update zone state + VM entries from structured fields ──
      const region = ev.region as string | undefined
      if (region) {
        switch (ev.type) {
          case 'sched_allocate':
            if (ev.vm) {
              setZoneStates(prev => ({ ...prev, [region]: prev[region] === 'active' || prev[region] === 'done' ? prev[region] : 'provisioning' }))
              setVmStates(prev => {
                const existing = prev[ev.vm!]
                if (existing && (existing.state === 'active' || existing.state === 'done')) return prev
                return { ...prev, [ev.vm!]: { name: nodeLabel(ev.vm!), zone: region, state: 'provisioning', href: existing?.href || consoleUrl(ev), partition: ev.partition || existing?.partition } }
              })
            }
            break
          case 'allocate':
            if (ev.vm) {
              setZoneStates(prev => ({ ...prev, [region]: 'active' }))
              setVmStates(prev => ({ ...prev, [ev.vm!]: { name: nodeLabel(ev.vm!), zone: region, state: 'active', href: consoleUrl(ev), partition: ev.partition || prev[ev.vm!]?.partition } }))
            }
            if (bid && STORY_NODES_FOR_BACKEND[bid]) {
              for (const story of STORY_NODES_FOR_BACKEND[bid]!) {
                setZoneStates(prev => ({ ...prev, [story.zone]: 'active' }))
                setVmStates(prev => ({ ...prev, [story.key]: { name: story.name, zone: story.zone, state: 'active', href: story.href, partition: story.partition } }))
              }
            }
            break
          case 'done':
            if (ev.vm) {
              setVmStates(prev => prev[ev.vm!] ? { ...prev, [ev.vm!]: { ...prev[ev.vm!], state: 'done' } } : prev)
            }
            if (bid && STORY_NODES_FOR_BACKEND[bid]) {
              for (const story of STORY_NODES_FOR_BACKEND[bid]!) {
                setVmStates(prev => prev[story.key] ? { ...prev, [story.key]: { ...prev[story.key], state: 'done' } } : { ...prev, [story.key]: { name: story.name, zone: story.zone, state: 'done', href: story.href, partition: story.partition } })
                setZoneStates(prev => ({ ...prev, [story.zone]: prev[story.zone] === 'active' ? 'active' : 'done' }))
              }
            }
            break
          case 'failed':
            if (ev.vm) {
              setVmStates(prev => prev[ev.vm!] ? { ...prev, [ev.vm!]: { ...prev[ev.vm!], state: 'failed' } } : prev)
              setZoneStates(prev => ({ ...prev, [region]: prev[region] === 'active' || prev[region] === 'done' ? prev[region] : 'failed' }))
            }
            if (bid && STORY_NODES_FOR_BACKEND[bid]) {
              for (const story of STORY_NODES_FOR_BACKEND[bid]!) {
                setVmStates(prev => prev[story.key] ? { ...prev, [story.key]: { ...prev[story.key], state: 'failed' } } : prev)
              }
            }
            break
          case 'spot_fail':
            setZoneStates(prev => ({ ...prev, [region]: prev[region] === 'active' || prev[region] === 'done' ? prev[region] : 'failed' }))
            setVmStates(prev => {
              const updated = { ...prev }
              let found = false
              for (const [key, vm] of Object.entries(updated)) {
                if (vm.zone === region && vm.state === 'provisioning') {
                  updated[key] = { ...vm, state: 'failed' }
                  found = true
                }
              }
              if (!found && ev.nodeset) {
                updated[`spot-${ev.nodeset}`] = { name: ev.nodeset!, zone: region, state: 'failed', href: '' }
              }
              return updated
            })
            break
        }
      }

      // Peek at next item's timestamp to calculate delay (cap at 3s for replay)
      let delay = 600
      if (lineQueue.current.length > 0) {
        const next = lineQueue.current[0] as any
        if (ev.ts && next.ts) {
          const gap = new Date(next.ts).getTime() - new Date(ev.ts).getTime()
          delay = Math.min(3000, Math.max(100, gap))
        }
      }
      dripRef.current = setTimeout(drainNext, delay) as any
    }
    dripRef.current = setTimeout(drainNext, 500) as any
    const gen = ++pollGen.current
    pollRef.current = setInterval(async () => {
      if (pollBusy.current) return
      pollBusy.current = true
      try {
        const [status, events] = await Promise.all([
          pollStatus(),
          pollEvents(seenEvents.current),
        ])
        // A newer run started while this poll was in flight: its refs aren't ours to touch.
        if (gen !== pollGen.current) return

        // Queue each event object once, keyed by its GCS name. A running count broke two ways: a
        // transient fetch failure shortened the list and replayed the whole log, and a late write
        // that sorted into the middle was skipped. Names already seen at submit are the previous
        // run's, so the first poll, which lands before predict.sh wipes the log, replays none.
        const fresh = events.filter(e => e._name && !seenEvents.current.has(e._name))
        for (const e of fresh) seenEvents.current.add(e._name!)
        const visible = fresh.filter(e => e.type !== 'node_up' && e.type !== 'slurmctld')
        if (visible.length > 0) lineQueue.current.push(...visible)

        if (Object.values(status.lanes).some(b => b.state !== 'done' && b.state !== 'failed' && b.state !== 'idle')) {
          sawRunActive.current = true
        }

        // Update the side ladder directly from the GCS lane blobs (authoritative, not drip-delayed),
        // but only once this run is live. Until predict.sh resets them, the blobs still hold the
        // previous run's finished lanes and costs.
        if (sawRunActive.current) {
          for (const [bid, blob] of Object.entries(status.lanes)) {
            const backendId = bid as BackendId
            if (!BACKENDS.some(b => b.id === backendId)) continue
            const s = blob.state as LaneStatus['state']
            if (s === 'done' || s === 'failed') {
              setLanes(prev => {
                if (prev[backendId]?.state === s) return prev
                return { ...prev, [backendId]: { ...prev[backendId], state: s, elapsedMs: blob.elapsed_ms || 0, costAccumulated: blob.cost_accumulated || 0, completedAt: blob.completed_at ? new Date(blob.completed_at).getTime() : null } }
              })
            }
          }
        }

        if (status.all_complete && sawRunActive.current) {
          if (pollRef.current) clearInterval(pollRef.current)
          pollRef.current = null
        }
      } catch (err) {
        console.error('Poll error:', err)
      } finally {
        if (gen === pollGen.current) pollBusy.current = false
      }
    }, 2000)
  }, [])

  useEffect(() => {
    // A blocked fetch rejects. Catch it so the badge stays on its last value instead of
    // throwing an unhandled rejection every 10 s into the console the presenter debugs from.
    const refreshTpu = () => pollTpuStatus()
      .then(s => { if (s) setTpuStatus(s) })
      .catch(err => console.warn('TPU status poll failed:', err))
    const tpuPoll = setInterval(refreshTpu, 10000)
    refreshTpu()
    const unsubIap = subscribeIapSessionState(setIapState)
    return () => {
      unsubIap()
      clearInterval(tpuPoll)
      if (pollRef.current) clearInterval(pollRef.current)
      if (dripRef.current) clearTimeout(dripRef.current)
    }
  }, [])

  // Align the home terminal horizontally with the home marker box (or 30vw offline fallback) and cap its width
  // short of both the side ladder and the open (i) popover so larger home scaling stays clear on laptop screens.
  const [homeTermGeom, setHomeTermGeom] = useState<{ left: number; maxWidth: number } | null>(null)
  useEffect(() => {
    if (phase !== 'home') return
    const measure = () => {
      const markerBox = document.querySelector('[data-marker="home"] .marker-text-box')
      const rightObstacles = [
        ...document.querySelectorAll('.sideLadderItem'),
        ...document.querySelectorAll('[data-info-popover="open"]'),
      ]
      if (rightObstacles.length === 0) return
      const left = markerBox
        ? Math.round(markerBox.getBoundingClientRect().left)
        : Math.round(window.innerWidth * 0.30)
      const rightEdge = Math.min(...rightObstacles.map(el => el.getBoundingClientRect().left))
      const maxWidth = Math.max(240, Math.round(rightEdge - 16 - left))
      setHomeTermGeom(prev => prev && prev.left === left && prev.maxWidth === maxWidth ? prev : { left, maxWidth })
    }
    measure()
    const id = setInterval(measure, 250)
    window.addEventListener('resize', measure)
    return () => {
      clearInterval(id)
      window.removeEventListener('resize', measure)
    }
  }, [phase, infoOpen])

  // While the home slide waits for Enter, keep the state server warm: a call on load, then one every
  // 5 minutes, inside Cloud Run's 15-minute idle window. Failures only warn; the submit still works.
  useEffect(() => {
    if (phase !== 'home') return
    const wake = () => wakeStateServer().catch(err => console.warn('State server wake failed:', err))
    wake()
    const wakeTimer = setInterval(wake, 5 * 60 * 1000)
    return () => clearInterval(wakeTimer)
  }, [phase])

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight
    }
  }, [dispatchLines, iapExpired])

  // A run started elsewhere: fast-science's launch on the Cloud Workstation POSTs the same /api/submit that
  // Enter does. The page leaves home for running as if Enter had been pressed. `stale` holds the event names
  // listed before the new manifest appeared, which are the last run's.
  const followRun = useCallback((stale: string[], proteinId?: string) => {
    everRan.current = true
    seenEvents.current = new Set(stale)
    const p = PROTEINS.find(x => x.id === proteinId)
    if (p) setCurrentProtein(p)
    setSubmitError(null)
    setDispatchLines([])
    setLanes(Object.fromEntries(BACKENDS.map(b => [b.id, initLaneStatus(b.id)])) as Record<BackendId, LaneStatus>)
    setZoneStates({})
    setVmStates({})
    setPhase('running')
    startPolling()
  }, [startPolling])

  // On home, watch job/manifest.json every 2 s. predict.sh writes a new submitted_at at the start of every run.
  useEffect(() => {
    if (phase !== 'home' || !FOLLOW) return
    let baseline: string | null | undefined
    let names: string[] = []
    let busy = false
    let stopped = false
    const tick = async () => {
      if (busy || stopped || submitting.current) return
      busy = true
      try {
        const [list, m] = await Promise.all([listEventNames().catch(() => null), getManifest()])
        if (stopped || submitting.current) return
        const at = m?.submitted_at ?? null
        if (baseline === undefined) baseline = at
        else if (at && at !== baseline) {
          stopped = true
          followRun(names, m?.protein_id)
          return
        }
        if (list) names = list
      } catch (err) {
        console.warn('Follow poll failed:', err)
      } finally {
        busy = false
      }
    }
    tick()
    const id = setInterval(tick, 2000)
    return () => { stopped = true; clearInterval(id) }
  }, [phase, followRun])

  // Opened from fast-science's link: attach to the run in flight. Event objects are named
  // job/log/<epoch ns>-<who>.json, so the ones from before this run's submitted_at are the last run's.
  useEffect(() => {
    if (!RUN_LINK) return
    Promise.all([listEventNames().catch(() => [] as string[]), getManifest()]).then(([names, m]) => {
      const at = m?.submitted_at
      if (!at || at < RUN_LINK) return  // the run isn't written yet; the follower takes it when it is
      const cutoff = BigInt(Date.parse(at)) * 1_000_000n
      const stale = names.filter(n => {
        const seq = n.slice(n.lastIndexOf('/') + 1).split('-')[0]
        return seq.length > 0 && [...seq].every(c => c >= '0' && c <= '9') && BigInt(seq) < cutoff
      })
      followRun(stale, m?.protein_id)
    }).catch(err => console.warn('Run link attach failed:', err))
  }, [followRun])

  const handleSubmit = useCallback(async () => {
    setSubmitError(null)
    submitting.current = true
    try {
      // Every event object already in the log belongs to an earlier run. Mark them seen before
      // submitting. Keyed on object names rather than timestamps, so a presenter laptop with a
      // skewed clock can't drop the new run's events.
      const stale = await listEventNames().catch(() => [] as string[])
      const result = await submitRun(currentProtein.id)
      // Attaching to a run already in flight: replay its events instead of hiding them.
      seenEvents.current = new Set(result.already_running ? [] : stale)
      // already_running = the server saw an in-flight run and didn't write a
      // new trigger. Skip the local-state reset and just attach to the
      // existing run via polling. Without this skip, a second-presser's tab
      // wipes its own lanes and looks like it submitted, then "waits".
      if (!result.already_running) {
        setDispatchLines([])
        setLanes(Object.fromEntries(BACKENDS.map(b => [b.id, initLaneStatus(b.id)])) as Record<BackendId, LaneStatus>)
        setZoneStates({})
        setVmStates({})
      }
      everRan.current = true
      setPhase('running')
      startPolling()
    } catch (err) {
      console.error('Submit failed:', err)
      setSubmitError(`sbatch: error: submit failed (${err instanceof Error ? err.message : String(err)})`)
      setPhase('home')
    } finally {
      submitting.current = false
    }
  }, [currentProtein, startPolling])

  React.useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (wizardOpen) return
      if (e.key === 'Enter' || e.key === 'ArrowRight') {
        e.preventDefault()
        if (phase === 'home') {
          // Once this tab holds a run, in flight or finished, go back to it. Only a tab that never
          // attached to a run submits, and the server attaches that submit to a run already in flight.
          const hasRun = everRan.current || Object.values(lanes).some(l => l.state !== 'idle')
          if (hasRun) setPhase('running')
          else handleSubmit()
        }
        else {
          // Advance along SLIDE_ORDER; 'dispatching' sits at the same spot as 'running'.
          const i = SLIDE_ORDER.indexOf(phase === 'dispatching' ? 'running' : phase)
          if (i >= 0 && i < SLIDE_ORDER.length - 1) setPhase(SLIDE_ORDER[i + 1])
        }
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault()
        const i = SLIDE_ORDER.indexOf(phase === 'dispatching' ? 'running' : phase)
        if (phase === 'done') setPhase(SLIDE_ORDER[SLIDE_ORDER.length - 1])
        else if (i === 0) setPhase('home')
        else if (i > 0) setPhase(SLIDE_ORDER[i - 1])
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [phase, handleSubmit, lanes, wizardOpen])

  const isRunning = phase === 'dispatching' || phase === 'running'
  const isHome = phase === 'home'
  const homeTextScale = (config.home as { homeTextScale?: number }).homeTextScale ?? 1.75

  return (
    <div style={{ width: '100vw', height: '100vh', background: '#202124', overflow: 'hidden', position: 'relative' }}>
      {/* Fullscreen map — zoom driven by phase */}
      <InfraMap
        lanes={lanes}
        zoneStates={zoneStates}
        vmStates={vmStates}
        onZoneClick={setSelectedZone}
        center={mapCenter}
        zoom={mapZoom}
        homePosition={config.home.markerLatLng}
        highlightUS={phase === 'catalog2' || phase === 'catalog3' || phase === 'catalog4'}
        showSpokes={phase === 'catalog2' || phase === 'catalog3' || phase === 'catalog4'}
        showHalos={phase === 'catalog3' || phase === 'catalog4'}
        mdLayer={mdLayer}
        showHyperdiskHub={showHyperdiskHub}
        showPartitionChips={showPartitionChips}
        showSliceViz={showSliceViz}
        showMemberSites={isHome}
        homeLabelScale={isHome ? homeTextScale : 1.12}
        siteLabelScale={1.35}
        regionLabelScale={1.2}
      />

      {/* Top-right: TPU status badge */}
      <div style={{
        // On the models slides the protein column fills the right --results-w, so the badge moves left of it.
        position: 'fixed', bottom: 15, right: isModels ? 'calc(var(--results-w) + 15px)' : 15, zIndex: 25,
        display: 'flex', alignItems: 'center', gap: 6,
        background: 'rgba(255,255,255,0.97)', border: '1px solid #dadce0',
        boxShadow: '0 1px 2px rgba(60,64,67,0.3), 0 1px 3px 1px rgba(60,64,67,0.15)',
        borderRadius: 16, padding: '5px 12px',
        fontFamily: 'var(--font-display)', fontSize: 12, fontWeight: 500, color: '#3c4043',
      }}>
        <div style={{
          width: 7, height: 7, borderRadius: '50%',
          background: tpuStatus?.status === 'ready' ? '#34A853' : tpuStatus?.status === 'loading' ? '#FBBC04' : '#EA4335',
          boxShadow: tpuStatus?.status === 'ready' ? '0 0 6px #34A853' : 'none',
        }} />
        <span style={{ color: '#3c4043' }}>
          TPU XLA {tpuStatus?.status === 'ready' ? 'Ready' : tpuStatus?.status === 'loading' ? 'Loading' : 'Offline'}
        </span>
      </div>

      {/* Top-left: Hamburger menu */}
      <div style={{ position: 'fixed', top: 15, left: 15, zIndex: 25 }}>
        <button
          onClick={() => setProteinMenuOpen(!proteinMenuOpen)}
          onMouseDown={e => e.preventDefault()}
          style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#202124', padding: 8 }}
        >
          <span className="material-icons" style={{ fontSize: 28 }}>menu</span>
        </button>
      </div>

      {/* Floating menu panel */}
      {proteinMenuOpen && (
        <div onClick={() => setProteinMenuOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 28, background: 'rgba(0,0,0,0.3)' }} />
      )}
      <div style={{
        position: 'fixed', top: 60, left: 15, zIndex: 30, width: 300,
        background: 'rgba(255,255,255,0.98)',
        border: '1px solid #dadce0', borderRadius: 12,
        boxShadow: '0 1px 3px rgba(60,64,67,0.3), 0 4px 8px 3px rgba(60,64,67,0.15)',
        transform: proteinMenuOpen ? 'scale(1) translateY(0)' : 'scale(0.95) translateY(-10px)',
        opacity: proteinMenuOpen ? 1 : 0,
        pointerEvents: proteinMenuOpen ? 'auto' as const : 'none' as const,
        transition: 'all 0.25s cubic-bezier(0.16, 1, 0.3, 1)',
        transformOrigin: 'top left', overflow: 'hidden',
      }}>
        <div style={{ padding: '16px 20px 12px', borderBottom: '1px solid #e8eaed' }}>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 600, color: theme.accent, letterSpacing: '0.08em', textTransform: 'uppercase' as const }}>
            Protein Structure Prediction
          </div>
          <div style={{ fontFamily: 'var(--font-display)', fontSize: 10, color: '#5f6368', marginTop: 3 }}>{config.institution.menuSubtitle}</div>
        </div>
        <div style={{ maxHeight: 320, overflowY: 'auto' }}>
          {PROTEINS.map(p => (
            <button key={p.id} onClick={() => { setCurrentProtein(p); setProteinMenuOpen(false) }}
              style={{
                display: 'block', width: '100%', textAlign: 'left', padding: '9px 20px', border: 'none', cursor: 'pointer',
                background: currentProtein.id === p.id ? accentAlpha(0.08) : 'transparent',
                color: currentProtein.id === p.id ? theme.accent : '#3c4043',
                fontFamily: 'var(--font-display)', fontSize: 12,
                borderLeft: currentProtein.id === p.id ? `2px solid ${theme.accent}` : '2px solid transparent',
                transition: 'all 0.12s ease',
              }}
              onMouseEnter={e => { if (currentProtein.id !== p.id) (e.currentTarget as HTMLElement).style.background = 'rgba(60,64,67,0.06)' }}
              onMouseLeave={e => { if (currentProtein.id !== p.id) (e.currentTarget as HTMLElement).style.background = 'transparent' }}
            >
              <div style={{ fontWeight: 500 }}>{p.name}</div>
              <div style={{ fontSize: 9, color: '#5f6368', marginTop: 2 }}>{p.residueCount} aa · {p.uniprotId}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Terminal — top edge anchored, auto-scrolls to bottom as new lines append */}
      <div ref={terminalRef} className="terminal-box" style={{
        position: 'fixed',
        // Home: UMiami-sized box sitting cleanly below home marker and above location-paper.
        // Non-home: spans from below hamburger to above location-paper (12vw + buffer).
        top:    isHome ? '47vh' : '75px',
        // Off home the box grows with its lines up to the location paper, so an empty black block doesn't cover
        // the map in a split-view window.
        bottom: isHome ? '28vh' : 'auto',
        maxHeight: isHome ? undefined : 'calc(100vh - 75px - 12vw - 12px)',
        // The models slides are about the results, and the open panel sits where the terminal would show through.
        opacity: isModels && !iapExpired ? 0 : 1,
        pointerEvents: isModels && !iapExpired ? 'none' : 'auto',
        fontSize: isHome ? `calc(1.2vmin * ${homeTextScale})` : '1.38vmin',
        // Home aligns left with the home marker and grows to fit 50ch while staying clear of the side ladder and (i) panel.
        width: isHome
          ? (homeTermGeom ? `min(calc(50ch + 26px), ${homeTermGeom.maxWidth}px)` : '30vw')
          : 'clamp(240px, 25vw, 415px)',
        // Always anchored at left: 1vw; positioned via transform alone (no layout jiggle).
        left: '1vw',
        transform: isHome
          ? (homeTermGeom ? `translateX(calc(${homeTermGeom.left}px - 1vw))` : 'translateX(34vw)')
          : 'translateX(0)',
        // On home, respond immediately to viewport or popover changes; off home keep the two-phase slide-then-resize.
        transition: isHome
          ? 'transform 0.2s ease, width 0.2s ease, opacity 0.3s ease'
          : 'transform 0.35s cubic-bezier(0.4, 0, 0.2, 1),' +
            ' top 0.35s cubic-bezier(0.4, 0, 0.2, 1) 0.35s,' +
            ' bottom 0.35s cubic-bezier(0.4, 0, 0.2, 1) 0.35s,' +
            ' width 0.35s cubic-bezier(0.4, 0, 0.2, 1) 0.35s,' +
            ' font-size 0.35s cubic-bezier(0.4, 0, 0.2, 1) 0.35s,' +
            ' opacity 0.3s ease',
        zIndex: 20,
      }}>
        <div style={{ color: '#9aa0a6', fontSize: isHome ? `calc(1vmin * ${homeTextScale})` : '1.15vmin' }}>Last login: {new Date().toLocaleString()} on tty1</div>
        <div style={{ color: '#e8eaed' }}>{`researcher@${config.home.loginNode}:~$ `}<span style={{ color: 'var(--accent-term)' }}>sbatch predict.sh \</span></div>
        <div style={{ color: 'var(--accent-term)' }}>  --model=all --target=both --protein={currentProtein.id} \</div>
        <div style={{ color: 'var(--accent-term)' }}>  --requeue --partition=tpu,gpu</div>
        {isHome && submitError && !(iapExpired && submitError.includes(IAP_RELOAD_MESSAGE)) && (
          <div className="terminal-line" style={{ marginTop: 6, color: '#EA4335' }}>{submitError}</div>
        )}
        {isHome && (
          <div style={{ marginTop: 6, color: '#9aa0a6', fontSize: `calc(1.1vmin * ${homeTextScale})` }}>
            {submitError ? 'Press Enter to retry' : FOLLOW ? 'Waiting for a run from the workstation · Enter submits from here' : 'Press Enter to submit'}
          </div>
        )}
        {!isHome && dispatchLines.length > 0 && (
          <>
            {dispatchLines.map((line, i) => (
              <div key={i} className="terminal-line" style={{ color: '#FDD663', marginTop: i === 0 ? 6 : 0 }}>{line}</div>
            ))}
          </>
        )}
        {iapExpired && (
          <button
            type="button"
            className="terminal-line iap-session-expired"
            onClick={(e) => {
              e.stopPropagation()
              triggerManualIapRefresh().then(ok => {
                if (ok) {
                  pollTpuStatus().then(s => { if (s) setTpuStatus(s) }).catch(() => {})
                }
              })
            }}
            style={{
              display: 'block',
              marginTop: 6,
              padding: 0,
              border: 'none',
              background: 'none',
              color: '#EA4335',
              font: 'inherit',
              textAlign: 'left',
              cursor: iapState === 'refreshing' ? 'wait' : 'pointer',
              textDecoration: iapState === 'refreshing' ? 'none' : 'underline',
            }}
          >
            {iapState === 'refreshing'
              ? IAP_REFRESHING_MESSAGE
              : iapState === 'refresh-failed'
                ? IAP_RELOAD_MESSAGE
                : IAP_CLICK_TO_REFRESH_MESSAGE}
          </button>
        )}
        {phase === 'done' && lineQueue.current.length === 0 && <div className="terminal-line" style={{ color: '#e8eaed' }}>{`researcher@${config.home.loginNode}:~$ ▌`}</div>}
      </div>

      {/* Side ladder — always visible, fills with values as backends complete */}
      <SideLadder lanes={lanes} onSelect={() => {}} highlightBackends={sideLadderHighlight} showCostRatio={showCostRatio} />
      <ProteinViewer visible={isModels} />

      {/* Location paper — key only changes on home↔cloud transitions, so the protein "comes in"
          on slide 1 → slide 2 and stays put through subsequent slide navigation */}
      <div className="location-paper" key={phase === 'home' ? 'loc-home' : 'loc-cloud'}>
        <div className="location-paper-region">
          {phase === 'home' ? config.institution.fullName.toUpperCase() : (selectedZone?.label || `${config.institution.shortName.toUpperCase()} — MULTI-REGION BURST`)}
        </div>
        <div className="location-paper-name">
          {phase === 'home' ? config.home.buildingName : currentProtein.name}
        </div>
        <div className="location-paper-coords" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {phase === 'home'
            ? <span>{`Lat: ${config.home.markerLatLng.lat}, Lng: ${config.home.markerLatLng.lng}`}</span>
            // During the run: what the protein does, in plain words, under its name.
            : <span className="location-paper-desc">{currentProtein.description.replace(' — ', ' · ')}</span>}
          <SetupWizard visible={phase === 'home'} onOpenChange={setWizardOpen} />
        </div>
      </div>

      {/* Info button — top right, same style as hamburger menu */}
      <div style={{ position: 'fixed', top: 15, right: 15, zIndex: 25 }}>
      <InfoButton
        variant={isModels ? 'hero' : 'popover'}
        open={infoOpen}
        onToggle={() => setInfoOpen(!infoOpen)}
        title={
          phase === 'home' ? 'AI Infrastructure Initiative' :
          phase === 'dispatching' ? 'Multi-Region Burst' :
          phase === 'running' ? 'Multi-Region Burst' :
          phase === 'catalog' ? 'Research Applications Catalog' :
          phase === 'pd1' ? 'Independent GPU Jobs' :
          phase === 'img' ? 'Independent GPU Jobs: Fractional & Serverless' :
          phase === 'catalog2' ? 'Data-Anchored Burst: Storage' :
          phase === 'catalog4' ? 'Data-Anchored Burst: vs AWS & Azure' :
          phase === 'md1' ? 'Tightly-Coupled Simulation' :
          phase === 'tpu1' ? 'TPUs' :
          phase === 'tpu3' ? 'PyTorch on TPU: ESMFold in 5 Lines' :
          phase === 'models1' ? 'AI Models Only Google Has' :
          'Results'
        }
        sections={
          phase === 'home' ? [
            { body: 'Google designs its own silicon, network transport, and datacenter hardware — attributes that make bursting to Google [worth a closer look](https://www.gartner.com/doc/reprints?id=1-2NMT0142&ct=260630&st=sb).\n\nOn screen is an on-prem Slurm login node: press Enter and `sbatch predict.sh --model=all --target=both --protein=brca1 --requeue --partition=tpu,gpu` bursts six inference jobs across both TPU and GPU partitions to whichever cloud regions have capacity.' },
          ] :
          phase === 'dispatching' || phase === 'running' ? [
            { body: '[Managed AD](https://cloud.google.com/managed-microsoft-ad/docs/overview) bridges researchers\' on-prem UID/GID into the cloud, so they log in with the same identity they use today. It\'s one Slurm, one identity, one `/data` — researchers submit `sbatch` exactly as they do on-prem, and Cloud Storage FUSE mounts the same paths.\n\nAnd capacity takes care of itself: if a zone can\'t grab a node, Slurm\'s `--requeue` waits and retries in the next region — you\'ll see the jobs move across west, central, and east regions on their own.' },
          ] :
          phase === 'catalog' ? [
            { body: 'Every research institution runs hundreds of software titles across its clusters. We sort them into three workload shapes, ordered from quickest cloud win to deepest HPC:\n\n- **Independent GPU Jobs**\n- **Data-Anchored Burst**\n- **Tightly-Coupled Simulation**' },
          ] :
          phase === 'pd1' ? [
            { body: 'Single-node, single-GPU jobs that fan out embarrassingly parallel — the live demo runs this shape: AlphaFold, ESMFold, and Boltz-2, each on a single GPU or TPU.\n\n- [**Hyperdisk ML**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/persistent-volumes/hyperdisk-ml) serves weights from one volume to **2,500 instances at 1.2 TiB/s**.\n- [**BoltVMs**](https://cloud.google.com/kubernetes-engine/docs/concepts/fast-starting-nodes) cut H100 cold-start from **15 minutes to 2**.\n- [**Image Streaming**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/image-streaming) starts a workload in seconds even on a 60 GB container.\n- [**Pod Snapshots**](https://docs.cloud.google.com/kubernetes-engine/docs/how-to/pod-snapshots) restore a 70B model **80% faster** than a cold AWS EKS/AKS pod.\n- A single [**GKE**](https://cloud.google.com/blog/products/containers-kubernetes/whats-new-in-gke-at-next26) control plane manages **a million chips** across 256,000 nodes.' },
          ] :
          phase === 'img' ? [
            { body: 'Not every model needs a full GPU node. [Fractional GPUs](https://docs.cloud.google.com/compute/docs/accelerator-optimized-machines#g4-series) carve up an NVIDIA RTX PRO 6000 Blackwell into **1/8, 1/4, or 1/2 slices via vGPU**.\n\n[Serverless Cloud Run with GPUs](https://cloud.google.com/run/docs/configuring/services/gpu) serves a fine-tuned model as a managed endpoint. **L4 (24 GB) or RTX PRO 6000 Blackwell (96 GB), 5-second cold start, scale-to-zero, per-second billing**. AWS Lambda has no GPU support. AWS App Runner has no GPU support. [Azure Container Apps Serverless GPU](https://learn.microsoft.com/en-us/azure/container-apps/gpu-serverless-overview) caps at A100 80 GB.' },
          ] :
          phase === 'catalog2' ? [
            { body: 'Input datasets are large — hundreds of GB per session — but static per experiment, which makes this an ideal burst profile.\n\nOnly Google has multi-region buckets: compute nodes in every burst region mount the same `/data/` paths via [Cloud Storage FUSE](https://cloud.google.com/storage/docs/cloud-storage-fuse/overview) — one shared namespace everywhere, read anywhere and write results back.' },
          ] :
          phase === 'catalog4' ? [
            { body: '**AWS S3** and **Azure Blob** have no multi-region buckets — and no equivalent to [Rapid Cache](https://docs.cloud.google.com/storage/docs/rapid/rapid-cache) or [Rapid Bucket](https://docs.cloud.google.com/storage/docs/rapid/rapid-bucket) at any tier. Our storage is uniquely suited in the market for AI infrastructure workloads.' },
          ] :
          phase === 'md1' ? [
            { body: 'Tightly-coupled MPI simulation — molecular dynamics, CFD, and finite-element multiphysics. Multi-node, latency-sensitive, anchored in one region.\n\nThe hot scratch tier is [Managed Lustre](https://docs.cloud.google.com/managed-lustre/docs/overview) with full POSIX at **10 TB/s** — 5 to 20× faster than AWS FSx for Lustre or Azure Managed Lustre. And Google keeps these runs alive:\n\n- [**Cluster Director**](https://docs.cloud.google.com/cluster-director/docs/orchestration) — topology-aware Slurm that colocates ranks on the same rack.\n- [**Node Health Prediction**](https://docs.cloud.google.com/ai-hypercomputer/docs/workloads/enable-node-health-prediction) — drains a degrading node up to 5 hours before it fails.\n- [**Optical Circuit Switching**](https://cloud.google.com/blog/products/networking/introducing-virgo-megascale-data-center-fabric) — reroutes around a dead chip mid-job, no restart.' },
          ] :
          phase === 'tpu1' ? [
            { body: 'About 90% of [gen-AI unicorns run on Google Cloud](https://cloud.google.com/ai-infrastructure) — and organizations that run AI at scale use TPU:\n\n- [**Anthropic**](https://www.anthropic.com/news/expanding-our-use-of-google-cloud-tpus-and-services) — up to 1 million TPU chips for Claude.\n- [**OpenAI**](https://www.networkworld.com/article/4015386/openai-tests-google-tpus-amid-rising-inference-cost-concerns.html) — production ChatGPT inference on TPU, ~20–40% cheaper than equivalent GPU inference.\n- [**Apple**](https://machinelearning.apple.com/research/introducing-apple-foundation-models) — trained Apple Foundation Models on 8,192 TPUv4 chips at 52% MFU.\n- [**Meta**](https://siliconangle.com/2026/02/26/google-meta-reportedly-strike-new-multibillion-dollar-ai-chip-deal/) — multi-billion-dollar TPU lease (Feb 2026) for Llama training.\n- [**Recursion**](https://cloud.google.com/customers/recursion) — drug discovery on TPU at scale.\n\nThe economics are structural: TPU TCO is **30–41% below** NVIDIA GB200/GB300 ([SemiAnalysis](https://newsletter.semianalysis.com/p/tpuv7-google-takes-a-swing-at-the)), at higher utilization (40% vs 30% MFU), on **42% less power** per rack.' },
          ] :
          phase === 'tpu3' ? [
            { body: 'Researchers are familiar with PyTorch; historically TPU required JAX. [TorchTPU](https://developers.googleblog.com/torchtpu-running-pytorch-natively-on-tpus-at-google-scale/) runs PyTorch natively on TPU, and runs 70% of Hugging Face models with zero code changes. In this demo, the diff between our [GPU backend](https://github.com/WandLZhang/ai-infra-demo-proteins/blob/main/backends/esmfold-gpu/predict.py) and [TPU backend](https://github.com/WandLZhang/ai-infra-demo-proteins/blob/main/backends/esmfold-tpu/predict.py) for ESMFold is just **five lines**:\n\n```python\nimport torch\nimport torch_xla                              # NEW\ntorch_xla.experimental.eager_mode(True)       # NEW\nimport torch_xla.core.xla_model as xm         # NEW\n\ndevice = xm.xla_device()                      # CHANGED (was "cuda")\nmodel = EsmForProteinFolding.from_pretrained(_MODEL_ID).to(device)\nwith torch.no_grad():\n    output = model(**inputs)\nxm.mark_step()                                # NEW\n```' },
          ] :
          phase === 'models1' ? [
            { body: 'In the [Nature Index 2026 corporate research rankings](https://www.nature.com/nature-index/research-leaders/2026/institution/corporate/all/global), **Alphabet is #5 globally**, ahead of every other tech company. **Microsoft is #26. Amazon is #55.** Google publishes **300+ health publications a year, 15+ in JAMA, 50+ in Nature**.\n\n**Science model catalog:**\n\n- [**AlphaFold**](https://deepmind.google/technologies/alphafold/) — Nobel Prize in Chemistry 2024 (John Jumper). [Used by 3 million researchers across 190+ countries as of Q1 2026](https://deepmind.google/blog/alphafold-five-years-of-impact/), the most-cited tool in life-science AI history.\n- [**AlphaGenome**](https://deepmind.google/science/alphagenome/) — predicts 5,930 human genome tracks across diverse cell types and 11 output modalities. Cracks the 98% of non-coding DNA that no prior model could meaningfully interpret.\n- [**AI Co-Scientist**](https://research.google/blog/accelerating-scientific-breakthroughs-with-an-ai-co-scientist/) — proposed the same antimicrobial-resistance hypothesis Prof. José Penadés\' Imperial College lab had reached through a decade of bench work — in hours, not years, which Stanford\'s Gary Peltz, who used it to identify the cancer drug Vorinostat as a liver-fibrosis candidate, [called *"consulting the oracle of Delphi"*](https://www.technologyreview.com/2026/05/22/1137813/google-i-o-showed-how-the-path-for-ai-science-is-shifting/) ([*Cell*, Sep 2025](https://www.cell.com/cell/fulltext/S0092-8674(25)00973-0); [*Advanced Science*, Sep 2025](https://advanced.onlinelibrary.wiley.com/doi/10.1002/advs.202508751)).\n- [**ERA (Empirical Research Assistance)**](https://blog.google/innovation-and-ai/technology/research/gemini-for-science-io-2026/) — beat the CDC\'s own COVID-19 hospitalization forecasting ensemble in head-to-head benchmarks ([*Nature*, May 2026](https://www.nature.com/articles/s41586-026-10658-6)).\n- [**AlphaEvolve**](https://deepmind.google/blog/alphaevolve-a-gemini-powered-coding-agent-for-designing-advanced-algorithms/) — agentic research engine that generates and scores thousands of algorithm variations in parallel. Manufacturing companies are using it in production to accelerate supply-chain decisions across global networks.\n- [**WeatherNext**](https://deepmind.google/science/weathernext/) — highlighted in I/O keynote as providing advance landfall warning for Hurricane Melissa to Jamaica that likely saved lives.\n- [**DeepVariant**](https://github.com/google/deepvariant), [**TxGemma-9B**](https://developers.google.com/health-ai-developer-foundations/txgemma/model-card), [**MedSigLIP**](https://developers.google.com/health-ai-developer-foundations/medsiglip/model-card), [**AlphaEarth Foundations**](https://deepmind.google/blog/alphaearth-foundations-helps-map-our-planet-in-unprecedented-detail/), and many more — variant calling, therapeutic LLM, medical multimodal, environmental sensing.\n\nGoogle invented the substrate the whole industry runs on — the [Transformer](https://arxiv.org/abs/1706.03762), [TensorFlow](https://www.tensorflow.org/), [Kubernetes](https://kubernetes.io/), and [JAX](https://jax.readthedocs.io/) — so you get both halves of the stack, the infrastructure and the science, from one place. And it\'s bought the way public research is funded: fixed-price [PSSA](https://cloud.google.com/edu/researchers) with incentives through GPAR.' },
          ] :
          [
            { body: 'Inference complete — results content TBD.' },
          ]
        }
      />
      </div>

    </div>
  )
}
