import test from 'node:test'
import assert from 'node:assert/strict'
import { validateGcsProxyRequest } from './proxyRules.mjs'

test('allows direct GET for job/ objects and tpu-status.json with optional t param', () => {
  const manifest = validateGcsProxyRequest('GET', '/gcs/wz-nih-demo-shared/job/manifest.json?t=123')
  assert.equal(manifest.allowed, true)
  assert.equal(manifest.upstreamUrl, 'https://storage.googleapis.com/wz-nih-demo-shared/job/manifest.json?t=123')

  const lane = validateGcsProxyRequest('GET', '/gcs/wz-nih-demo-shared/job/af2-tpu.json?t=456')
  assert.equal(lane.allowed, true)

  const eventObj = validateGcsProxyRequest('GET', '/gcs/wz-nih-demo-shared/job/log/1796654112000-dispatch.json?t=789')
  assert.equal(eventObj.allowed, true)

  const pdb = validateGcsProxyRequest('GET', '/gcs/wz-nih-demo-shared/job/esmfold-tpu.pdb')
  assert.equal(pdb.allowed, true)
  assert.equal(pdb.upstreamUrl, 'https://storage.googleapis.com/wz-nih-demo-shared/job/esmfold-tpu.pdb')

  const tpu = validateGcsProxyRequest('GET', '/gcs/wz-nih-demo-shared/tpu-status.json?t=1')
  assert.equal(tpu.allowed, true)
})

test('allows JSON API job/log/ listing with allowlisted params and rebuilds upstream query canonically', () => {
  const list = validateGcsProxyRequest(
    'GET',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&delimiter=/&t=123'
  )
  assert.equal(list.allowed, true)
  assert.equal(
    list.upstreamUrl,
    'https://storage.googleapis.com/storage/v1/b/wz-nih-demo-shared/o?prefix=job%2Flog%2F&delimiter=%2F&t=123'
  )

  const paged = validateGcsProxyRequest(
    'GET',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&pageToken=abc&maxResults=100&fields=items(name)'
  )
  assert.equal(paged.allowed, true)
  assert.equal(
    paged.upstreamUrl,
    'https://storage.googleapis.com/storage/v1/b/wz-nih-demo-shared/o?prefix=job%2Flog%2F&pageToken=abc&maxResults=100&fields=items%28name%29'
  )

  const meta = validateGcsProxyRequest(
    'GET',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb'
  )
  assert.equal(meta.allowed, true)
  assert.equal(
    meta.upstreamUrl,
    'https://storage.googleapis.com/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb'
  )

  const metaWithT = validateGcsProxyRequest(
    'GET',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb?t=999'
  )
  assert.equal(metaWithT.allowed, true)
  assert.equal(
    metaWithT.upstreamUrl,
    'https://storage.googleapis.com/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb?t=999'
  )
})

test('refuses non-GET methods with 405', () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'HEAD']) {
    const res = validateGcsProxyRequest(method, '/gcs/wz-nih-demo-shared/job/manifest.json')
    assert.equal(res.allowed, false)
    assert.equal(res.status, 405)
  }
})

test('refuses other buckets with 403', () => {
  const direct = validateGcsProxyRequest('GET', '/gcs/other-bucket/job/manifest.json')
  assert.equal(direct.allowed, false)
  assert.equal(direct.status, 403)

  const list = validateGcsProxyRequest('GET', '/gcs/storage/v1/b/other-bucket/o?prefix=job/log/')
  assert.equal(list.allowed, false)
  assert.equal(list.status, 403)

  const meta = validateGcsProxyRequest('GET', '/gcs/storage/v1/b/other-bucket/o/job%2Fesmfold-tpu.pdb')
  assert.equal(meta.allowed, false)
  assert.equal(meta.status, 403)
})

test('refuses non-job/ objects and sensitive paths with 403', () => {
  const blockedUrls = [
    '/gcs/wz-nih-demo-shared/config/slurm.conf',
    '/gcs/wz-nih-demo-shared/config/munge.key',
    '/gcs/wz-nih-demo-shared/munge.key.b64',
    '/gcs/wz-nih-demo-shared/scripts/env.sh',
    '/gcs/wz-nih-demo-shared/triggers/20261207-010000.json',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/config%2Fslurm.conf',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/munge.key.b64',
    '/gcs/storage/v1/b/wz-nih-demo-shared',
    '/gcs/upload/storage/v1/b/wz-nih-demo-shared/o?uploadType=media&name=job%2Ffoo.json',
  ]
  for (const url of blockedUrls) {
    const res = validateGcsProxyRequest('GET', url)
    assert.equal(res.allowed, false, `Expected ${url} to be refused`)
    assert.equal(res.status, 403, `Expected 403 for ${url}`)
  }
})

test('refuses listings with prefixes outside job/log/ or missing prefix with 403', () => {
  const blockedListings = [
    '/gcs/storage/v1/b/wz-nih-demo-shared/o',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=config/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=scripts/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&prefix=config/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/../../config/',
  ]
  for (const url of blockedListings) {
    const res = validateGcsProxyRequest('GET', url)
    assert.equal(res.allowed, false, `Expected ${url} to be refused`)
    assert.equal(res.status, 403, `Expected 403 for ${url}`)
  }
})

test('refuses semicolons and unallowlisted query parameters with 403', () => {
  const blockedQueryUrls = [
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/;prefix=config/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/%3bprefix=config/',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&versions=true',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&startOffset=a&endOffset=z',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/&projection=full',
    '/gcs/wz-nih-demo-shared/job/manifest.json?acl',
    '/gcs/wz-nih-demo-shared/job/manifest.json?t=123&acl',
    '/gcs/wz-nih-demo-shared/job/manifest.json?t=1&t=2',
    '/gcs/wz-nih-demo-shared/job/manifest.json?generation=1',
    '/gcs/wz-nih-demo-shared/job/manifest.json?t=1;acl',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb?acl',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb?alt=media',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2Fesmfold-tpu.pdb?projection=full',
  ]
  for (const url of blockedQueryUrls) {
    const res = validateGcsProxyRequest('GET', url)
    assert.equal(res.allowed, false, `Expected ${url} to be refused`)
    assert.equal(res.status, 403, `Expected 403 for ${url}`)
  }
})

test('refuses path traversal and double-encoding tricks with 403', () => {
  const traversalUrls = [
    '/gcs/wz-nih-demo-shared/job/../config/slurm.conf',
    '/gcs/wz-nih-demo-shared/job/%2e%2e/config/slurm.conf',
    '/gcs/wz-nih-demo-shared/job/%2E%2E/config/slurm.conf',
    '/gcs/wz-nih-demo-shared/job/..%2fconfig/slurm.conf',
    '/gcs/wz-nih-demo-shared/job//manifest.json',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%2F..%2Fconfig%2Fslurm.conf',
    '/gcs/storage/v1/b/wz-nih-demo-shared/o/job%252F..%252Fconfig%252Fslurm.conf',
    '/gcs/wz-nih-demo-shared/job/..\\config\\slurm.conf',
  ]
  for (const url of traversalUrls) {
    const res = validateGcsProxyRequest('GET', url)
    assert.equal(res.allowed, false, `Expected ${url} to be refused`)
    assert.equal(res.status, 403, `Expected 403 for ${url}`)
  }
})
