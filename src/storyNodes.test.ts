import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LIVE_GPU_CONSOLE_URL,
  LIVE_TPU_CONSOLE_URL,
  STORY_NODES_FOR_BACKEND,
  consoleUrlForEvent,
  nodeLabel,
} from './storyNodes'

test('retired multi-region story nodes link to the real running GPU or TPU VM page', () => {
  const gpuStory = STORY_NODES_FOR_BACKEND['boltz2-gpu'] ?? []
  assert.equal(gpuStory.length, 1)
  assert.equal(gpuStory[0].name, 'nihprotein-a100west1-0')
  assert.equal(gpuStory[0].zone, 'us-west1')
  assert.equal(gpuStory[0].href, LIVE_GPU_CONSOLE_URL)

  const boltzTpuStory = STORY_NODES_FOR_BACKEND['boltz2-tpu'] ?? []
  assert.equal(boltzTpuStory.length, 1)
  assert.equal(boltzTpuStory[0].name, 'nihprotein-tpuv6eeast5a-3')
  assert.equal(boltzTpuStory[0].zone, 'us-east5')
  assert.equal(boltzTpuStory[0].href, LIVE_TPU_CONSOLE_URL)

  const esmTpuStory = STORY_NODES_FOR_BACKEND['esmfold-tpu'] ?? []
  assert.equal(esmTpuStory.length, 1)
  assert.equal(esmTpuStory[0].name, 'nih-v5e-c1a')
  assert.equal(esmTpuStory[0].zone, 'us-central1')
  assert.equal(esmTpuStory[0].href, LIVE_TPU_CONSOLE_URL)
})

test('consoleUrlForEvent maps retired and Slurm-aliased nodes to live VM console pages', () => {
  assert.equal(
    consoleUrlForEvent({ vm: 'nihprotein-a100west1-0', zone: 'us-west1-b', partition: 'gpu', project: 'wz-nih-demo-burst' }),
    LIVE_GPU_CONSOLE_URL
  )
  assert.equal(
    consoleUrlForEvent({ vm: 'nihprotein-tpuv6eeast5a-3', zone: 'us-east5-a', partition: 'tpu', project: 'wz-nih-demo-burst' }),
    LIVE_TPU_CONSOLE_URL
  )
  assert.equal(
    consoleUrlForEvent({ vm: 'nih-v5e-c1a', zone: 'us-central1-a', partition: 'tpu', project: 'wz-nih-demo-burst' }),
    LIVE_TPU_CONSOLE_URL
  )
  assert.equal(
    consoleUrlForEvent({ vm: 'nihprotein-tpuv6eeast5a-0', zone: 'us-south1-a', partition: 'tpu', project: 'wz-nih-demo-burst' }),
    LIVE_TPU_CONSOLE_URL
  )
  assert.equal(
    consoleUrlForEvent({ vm: 'nihprotein-a100spotcentra-0', zone: 'us-central1-f', partition: 'gpu', project: 'wz-nih-demo-burst' }),
    LIVE_GPU_CONSOLE_URL
  )
  assert.equal(nodeLabel('nihprotein-tpuv6eeast5a-0'), 'nih-v5e-1-south1a')
})
