import React, { useCallback, useRef } from 'react'
import { GoogleMap, Polygon, OverlayView, useJsApiLoader } from '@react-google-maps/api'
import ZoneMarker, { type MarkerState, type VMInfo } from './ZoneMarker'
import type { BackendId, LaneStatus } from '../types'
import { BACKENDS } from '../backends'
import { HUD_MAP_STYLES } from '../mapStyles'
import { useConfig, theme } from '../config'

// Must be module-level, not an inline literal in the useJsApiLoader call. A fresh array on
// every render makes the loader think its config changed, so it reloads the Maps script and
// remounts this subtree — which tears down the 3Dmol protein viewer with it. Symptom: navigate
// away from a slide and back and the protein never returns, console full of
// "LoadScript has been reloaded unintentionally".
const MAPS_LIBRARIES: ('places')[] = ['places']

// Geographic center of CONUS — used to position the multi-region bucket label over the polygon.
const US_BUCKET_LABEL_POSITION: google.maps.LatLngLiteral = { lat: 39.83, lng: -98.58 }

// Approximate CONUS outline — used to portray the "US multi-region" Cloud Storage bucket footprint.
// Google defines US multi-region as "data centers in the United States" without enumerating which,
// so the whole CONUS is the correct mental model.
const US_MULTIREGION_PATH: google.maps.LatLngLiteral[] = [
  { lat: 48.5, lng: -124.7 }, // NW Washington
  { lat: 49.0, lng: -123.0 },
  { lat: 49.0, lng:  -95.2 }, // northern border MN
  { lat: 48.1, lng:  -89.5 }, // upper Great Lakes
  { lat: 46.5, lng:  -84.5 }, // Sault Ste Marie
  { lat: 45.0, lng:  -82.5 },
  { lat: 42.3, lng:  -83.0 }, // Detroit
  { lat: 42.0, lng:  -79.0 }, // Niagara
  { lat: 45.0, lng:  -74.5 }, // northern NY
  { lat: 47.5, lng:  -69.0 }, // Maine north
  { lat: 44.8, lng:  -67.0 }, // Maine east
  { lat: 41.3, lng:  -71.0 }, // Rhode Island
  { lat: 39.0, lng:  -74.5 }, // NJ shore
  { lat: 36.9, lng:  -75.9 }, // Virginia Beach
  { lat: 35.0, lng:  -75.5 }, // Outer Banks
  { lat: 32.0, lng:  -80.8 }, // Charleston SC
  { lat: 27.7, lng:  -80.4 }, // Florida east
  { lat: 25.1, lng:  -80.3 }, // Miami
  { lat: 24.5, lng:  -81.8 }, // Key West
  { lat: 26.5, lng:  -82.0 }, // Florida west
  { lat: 30.0, lng:  -85.5 }, // Panama City
  { lat: 29.5, lng:  -89.0 }, // Louisiana
  { lat: 29.2, lng:  -94.5 }, // Galveston
  { lat: 26.0, lng:  -97.2 }, // Brownsville
  { lat: 28.5, lng: -100.5 },
  { lat: 31.0, lng: -104.5 }, // Big Bend
  { lat: 31.3, lng: -108.5 },
  { lat: 31.3, lng: -111.0 }, // AZ-MX border
  { lat: 32.5, lng: -114.8 }, // Yuma
  { lat: 32.5, lng: -117.1 }, // San Diego
  { lat: 34.5, lng: -120.5 }, // Santa Barbara
  { lat: 36.6, lng: -121.9 }, // Monterey
  { lat: 39.5, lng: -123.7 }, // Mendocino
  { lat: 43.0, lng: -124.4 }, // Oregon coast
  { lat: 47.0, lng: -124.7 }, // Olympic
]

const US_MULTIREGION_POLYGON_OPTIONS: google.maps.PolygonOptions = {
  paths: US_MULTIREGION_PATH,
  fillColor: theme.accent,
  fillOpacity: 0.05,
  strokeColor: theme.accent,
  strokeOpacity: 0.25,
  strokeWeight: 1.2,
  clickable: false,
  zIndex: 1,
}

const MAPS_API_KEY = (import.meta as any).env?.VITE_GOOGLE_MAPS_API_KEY || ''
// Optional: a Cloud-based Map ID enables Google's native data-driven styling for country boundaries.
// To set up: Cloud Console → Maps Studio → create Map ID (JavaScript) → enable the Administrative
// Area Level 0 (Country) feature layer on its map style → paste here as VITE_GOOGLE_MAPS_MAP_ID.
// When set, the US is highlighted via the native country geometry instead of the polygon fallback.
const MAP_ID = (import.meta as any).env?.VITE_GOOGLE_MAPS_MAP_ID || ''
// Google Maps PlaceID for the United States of America.
const USA_PLACE_ID = 'ChIJCzYy5IS16lQRQrfeQ5K5Oxw'

export interface ZoneInfo {
  id: string
  lat: number
  lng: number
  label: string
  backends: BackendId[]
}


// us-west8 and us-east7 are left off: neither shows in `gcloud compute regions list` for the burst project.
export const ZONE_LOCATIONS: ZoneInfo[] = [
  { id: 'us-west1',    lat: 45.6015, lng: -121.1842, label: 'us-west1',    backends: ['af2-gpu', 'esmfold-gpu', 'boltz2-gpu'] },
  { id: 'us-west2',    lat: 34.0537, lng: -118.2428, label: 'us-west2',    backends: [] },
  { id: 'us-west3',    lat: 40.7596, lng: -111.8868, label: 'us-west3',    backends: [] },
  { id: 'us-west4',    lat: 36.1674, lng: -115.1484, label: 'us-west4',    backends: [] },
  { id: 'us-central1', lat: 41.2588, lng:  -95.8519, label: 'us-central1', backends: ['af2-tpu', 'esmfold-tpu', 'boltz2-tpu', 'af2-gpu', 'esmfold-gpu', 'boltz2-gpu'] },
  { id: 'us-south1',   lat: 32.7763, lng:  -96.7969, label: 'us-south1',   backends: ['af2-tpu', 'esmfold-tpu', 'boltz2-tpu'] },
  { id: 'us-east1',    lat: 33.1960, lng:  -80.0131, label: 'us-east1',    backends: [] },
  { id: 'us-east4',    lat: 39.0298, lng:  -77.4744, label: 'us-east4',    backends: [] },
  { id: 'us-east5',    lat: 39.9623, lng:  -83.0007, label: 'us-east5',    backends: ['af2-tpu', 'esmfold-tpu', 'boltz2-tpu'] },
]

interface InfraMapProps {
  lanes: Record<BackendId, LaneStatus>
  zoneStates: Record<string, MarkerState>
  vmStates: Record<string, { name: string, zone: string, state: string, href: string, partition?: string }>
  onZoneClick: (zone: ZoneInfo) => void
  center: google.maps.LatLngLiteral
  zoom: number
  homePosition: google.maps.LatLngLiteral
  highlightUS?: boolean
  showSpokes?: boolean
  showHalos?: boolean
  mdLayer?: 'storage' | 'compute' | 'topology' | null
  showHyperdiskHub?: boolean
  showPartitionChips?: boolean
  showSliceViz?: boolean
  showMemberSites?: boolean
  homeLabelScale?: number
  siteLabelScale?: number
  regionLabelScale?: number
}

// A consortium member campus: pin the dot directly to true ground lat/lng while offsetting only
// the label box (with a thin leader line when offset vertically so tight urban campuses stay clear).
function SiteMarker({
  position,
  label,
  subtitle,
  markerId,
  labelOffsetX = 12,
  labelOffsetY = 0,
  labelScale,
}: {
  position: google.maps.LatLngLiteral
  label: string
  subtitle?: string
  markerId?: string
  labelOffsetX?: number
  labelOffsetY?: number
  labelScale?: number
}) {
  const showLeader = labelOffsetY !== 0
  return (
    <OverlayView position={position} mapPaneName={OverlayView.OVERLAY_MOUSE_TARGET}>
      <div
        className="marker-done"
        data-marker={markerId}
        style={{ position: 'relative', width: 0, height: 0, cursor: 'default' }}
      >
        {showLeader && (
          <svg
            style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}
            width="1"
            height="1"
          >
            <line
              x1={0}
              y1={0}
              x2={labelOffsetX}
              y2={labelOffsetY}
              stroke="var(--accent)"
              strokeWidth="1.2"
              strokeOpacity="0.65"
            />
          </svg>
        )}
        <div
          className="site-marker-dot"
          data-marker-dot={markerId}
          style={{
            position: 'absolute',
            left: 0,
            top: 0,
            transform: 'translate(-50%, -50%)',
            width: 9,
            height: 9,
            borderRadius: '50%',
            background: 'var(--accent)',
            boxShadow: '0 0 0 3px var(--accent-weak)',
          }}
        />
        <div
          className="marker-text-box"
          style={{
            position: 'absolute',
            left: labelOffsetX,
            top: labelOffsetY,
            transform: 'translateY(-50%)',
            marginLeft: 0,
            ...(labelScale && labelScale !== 1 ? { fontSize: `calc(1.5vmin * ${labelScale})` } : {}),
          }}
        >
          <b>{label}</b>
          {subtitle && <span style={{ display: 'block', fontSize: '0.75em', color: '#708090', marginTop: 1 }}>{subtitle}</span>}
        </div>
      </div>
    </OverlayView>
  )
}

// us-central1 (Council Bluffs, IA) — anchor for the MD russian-doll overlay.
const US_CENTRAL1_POSITION: google.maps.LatLngLiteral = { lat: 41.2588, lng: -95.8519 }

// When MAP_ID is set, all styling lives in Cloud Maps Studio (linked to the Map ID's Dark mode slot)
// and `styles` is ignored. `colorScheme: 'DARK'` forces dark rendering regardless of system preference.
// When MAP_ID is empty, we fall back to the legacy inline `styles`.
const mapOptions: google.maps.MapOptions = {
  ...(MAP_ID
    ? { mapId: MAP_ID, colorScheme: 'LIGHT' as any }
    : { styles: HUD_MAP_STYLES as google.maps.MapTypeStyle[] }),
  disableDefaultUI: true,
  zoomControl: false,
  mapTypeControl: false,
  streetViewControl: false,
  fullscreenControl: false,
  backgroundColor: '#F7F7F7',
}

// Style applied to the USA country feature when highlightUS is true.
const US_FEATURE_STYLE: google.maps.FeatureStyleOptions = {
  fillColor: theme.accent,
  fillOpacity: 0.05,
  strokeColor: theme.accent,
  strokeOpacity: 0.25,
  strokeWeight: 1.2,
}

export default function InfraMap({ lanes, zoneStates, vmStates, onZoneClick, center, zoom, homePosition, highlightUS, showSpokes, showHalos, mdLayer, showHyperdiskHub, showPartitionChips, showSliceViz, showMemberSites, homeLabelScale, siteLabelScale, regionLabelScale }: InfraMapProps) {
  const { config } = useConfig()
  const { isLoaded, loadError } = useJsApiLoader({ googleMapsApiKey: MAPS_API_KEY, libraries: MAPS_LIBRARIES })

  // Two map instances stacked, cross-fade between them.
  const mapARef = useRef<google.maps.Map | null>(null)
  const mapBRef = useRef<google.maps.Map | null>(null)
  const initialZoom = useRef(zoom).current
  const initialCenter = useRef(center).current

  const [activeMap, setActiveMap] = React.useState<'A' | 'B'>('A')
  const timersRef = useRef<ReturnType<typeof setTimeout>[]>([])

  // Delay rendering the MD russian-doll overlay until after the zoom/pan
  // transition completes (~1s total: 500ms tile preload + 500ms zoom steps).
  // Storage boxes appearing mid-zoom otherwise look glitchy.
  const [mdLayerReady, setMdLayerReady] = React.useState<typeof mdLayer>(null)
  React.useEffect(() => {
    if (mdLayer) {
      const t = setTimeout(() => setMdLayerReady(mdLayer), 1100)
      return () => clearTimeout(t)
    } else {
      setMdLayerReady(null)
    }
  }, [mdLayer])

  // Same delay pattern for the PD Hyperdisk ML hub overlay.
  const [hyperdiskReady, setHyperdiskReady] = React.useState(false)
  React.useEffect(() => {
    if (showHyperdiskHub) {
      const t = setTimeout(() => setHyperdiskReady(true), 1100)
      return () => clearTimeout(t)
    } else {
      setHyperdiskReady(false)
    }
  }, [showHyperdiskHub])

  // Counts loaded map instances. A run link can leave home before the Maps script loads, so the camera
  // effect below runs again once both maps exist.
  const [mapsLoaded, setMapsLoaded] = React.useState(0)

  const onLoadA = useCallback((m: google.maps.Map) => {
    mapARef.current = m
    m.setZoom(initialZoom)
    m.setCenter(initialCenter)
    setMapsLoaded(n => n + 1)
  }, [initialZoom, initialCenter])

  const onLoadB = useCallback((m: google.maps.Map) => {
    mapBRef.current = m
    m.setZoom(initialZoom)
    m.setCenter(initialCenter)
    setMapsLoaded(n => n + 1)
  }, [initialZoom, initialCenter])

  // Reachability spokes — cyan dashed lines from the bucket label out to each US zone, with the
  // dashes pulsing in opacity. Visualizes the "reachable from every burst region" claim on catalog2.
  React.useEffect(() => {
    if (!showSpokes) return
    const map = activeMap === 'A' ? mapARef.current : mapBRef.current
    if (!map) return
    const g = (window as any).google?.maps
    if (!g) return

    const dashes = (opacity: number) => [
      {
        icon: { path: 'M 0,-1 0,1', strokeOpacity: opacity, strokeColor: theme.accent, scale: 2 },
        offset: '0',
        repeat: '12px',
      },
    ]
    const polylines = ZONE_LOCATIONS.map(zone =>
      new g.Polyline({
        path: [US_BUCKET_LABEL_POSITION, { lat: zone.lat, lng: zone.lng }],
        geodesic: true,
        strokeOpacity: 0,
        clickable: false,
        zIndex: 2,
        icons: dashes(0.3),
        map,
      })
    )

    // Pulse the dash opacity with a sine wave so all spokes breathe in unison. Each tick sets a fresh
    // icon list: p.get('icons') returned undefined here, so reading it back threw 20 times a second
    // while a spokes slide was up, and the dashes never pulsed.
    let t = 0
    const interval = setInterval(() => {
      t += 0.08
      const opacity = 0.5 + 0.4 * Math.sin(t)
      polylines.forEach(p => p.setOptions({ icons: dashes(opacity) }))
    }, 50)

    return () => {
      clearInterval(interval)
      polylines.forEach(p => p.setMap(null))
    }
  }, [showSpokes, activeMap])

  // Paint the US boundary via Google Maps' Data layer with a real country GeoJSON.
  // This works without any Map ID / FeatureLayer setup and gives a proper coastline outline.
  React.useEffect(() => {
    const US_GEOJSON_URL = 'https://cdn.jsdelivr.net/gh/glynnbird/countriesgeojson@master/united%20states%20of%20america.geojson'
    const DATA_STYLE: google.maps.Data.StyleOptions = {
      fillColor: theme.accent,
      fillOpacity: 0.05,
      strokeColor: theme.accent,
      strokeOpacity: 0.25,
      strokeWeight: 1.2,
      clickable: false,
      zIndex: 1,
    }
    const apply = async (m: google.maps.Map | null, label: string) => {
      if (!m) return
      try {
        // Clear any existing features (toggle on/off as user navigates)
        m.data.forEach(f => m.data.remove(f))
        if (!highlightUS) return
        m.data.setStyle(DATA_STYLE)
        m.data.loadGeoJson(US_GEOJSON_URL)
        console.log(`[InfraMap ${label}] US Data layer loaded`)
      } catch (e) {
        console.warn(`[InfraMap ${label}] Data layer load failed:`, e)
      }
    }
    apply(mapARef.current, 'A')
    apply(mapBRef.current, 'B')
  }, [highlightUS])

  // Cross-fade + uniform zoom-out: back map starts at mid-zoom on Kansas,
  // then steps out 1 level at a time at equal intervals for smooth motion.
  React.useEffect(() => {
    timersRef.current.forEach(t => clearTimeout(t))
    timersRef.current = []

    const front = activeMap === 'A' ? mapARef.current : mapBRef.current
    const back = activeMap === 'A' ? mapBRef.current : mapARef.current
    if (!front || !back) return

    const frontZoom = front.getZoom() ?? zoom
    if (Math.abs(frontZoom - zoom) < 0.5) {
      front.panTo(center)
      return
    }

    // Start back map at mid-zoom (tiles preload while invisible)
    const startZoom = Math.round((frontZoom + zoom) / 2)
    back.setZoom(startZoom)
    back.setCenter(center)

    const preloadMs = 500
    // Step toward the target in either direction. This used to count down only, so a zoom-in
    // (wide view back to home at 12) ran zero steps and the deck sat at the midpoint zoom.
    const dir = zoom > startZoom ? 1 : -1
    const stepCount = Math.abs(zoom - startZoom)
    const msPerStep = 50

    // Begin cross-fade after tile preload
    const fadeTimer = setTimeout(() => {
      setActiveMap(prev => prev === 'A' ? 'B' : 'A')
    }, preloadMs)
    timersRef.current.push(fadeTimer)

    // Step zoom 1 level at a time, each step exactly msPerStep apart
    for (let i = 1; i <= stepCount; i++) {
      const z = startZoom + dir * i
      const timer = setTimeout(() => {
        if (back) {
          back.setZoom(z)
        }
      }, preloadMs + i * msPerStep)
      timersRef.current.push(timer)
    }

    return () => {
      timersRef.current.forEach(t => clearTimeout(t))
      timersRef.current = []
    }
  }, [center.lat, center.lng, zoom, mapsLoaded])

  // A blocked Maps script (proxy, bad key, missing referrer) sets loadError and leaves isLoaded
  // false forever. Say so instead of showing "Loading map..." for the rest of the talk.
  if (loadError) {
    return (
      <div style={{ width: '100vw', height: '100vh', background: '#F7F7F7', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#EF4035', fontFamily: 'Courier New, monospace', fontSize: 14, maxWidth: 560, textAlign: 'center', lineHeight: 1.5 }}>
          Map failed to load: {loadError.message}
          <br />
          <span style={{ color: '#708090' }}>Check the network or proxy, and that this hostname is on the Maps key's referrer list.</span>
        </div>
      </div>
    )
  }

  if (!isLoaded) {
    return (
      <div style={{ width: '100vw', height: '100vh', background: '#F7F7F7', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#708090', fontFamily: 'Courier New, monospace', fontSize: 14 }}>Loading map...</div>
      </div>
    )
  }

  const markers = (
    <>
      {/* US country highlight now renders via the Data layer effect above (loads real GeoJSON).
          The hand-drawn polygon constant is kept as a code-only fallback for catastrophic CDN
          failure — uncomment to use. */}
      {/* {highlightUS && <Polygon options={US_MULTIREGION_POLYGON_OPTIONS} />} */}
      {highlightUS && (
        <OverlayView position={US_BUCKET_LABEL_POSITION} mapPaneName={OverlayView.FLOAT_PANE}>
          <div className="bucket-label">
            <div className="bucket-label-name">{config.home.displayBucket}</div>
            <div className="bucket-label-meta">US Multi-Region · Cloud Storage</div>
          </div>
        </OverlayView>
      )}
      {showSliceViz && (
        <OverlayView position={US_BUCKET_LABEL_POSITION} mapPaneName={OverlayView.FLOAT_PANE}>
          {/* Fractional GPU viz — one RTX PRO 6000 Blackwell carved three ways.
              All rows the same total width = the whole GPU; just sliced differently. */}
          <div className="slice-viz">
            <div className="slice-viz-label">RTX PRO 6000 BLACKWELL &middot; 96 GB</div>
            <div className="slice-row-group">
              <div className="slice-row-name">1/8</div>
              <div className="slice-row">
                {Array.from({ length: 8 }).map((_, i) => (
                  <div key={i} className="slice-cell">12</div>
                ))}
              </div>
            </div>
            <div className="slice-row-group">
              <div className="slice-row-name">1/4</div>
              <div className="slice-row">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="slice-cell">24</div>
                ))}
              </div>
            </div>
            <div className="slice-row-group">
              <div className="slice-row-name">1/2</div>
              <div className="slice-row">
                {Array.from({ length: 2 }).map((_, i) => (
                  <div key={i} className="slice-cell">48</div>
                ))}
              </div>
            </div>
          </div>
        </OverlayView>
      )}
      {showMemberSites && (config.memberSites ?? []).map((s: any) => (
        <SiteMarker
          key={s.label}
          position={{ lat: s.lat, lng: s.lng }}
          label={s.label}
          subtitle={s.subtitle}
          markerId={s.markerId}
          labelOffsetX={s.labelOffsetX}
          labelOffsetY={s.labelOffsetY}
          labelScale={siteLabelScale}
        />
      ))}
      <ZoneMarker
        key="home"
        position={homePosition}
        label={config.home.markerLabel || config.institution.shortName.toUpperCase()}
        subtitle={config.home.markerSubtitle}
        subtitleHref={config.home.controllerConsoleHref}
        state="done"
        offsetY={zoom < 10 ? ((config.home as any).zoomedOutLabelOffsetY ?? 0) : 0}
        markerId="home"
        labelScale={homeLabelScale}
        pinDotToPosition={showMemberSites}
        onClick={() => {}}
      />
      {hyperdiskReady && (
        <OverlayView position={US_CENTRAL1_POSITION} mapPaneName={OverlayView.FLOAT_PANE}>
          {/* 3-stack sandwich: each layer = one mechanism for fast workload startup.
              Top = pod state (Pod Snapshots), middle = host (BoltVMs), bottom = data
              (Hyperdisk ML). Anchored at us-central1 since Hyperdisk ML is zonal. */}
          <div className="pd-stack-wrap">
            <div className="pd-stack-row">
              <div className="pd-stack-name">Pod Snapshots</div>
              <div className="pd-stack-hero">seconds</div>
              <div className="pd-stack-meta">89% faster startup</div>
            </div>
            <div className="pd-stack-row">
              <div className="pd-stack-name">BoltVMs</div>
              <div className="pd-stack-hero">2 min</div>
              <div className="pd-stack-meta">GPU vs 15 min cold start</div>
            </div>
            <div className="pd-stack-row">
              <div className="pd-stack-name">Hyperdisk ML</div>
              <div className="pd-stack-hero">1.2 TiB/s</div>
              <div className="pd-stack-meta">2,500 readers &middot; 11.9&times; vs model registry</div>
            </div>
          </div>
        </OverlayView>
      )}
      {mdLayerReady && (
        <OverlayView position={US_CENTRAL1_POSITION} mapPaneName={OverlayView.FLOAT_PANE}>
          <div className="md-doll-outer" data-visible={mdLayerReady === 'topology'}>
            <div className="md-doll-label">CLUSTER &middot; BLOCK &middot; RACK</div>
            <div className="md-doll-middle" data-visible={mdLayerReady === 'compute' || mdLayerReady === 'topology'}>
              <div className="md-doll-label">H4D &middot; 192 CORES &middot; 200 Gbps FALCON</div>
              <div className="md-doll-inner">
                <div className="md-doll-storage">
                  <div className="md-doll-storage-hero">10 TBps</div>
                  <div className="md-doll-storage-name">Managed Lustre</div>
                  <div className="md-doll-storage-meta">POSIX &middot; DDN</div>
                </div>
                <div className="md-doll-storage">
                  <div className="md-doll-storage-hero">15 TBps</div>
                  <div className="md-doll-storage-name">Rapid Bucket</div>
                  <div className="md-doll-storage-meta">20M QPS &middot; Appendable</div>
                </div>
              </div>
            </div>
          </div>
        </OverlayView>
      )}
      {ZONE_LOCATIONS.map(zone => {
        const zoneVms: VMInfo[] = Object.values(vmStates)
          .filter(vm => vm.zone === zone.id)
          .map(vm => ({
            name: vm.name,
            href: vm.href,
            state: vm.state as MarkerState,
            partition: vm.partition,
          }))
        return (
          <ZoneMarker
            key={zone.id}
            position={{ lat: zone.lat, lng: zone.lng }}
            label={zone.label}
            state={zoneStates[zone.id] || 'idle'}
            vms={zoneVms}
            onClick={() => onZoneClick(zone)}
            showHalo={showHalos}
            showPartitionChips={showPartitionChips}
            markerId={zone.id}
            labelScale={regionLabelScale}
          />
        )
      })}
    </>
  )

  return (
    <div style={{ position: 'relative', width: '100vw', height: '100vh' }}>
      {/* Map A */}
      <div style={{
        position: 'absolute', inset: 0,
        opacity: activeMap === 'A' ? 1 : 0,
        transition: 'opacity 0.8s ease-in-out',
        pointerEvents: activeMap === 'A' ? 'auto' as const : 'none' as const,
      }}>
        <GoogleMap
          mapContainerStyle={{ width: '100vw', height: '100vh' }}
          center={initialCenter}
          zoom={initialZoom}
          onLoad={onLoadA}
          options={mapOptions}
        >
          {activeMap === 'A' && markers}
        </GoogleMap>
      </div>

      {/* Map B */}
      <div style={{
        position: 'absolute', inset: 0,
        opacity: activeMap === 'B' ? 1 : 0,
        transition: 'opacity 0.8s ease-in-out',
        pointerEvents: activeMap === 'B' ? 'auto' as const : 'none' as const,
      }}>
        <GoogleMap
          mapContainerStyle={{ width: '100vw', height: '100vh' }}
          center={initialCenter}
          zoom={initialZoom}
          onLoad={onLoadB}
          options={mapOptions}
        >
          {activeMap === 'B' && markers}
        </GoogleMap>
      </div>
    </div>
  )
}
