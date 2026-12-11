// Single source of truth for /gcs proxy allowlist rules.
// Allows ONLY GET requests to bucket wz-nih-demo-shared for:
//   - objects under job/
//   - job/log/ listing via GCS JSON API
//   - object metadata under job/ (or tpu-status.json) via GCS JSON API
//   - tpu-status.json
// Refuses everything else (405 for non-GET, 403 for any disallowed bucket, path, prefix, or query param).

export const ALLOWED_BUCKET = 'wz-nih-demo-shared'
export const UPSTREAM_GCS_ORIGIN = 'https://storage.googleapis.com'

const DIRECT_PREFIX = `/${ALLOWED_BUCKET}/`
const JSON_LIST_PATH = `/storage/v1/b/${ALLOWED_BUCKET}/o`
const JSON_OBJ_PREFIX = `/storage/v1/b/${ALLOWED_BUCKET}/o/`

const ALLOWED_LIST_QUERY_PARAMS = new Set([
  'prefix',
  'delimiter',
  't',
  'pageToken',
  'maxResults',
  'fields',
])

const ALLOWED_OBJECT_QUERY_PARAMS = new Set(['t'])

function hasControlChars(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function safeDecode(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function hasUnsafeEncodingOrTraversal(raw, decoded) {
  if (decoded === null) return true
  if (hasControlChars(raw) || hasControlChars(decoded)) return true
  const lowerRaw = raw.toLowerCase()
  if (
    raw.includes('\\') ||
    decoded.includes('\\') ||
    lowerRaw.includes('%2e') ||
    lowerRaw.includes('%5c') ||
    lowerRaw.includes('%00') ||
    lowerRaw.includes('%25')
  ) {
    return true
  }
  const segments = decoded.split('/')
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') return true
  }
  return false
}

function isAllowedObjectName(objectName) {
  if (objectName === 'tpu-status.json') return true
  return objectName.startsWith('job/') && objectName.length > 'job/'.length
}

/**
 * Parse and validate a query string strictly against an allowlist of parameter names.
 * Refuses semicolons, unknown parameters, duplicate parameters, and control characters.
 * Returns a rebuilt canonical URLSearchParams (never forwards the raw query string).
 */
function parseStrictQuery(rawQuery, allowedNames) {
  if (!rawQuery) {
    return { ok: true, params: new URLSearchParams() }
  }
  if (rawQuery.includes(';') || rawQuery.toLowerCase().includes('%3b')) {
    return { ok: false, reason: 'Semicolons are not allowed in query strings.' }
  }
  const incoming = new URLSearchParams(rawQuery)
  const rebuilt = new URLSearchParams()
  const seen = new Set()

  for (const [key, value] of incoming.entries()) {
    if (!allowedNames.has(key)) {
      return { ok: false, reason: `Query parameter "${key}" is not allowed.` }
    }
    if (seen.has(key)) {
      return { ok: false, reason: `Duplicate query parameter "${key}" is not allowed.` }
    }
    if (hasControlChars(key) || hasControlChars(value)) {
      return { ok: false, reason: 'Control characters are not allowed in query parameters.' }
    }
    seen.add(key)
    rebuilt.set(key, value)
  }

  return { ok: true, params: rebuilt }
}

function buildUpstreamUrl(upstreamPath, cleanParams) {
  const qs = cleanParams.toString()
  return qs ? `${UPSTREAM_GCS_ORIGIN}${upstreamPath}?${qs}` : `${UPSTREAM_GCS_ORIGIN}${upstreamPath}`
}

/**
 * Validate a request hitting the /gcs mount point.
 * Pass req.method and req.originalUrl so percent-encoding (such as %2F in JSON API object paths)
 * is preserved intact.
 */
export function validateGcsProxyRequest(method, originalUrl) {
  const upperMethod = String(method || '').toUpperCase()
  if (upperMethod !== 'GET') {
    return {
      allowed: false,
      status: 405,
      reason: 'Method not allowed on /gcs; only GET is permitted.',
    }
  }

  if (typeof originalUrl !== 'string' || !originalUrl) {
    return { allowed: false, status: 403, reason: 'Invalid request URL.' }
  }

  const qIdx = originalUrl.indexOf('?')
  const rawPath = qIdx >= 0 ? originalUrl.slice(0, qIdx) : originalUrl
  const rawQuery = qIdx >= 0 ? originalUrl.slice(qIdx + 1) : ''

  if (hasControlChars(rawPath) || hasControlChars(rawQuery)) {
    return { allowed: false, status: 403, reason: 'Control characters are not allowed.' }
  }

  if (!rawPath.startsWith('/gcs/')) {
    return { allowed: false, status: 403, reason: 'Path must start with /gcs/.' }
  }

  const upstreamPath = rawPath.slice('/gcs'.length)

  // 1. Direct object read: /wz-nih-demo-shared/job/<...> or /wz-nih-demo-shared/tpu-status.json
  if (upstreamPath.startsWith(DIRECT_PREFIX)) {
    const rawObject = upstreamPath.slice(DIRECT_PREFIX.length)
    if (!rawObject || rawObject.includes('//') || rawObject.endsWith('/')) {
      return { allowed: false, status: 403, reason: 'Invalid object path.' }
    }
    const decodedObject = safeDecode(rawObject)
    if (hasUnsafeEncodingOrTraversal(rawObject, decodedObject)) {
      return { allowed: false, status: 403, reason: 'Unsafe object path.' }
    }
    if (!isAllowedObjectName(decodedObject)) {
      return { allowed: false, status: 403, reason: `Object "${decodedObject}" is outside the allowlist.` }
    }
    const q = parseStrictQuery(rawQuery, ALLOWED_OBJECT_QUERY_PARAMS)
    if (!q.ok) {
      return { allowed: false, status: 403, reason: q.reason }
    }
    return {
      allowed: true,
      kind: 'object',
      objectName: decodedObject,
      upstreamUrl: buildUpstreamUrl(upstreamPath, q.params),
    }
  }

  // 2. JSON API listing: /storage/v1/b/wz-nih-demo-shared/o?prefix=job/log/...
  if (upstreamPath === JSON_LIST_PATH) {
    const q = parseStrictQuery(rawQuery, ALLOWED_LIST_QUERY_PARAMS)
    if (!q.ok) {
      return { allowed: false, status: 403, reason: q.reason }
    }
    const prefix = q.params.get('prefix')
    if (!prefix || !prefix.startsWith('job/log/')) {
      return { allowed: false, status: 403, reason: `Listing prefix "${prefix ?? ''}" is outside job/log/.` }
    }
    const trimmed = prefix.endsWith('/') ? prefix.slice(0, -1) : prefix
    if (hasUnsafeEncodingOrTraversal(trimmed, trimmed)) {
      return { allowed: false, status: 403, reason: 'Unsafe listing prefix.' }
    }
    return {
      allowed: true,
      kind: 'list',
      prefix,
      upstreamUrl: buildUpstreamUrl(upstreamPath, q.params),
    }
  }

  // 3. JSON API object metadata: /storage/v1/b/wz-nih-demo-shared/o/<percent-encoded-name>
  if (upstreamPath.startsWith(JSON_OBJ_PREFIX)) {
    const rawEncodedName = upstreamPath.slice(JSON_OBJ_PREFIX.length)
    if (!rawEncodedName || rawEncodedName.includes('/')) {
      return { allowed: false, status: 403, reason: 'Object metadata name must be a single percent-encoded segment.' }
    }
    const decodedObject = safeDecode(rawEncodedName)
    if (hasUnsafeEncodingOrTraversal(rawEncodedName, decodedObject)) {
      return { allowed: false, status: 403, reason: 'Unsafe metadata object name.' }
    }
    if (!isAllowedObjectName(decodedObject)) {
      return { allowed: false, status: 403, reason: `Metadata for "${decodedObject}" is outside the allowlist.` }
    }
    const q = parseStrictQuery(rawQuery, ALLOWED_OBJECT_QUERY_PARAMS)
    if (!q.ok) {
      return { allowed: false, status: 403, reason: q.reason }
    }
    return {
      allowed: true,
      kind: 'metadata',
      objectName: decodedObject,
      upstreamUrl: buildUpstreamUrl(upstreamPath, q.params),
    }
  }

  return { allowed: false, status: 403, reason: 'Bucket or path is outside the allowlist.' }
}
