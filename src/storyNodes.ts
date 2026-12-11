import type { BackendId } from './types'

// Slurm node names that aren't the name of the TPU behind them. slurmd on nih-v5e-1-south1a (a v5e-1 in
// us-south1-a) registers as nihprotein-tpuv6eeast5a-0, and run_backend.sh reports SLURMD_NODENAME,
// so the console link, the map marker and the terminal show the TPU's own name.
export const TPU_FOR_SLURM_NODE: Record<string, string> = {
  'nihprotein-tpuv6eeast5a-0': 'nih-v5e-1-south1a',
}

export const LIVE_GPU_CONSOLE_URL =
  'https://console.cloud.google.com/compute/instancesDetail/zones/us-central1-f/instances/nihprotein-a100spotcentra-0?project=wz-nih-demo-burst'

export const LIVE_TPU_CONSOLE_URL =
  'https://console.cloud.google.com/compute/tpus/details/us-south1-a/nih-v5e-1-south1a?project=wz-nih-demo-burst'

// Multi-region story nodes kept visible on the map after retiring the duplicate accelerators.
// Each marker tracks the matching live backend's state and links to the real running GPU or TPU VM page.
export interface StoryNodeSpec {
  key: string
  name: string
  zone: string
  partition: 'gpu' | 'tpu'
  href: string
}

export const STORY_NODES_FOR_BACKEND: Partial<Record<BackendId, StoryNodeSpec[]>> = {
  'boltz2-gpu': [
    {
      key: 'nihprotein-a100west1-0',
      name: 'nihprotein-a100west1-0',
      zone: 'us-west1',
      partition: 'gpu',
      href: LIVE_GPU_CONSOLE_URL,
    },
  ],
  'boltz2-tpu': [
    {
      key: 'nihprotein-tpuv6eeast5a-3',
      name: 'nihprotein-tpuv6eeast5a-3',
      zone: 'us-east5',
      partition: 'tpu',
      href: LIVE_TPU_CONSOLE_URL,
    },
  ],
  'esmfold-tpu': [
    {
      key: 'nih-v5e-c1a',
      name: 'nih-v5e-c1a',
      zone: 'us-central1',
      partition: 'tpu',
      href: LIVE_TPU_CONSOLE_URL,
    },
  ],
  'af2-tpu': [
    {
      key: 'nih-v5e-c1a',
      name: 'nih-v5e-c1a',
      zone: 'us-central1',
      partition: 'tpu',
      href: LIVE_TPU_CONSOLE_URL,
    },
  ],
}

export const nodeLabel = (vm: string) => TPU_FOR_SLURM_NODE[vm] ?? vm

export const showNodeNames = (msg: string) =>
  Object.entries(TPU_FOR_SLURM_NODE).reduce((m, [slurm, tpu]) => m.split(slurm).join(tpu), msg)

export function consoleUrlForEvent(ev: {
  vm?: string | null
  zone?: string
  partition?: string
  project?: string
}): string {
  if (!ev.vm) return ''
  if (ev.vm === 'nihprotein-a100west1-0') return LIVE_GPU_CONSOLE_URL
  if (
    ev.vm === 'nihprotein-tpuv6eeast5a-3' ||
    ev.vm === 'nih-v5e-c1a' ||
    ev.vm === 'nihprotein-tpuv6eeast5a-0'
  ) {
    return LIVE_TPU_CONSOLE_URL
  }
  if (!ev.zone || !ev.project) return ''
  if (ev.partition === 'tpu' || ev.partition === 'spot-tpu') {
    return `https://console.cloud.google.com/compute/tpus/details/${ev.zone}/${nodeLabel(ev.vm)}?project=${ev.project}`
  }
  return `https://console.cloud.google.com/compute/instancesDetail/zones/${ev.zone}/instances/${ev.vm}?project=${ev.project}`
}
