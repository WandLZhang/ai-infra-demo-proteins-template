// GPS Summit build: the demo opens on the venue, the Ronald Reagan Building and International Trade
// Center in Washington, DC. Marker from OpenStreetMap/Nominatim way/66418949. The camera keeps
// Stanford's home framing: at zoom 12 the marker sits 262 px left of and 147 px above the camera
// center, which clears the centered terminal.
export const config = {
  institution: {
    shortName: 'GPS Summit',
    fullName: 'Google Public Sector Summit',
    pageTitle: 'GPS Summit HPC with Google',
    menuSubtitle: 'Google Public Sector Summit · TPU vs GPU',
  },
  home: {
    buildingName: 'Ronald Reagan Building',
    markerLatLng: { lat: 38.8942, lng: -77.0307 },
    cameraLatLng: { lat: 38.8550, lng: -76.9407 },
    // Map zoom on the home slide: 12 frames a city, 15 frames one campus.
    zoom: 12,
    homeTextScale: 1.75,
    // Text on the home marker. Empty shows shortName in capitals.
    markerLabel: '',
    loginNode: 'login',
    markerSubtitle: 'login · Slurm',
    // At the zoomed-out views DC sits on top of us-east4, so the home label drops below it.
    zoomedOutLabelOffsetY: 30,
    controllerConsoleHref: 'https://console.cloud.google.com/compute/instancesDetail/zones/us-east5-a/instances/biowulf-controller?project=wz-nih-demo-controller',
    displayBucket: 'gs://gps-summit-research',
  },
  memberSites: [] as { label: string; subtitle: string; lat: number; lng: number }[],
  // Single-event build: 100% of slide text lives inline in talk_track.md.
  content: {
    intro: '',
    catalog: {
      pd: '',
      db: '',
      md: '',
    },
    examples: {} as Record<string, string[]>,
  },
  deploy: {
    firebaseSite: 'hpc-protein-summit-demo',
  },
}
