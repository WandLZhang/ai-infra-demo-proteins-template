// Token lifetime and caching helpers for the Cloud Run front door.
// Reads the JWT exp claim for ID tokens and refreshes whenever less than 5 minutes remain.

export const ID_TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000
export const ACCESS_TOKEN_REFRESH_BUFFER_MS = 60 * 1000
export const FALLBACK_ID_TOKEN_TTL_MS = 5 * 60 * 1000

/**
 * Decode the exp claim from a JWT and return it in epoch milliseconds,
 * or null if the token is not a valid JWT with a numeric exp claim.
 */
export function parseJwtExpMs(token) {
  if (typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3 || !parts[1]) return null
  try {
    const json = Buffer.from(parts[1], 'base64url').toString('utf8')
    const payload = JSON.parse(json)
    if (typeof payload?.exp !== 'number' || !Number.isFinite(payload.exp) || payload.exp <= 0) {
      return null
    }
    return payload.exp * 1000
  } catch {
    return null
  }
}

/**
 * Return true if a cached token entry has at least bufferMs left before expiry.
 */
export function isTokenUsable(entry, nowMs = Date.now(), bufferMs = ID_TOKEN_REFRESH_BUFFER_MS) {
  if (!entry || typeof entry.token !== 'string' || !entry.token) return false
  if (typeof entry.expiresAtMs !== 'number' || !Number.isFinite(entry.expiresAtMs)) return false
  return nowMs + bufferMs < entry.expiresAtMs
}

/**
 * Create an in-memory cache for GCS access tokens and Cloud Run ID tokens.
 */
export function createTokenCache({ fetchAccessToken, fetchIdToken, now = () => Date.now() }) {
  let cachedAccess = null
  let cachedId = null

  return {
    async getAccessToken({ forceRefresh = false } = {}) {
      if (!forceRefresh && isTokenUsable(cachedAccess, now(), ACCESS_TOKEN_REFRESH_BUFFER_MS)) {
        return cachedAccess.token
      }
      const result = await fetchAccessToken()
      const token = typeof result === 'string' ? result : result.token
      const expiresInSec = typeof result === 'object' && result !== null && Number.isFinite(result.expiresInSec)
        ? result.expiresInSec
        : 45 * 60
      cachedAccess = {
        token,
        expiresAtMs: now() + Math.max(0, expiresInSec) * 1000,
      }
      return token
    },

    invalidateAccessToken() {
      cachedAccess = null
    },

    async getIdToken(audience, { forceRefresh = false } = {}) {
      if (
        !forceRefresh &&
        cachedId &&
        cachedId.audience === audience &&
        isTokenUsable(cachedId, now(), ID_TOKEN_REFRESH_BUFFER_MS)
      ) {
        return cachedId.token
      }
      const token = await fetchIdToken(audience)
      const expMs = parseJwtExpMs(token)
      const expiresAtMs = expMs !== null ? expMs : now() + FALLBACK_ID_TOKEN_TTL_MS
      cachedId = { token, audience, expiresAtMs }
      return token
    },

    invalidateIdToken(audience) {
      if (!audience || cachedId?.audience === audience) {
        cachedId = null
      }
    },
  }
}
