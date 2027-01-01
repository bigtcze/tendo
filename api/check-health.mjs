import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import Ajv2020 from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parse } from 'yaml'
import { readFile } from 'node:fs/promises'

// The contract is parsed from openapi.yaml, the single source. TENDO_CONTRACT_CACHE
// may point to a JSON copy written by the test harness. The copy is used only when
// its digest matches the YAML bytes read here; otherwise the YAML is parsed.
async function loadContract() {
  const text = await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8')
  const cache = process.env.TENDO_CONTRACT_CACHE
  if (cache) {
    try {
      const { digest, contract } = JSON.parse(await readFile(cache, 'utf8'))
      if (digest === createHash('sha256').update(text).digest('hex')) return contract
    } catch {
      // A missing or unreadable copy is not a verdict on the contract: parse the YAML below.
    }
  }
  return parse(text)
}

const contract = await loadContract()
const ajv = new Ajv2020({ strict: false })
addFormats(ajv)
for (const [name, schema] of Object.entries(contract.components.schemas)) {
  ajv.addSchema(schema, `#/components/schemas/${name}`)
}
const schemas = Object.fromEntries(
  Object.entries(contract.components.schemas).map(([name, schema]) => [name, ajv.compile(schema)]),
)

// assertBody validates against the documented media type. A response that
// documents both JSON and problem+json (POST /mcp 403) is checked against the
// media type the response or example actually carries.
function assertBody(path, status, body, method, actualMedia) {
  const responseSpec = contract.paths[path][method]?.responses[String(status)]
  assert.ok(responseSpec, `${path}: undocumented HTTP ${status}`)
  if (!responseSpec.content) {
    assert.equal(body, undefined, `${path} HTTP ${status} must have an empty body`)
    return
  }
  const declared = actualMedia?.split(';')[0].trim()
  const media = declared && responseSpec.content[declared]
    ? declared
    : responseSpec.content['application/json'] ? 'application/json' : 'application/problem+json'
  const schema = responseSpec.content[media]?.schema
  assert.ok(schema, `${path}: response schema missing`)
  const validate = ajv.compile(schema)
  assert.ok(
    validate(body),
    `${path} HTTP ${status} body invalid: ${JSON.stringify(validate.errors)}`,
  )
}

function cookieValues(value) {
  if (Array.isArray(value)) return value
  if (typeof value === 'string') return [value]
  return []
}

function assertFlowCookie(path, status, setCookie, clearing = false) {
  assert.equal(typeof setCookie, 'string', `${path} HTTP ${status} missing Set-Cookie`)
  const parts = setCookie.split(';').map(part => part.trim())
  const pair = parts.shift() ?? ''
  const separator = pair.indexOf('=')
  assert.ok(separator > 0, `${path} HTTP ${status} malformed flow cookie`)
  const name = pair.slice(0, separator)
  const value = pair.slice(separator + 1)
  assert.ok(['tendo_oidc', '__Host-tendo_oidc'].includes(name), `${path} HTTP ${status} unexpected flow cookie name`)
  const attributes = parts.map(attribute => attribute.toLowerCase())
  const requireAttribute = attribute => assert.ok(attributes.includes(attribute), `${path} flow cookie missing ${attribute}`)
  requireAttribute('path=/')
  requireAttribute('httponly')
  requireAttribute('samesite=lax')
  assert.ok(!attributes.some(attribute => attribute.startsWith('domain=')), `${path} flow cookie must not set Domain`)
  if (name.startsWith('__Host-')) requireAttribute('secure')
  const maxAge = attributes.find(attribute => attribute.startsWith('max-age='))
  assert.ok(maxAge, `${path} flow cookie missing Max-Age`)
  if (clearing) {
    assert.equal(value, '', `${path} flow clear must have an empty value`)
    assert.ok(['max-age=0', 'max-age=-1'].includes(maxAge), `${path} flow clear must have a clearing Max-Age`)
  } else {
    assert.match(value, /^[A-Za-z0-9_-]{43}$/, `${path} flow cookie value must be 43 base64url characters`)
    assert.equal(maxAge, 'max-age=600', `${path} flow cookie must have Max-Age=600`)
    const expires = attributes.find(attribute => attribute.startsWith('expires='))
    if (expires) assert.ok(Number.isFinite(Date.parse(expires.slice('expires='.length))), `${path} flow cookie has invalid Expires`)
  }
}

function assertPendingCookie(path, status, setCookie, clearing = false) {
  assert.equal(typeof setCookie, 'string', `${path} HTTP ${status} missing Set-Cookie`)
  const parts = setCookie.split(';').map(part => part.trim())
  const pair = parts.shift() ?? ''
  const separator = pair.indexOf('=')
  assert.ok(separator > 0, `${path} HTTP ${status} malformed pending cookie`)
  const name = pair.slice(0, separator)
  const value = pair.slice(separator + 1)
  assert.ok(['tendo_oidc_pending', '__Host-tendo_oidc_pending'].includes(name), `${path} HTTP ${status} unexpected pending cookie name`)
  const attributes = parts.map(attribute => attribute.toLowerCase())
  const requireAttribute = attribute => assert.ok(attributes.includes(attribute), `${path} pending cookie missing ${attribute}`)
  requireAttribute('path=/')
  requireAttribute('httponly')
  requireAttribute('samesite=lax')
  assert.ok(!attributes.some(attribute => attribute.startsWith('domain=')), `${path} pending cookie must not set Domain`)
  if (name.startsWith('__Host-')) requireAttribute('secure')
  const maxAge = attributes.find(attribute => attribute.startsWith('max-age='))
  assert.ok(maxAge, `${path} pending cookie missing Max-Age`)
  if (clearing) {
    assert.equal(value, '', `${path} pending clear must have an empty value`)
    assert.ok(['max-age=0', 'max-age=-1'].includes(maxAge), `${path} pending clear must have a clearing Max-Age`)
  } else {
    assert.match(value, /^[A-Za-z0-9_-]{43}$/, `${path} pending cookie value must be 43 base64url characters`)
    assert.equal(maxAge, 'max-age=600', `${path} pending cookie must have Max-Age=600`)
  }
}

function assertSessionCookie(path, status, setCookie, clearing = Number(status) !== 201) {
  if (Array.isArray(setCookie)) {
    assert.equal(setCookie.length, 1, `${path} HTTP ${status} expected one session cookie`)
    setCookie = setCookie[0]
  }
  assert.equal(typeof setCookie, 'string', `${path} HTTP ${status} missing Set-Cookie`)
  const [pair, ...attributes] = setCookie.split(';').map(part => part.trim())
  const [name, value = ''] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)]
  assert.ok(['tendo_session', '__Host-tendo_session'].includes(name), `${path} HTTP ${status} unexpected cookie name ${name}`)
  const lower = attributes.map(attribute => attribute.toLowerCase())
  assert.ok(lower.includes('httponly'), `${path} HTTP ${status} cookie must be HttpOnly`)
  assert.ok(lower.includes('samesite=lax'), `${path} HTTP ${status} cookie must be SameSite=Lax`)
  assert.ok(lower.includes('path=/'), `${path} HTTP ${status} cookie must have Path=/`)
  assert.ok(!lower.some(attribute => attribute.startsWith('domain=')), `${path} HTTP ${status} cookie must not set Domain`)
  if (name.startsWith('__Host-')) assert.ok(lower.includes('secure'), `${path} HTTP ${status} __Host- cookie must be Secure`)
  if (clearing) {
    assert.equal(value, '', `${path} HTTP ${status} clearing cookie must be empty`)
    assert.ok(lower.includes('max-age=0'), `${path} HTTP ${status} clearing cookie must have Max-Age=0`)
  } else {
    assert.match(value, /^[A-Za-z0-9_-]{43}$/, `${path} HTTP ${status} cookie value must be 43 base64url characters`)
    assert.ok(lower.includes('max-age=2592000'), `${path} HTTP ${status} cookie must have a 30-day Max-Age`)
  }
}

const mcpConsentRequestPrefix = '/api/v1/mcp/authorization-requests/'
const mcpConsentDecisionURL = /^\/api\/v1\/mcp\/authorization-requests\/([^/]+)\/decision$/
const mcpConsentHandle = /^[A-Za-z0-9_-]{43}$/

// assertMcpConsentCookie checks the browser binding of one pending MCP consent
// (SetMcpConsentCookie, ClearMcpConsentCookie). Its Path is the request's own
// /api/v1/mcp/authorization-requests/<handle>, so the handle the response is
// about must be known: from the authorize Location, or from the concrete
// decision URL a fixture records next to its path template.
function assertMcpConsentCookie(path, status, setCookie, handle, clearing) {
  const cookies = cookieValues(setCookie)
  assert.equal(cookies.length, 1, `${path} HTTP ${status} must send exactly one consent binding cookie`)
  const [pair, ...rest] = cookies[0].split(';').map(part => part.trim())
  const separator = pair.indexOf('=')
  assert.ok(separator > 0, `${path} HTTP ${status} malformed consent binding cookie`)
  const name = pair.slice(0, separator)
  const value = pair.slice(separator + 1)
  assert.ok(['tendo_mcp_consent', '__Secure-tendo_mcp_consent'].includes(name), `${path} HTTP ${status} unexpected consent cookie name ${name}`)
  const attributes = rest.map(attribute => attribute.toLowerCase())
  const requireAttribute = attribute => assert.ok(attributes.includes(attribute), `${path} HTTP ${status} consent cookie missing ${attribute}`)
  requireAttribute('httponly')
  requireAttribute('samesite=lax')
  assert.equal(attributes.includes('secure'), name.startsWith('__Secure-'), `${path} HTTP ${status} consent cookie Secure must match its __Secure- name`)
  assert.ok(!attributes.some(attribute => attribute.startsWith('domain=')), `${path} HTTP ${status} consent cookie must not set Domain`)
  const paths = rest.filter(attribute => attribute.toLowerCase().startsWith('path=')).map(attribute => attribute.slice('path='.length))
  assert.deepEqual(paths, [`${mcpConsentRequestPrefix}${handle}`], `${path} HTTP ${status} consent cookie Path must be its own request`)
  const maxAge = attributes.filter(attribute => attribute.startsWith('max-age='))
  assert.equal(maxAge.length, 1, `${path} HTTP ${status} consent cookie needs one Max-Age`)
  if (clearing) {
    assert.equal(value, '', `${path} HTTP ${status} consent clear must have an empty value`)
    assert.equal(maxAge[0], 'max-age=0', `${path} HTTP ${status} consent clear must have Max-Age=0`)
  } else {
    assert.match(value, /^[A-Za-z0-9_-]{43}$/, `${path} HTTP ${status} consent binding must be 43 base64url characters`)
    assert.equal(maxAge[0], 'max-age=300', `${path} HTTP ${status} consent binding must have Max-Age=300`)
  }
}

// assertMcpConsentResponse applies the consent cookie rules of the two
// responses that carry one. Authorize sets the binding only on a success
// redirect (#request=<handle>); a refusal (#error=) sets no cookie. The decision
// clears the binding of a well-formed handle on 200 and 404.
function assertMcpConsentResponse(path, status, headers, cookieName, url) {
  if (cookieName === 'SetMcpConsentCookie') {
    const handle = /^\/connect#request=([A-Za-z0-9_-]{43})$/.exec(headers.location ?? '')?.[1]
    if (!handle) {
      assert.equal(headers['set-cookie'], undefined, `${path} HTTP ${status} refusal must not set a consent cookie`)
      return
    }
    assertMcpConsentCookie(path, status, headers['set-cookie'], handle, false)
    return
  }
  const handle = mcpConsentDecisionURL.exec(url ?? '')?.[1]
  assert.ok(handle, `${path} HTTP ${status} fixture needs url, the decision request path without origin or query, to check the consent clear (got ${url})`)
  if (!mcpConsentHandle.test(handle)) {
    // A malformed handle has no Path Tendo ever issued, so nothing is cleared.
    assert.equal(headers['set-cookie'], undefined, `${path} HTTP ${status} malformed handle must not clear a cookie`)
    return
  }
  assertMcpConsentCookie(path, status, headers['set-cookie'], handle, true)
}

function assertResponse(path, status, body, method, headers = {}, { url } = {}) {
  const normalizedHeaders = Object.fromEntries(
    Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]),
  )
  headers = normalizedHeaders
  const responseSpec = contract.paths[path][method]?.responses[String(status)]
  assert.ok(responseSpec, `${path}: undocumented HTTP ${status}`)
  const expectedMedia = Object.keys(responseSpec.content ?? {})
  if (expectedMedia.length) {
    const actualMedia = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
    assert.ok(expectedMedia.includes(actualMedia), `${path} HTTP ${status} wrong media type: ${actualMedia || '(missing)'}`)
  }
  const requestId = headers['x-request-id']
  if (responseSpec.headers?.['X-Request-ID']) {
    assert.ok(
      /^[A-Za-z0-9._-]{1,64}$/.test(requestId ?? ''),
      `${path} HTTP ${status} invalid request ID ${requestId ?? '(missing)'}`,
    )
  }
  if (responseSpec.headers?.['Cache-Control']) {
    // The documented value is the one the response declares; the default is no-store.
    const documented = responseSpec.headers['Cache-Control'].schema?.const ?? 'no-store'
    assert.equal(headers['cache-control'], documented, `${path} HTTP ${status} cache-control must be ${documented}`)
  }
  if (responseSpec.headers?.ETag) {
    assert.ok(
      typeof headers.etag === 'string' && headers.etag.length > 0,
      `${path} HTTP ${status} missing ETag`,
    )
    const etagPattern = responseSpec.headers.ETag.schema?.pattern
    if (etagPattern) {
      assert.match(
        headers.etag,
        new RegExp(etagPattern),
        `${path} HTTP ${status} ETag does not match its documented pattern`,
      )
    }
  }
  const cookieHeader = responseSpec.headers?.['Set-Cookie']
  const cookieRef = cookieHeader?.$ref
  const cookieName = cookieRef?.split('/').pop()
  if (cookieName === 'SetMcpConsentCookie' || cookieName === 'ClearMcpConsentCookie') {
    assertMcpConsentResponse(path, status, headers, cookieName, url)
  } else if (cookieRef && path === '/api/v1/auth/oidc/identity') {
    // On authenticated routes this header describes a stale session clear; a valid
    // session response must not emit any cookie.
    if (headers['set-cookie'] !== undefined) assertSessionCookie(path, status, headers['set-cookie'])
  } else if (cookieRef) {
    const cookieSpec = contract.components.headers[cookieRef.split('/').pop()]
    if (cookieSpec.required === true || headers['set-cookie'] !== undefined) {
      // A session-setting response carries the secret. Logout (204) and a stale
      // cookie clear send an empty value with Max-Age=0 instead.
      const clearing = cookieRef.split('/').pop() !== 'SetSessionCookie' || Number(status) === 204
      assertSessionCookie(path, status, headers['set-cookie'], clearing)
    }
  } else if (path === '/api/v1/auth/oidc/start' && status === 200) {
    assert.ok(cookieHeader, `${path} HTTP ${status} missing Set-Cookie contract declaration`)
    const cookies = cookieValues(headers['set-cookie'])
    assert.equal(cookies.length, 1, `${path} HTTP ${status} must set exactly one flow cookie`)
    assertFlowCookie(path,status,cookies[0],false)
  } else if (cookieHeader && path === '/api/v1/auth/oidc/start') {
    const cookies = cookieValues(headers['set-cookie'])
    assert.equal(cookies.length, 1, `${path} HTTP ${status} must set exactly one flow cookie`)
    assertFlowCookie(path,status,cookies[0],false)
  } else if (cookieHeader && path === '/api/v1/auth/oidc/callback') {
    const cookies = cookieValues(headers['set-cookie'])
    assert.ok(
      cookies.length >= 1 && cookies.length <= 2,
      `${path} HTTP ${status} must clear flow cookie and may set session cookie`,
    )
    const flow = cookies.find(value => /^(tendo_oidc|__Host-tendo_oidc)=/.test(value))
    assert.ok(flow, `${path} HTTP ${status} missing flow cookie clear`)
    assertFlowCookie(path,status,flow,true)
    const sessionCookies = cookies.filter(value => /^(tendo_session|__Host-tendo_session)=/.test(value))
    const pendingCookies = cookies.filter(value => /^(tendo_oidc_pending|__Host-tendo_oidc_pending)=/.test(value))
    assert.ok(pendingCookies.length <= 1, `${path} HTTP ${status} sends several pending cookies`)
    assert.equal(cookies.length, 1 + sessionCookies.length + pendingCookies.length, `${path} HTTP ${status} sends an undocumented cookie`)
    assert.equal(cookies.filter(value => /^(tendo_oidc|__Host-tendo_oidc)=/.test(value)).length, 1)
    if (sessionCookies[0]) assertSessionCookie(path, 201, sessionCookies[0])
    if (pendingCookies[0]) assertPendingCookie(path, status, pendingCookies[0], false)
  } else if (path === '/api/v1/auth/oidc/pending' && status === 204) {
    const cookies = cookieValues(headers['set-cookie'])
    assert.equal(cookies.length, 1, `${path} HTTP ${status} must clear exactly one pending cookie`)
    assertPendingCookie(path, status, cookies[0], true)
  } else if ((path === '/api/v1/auth/oidc/pending/account' || path === '/api/v1/auth/oidc/pending/link') && status === 201) {
    const cookies = cookieValues(headers['set-cookie'])
    assert.equal(cookies.length, 2, `${path} HTTP ${status} must clear the pending cookie and set the session cookie`)
    const cleared = cookies.filter(value => /^(tendo_oidc_pending|__Host-tendo_oidc_pending)=/.test(value))
    const session = cookies.filter(value => /^(tendo_session|__Host-tendo_session)=/.test(value))
    assert.equal(cleared.length, 1, `${path} HTTP ${status} must clear the pending cookie`)
    assert.equal(session.length, 1, `${path} HTTP ${status} must set the session cookie`)
    assertPendingCookie(path, status, cleared[0], true)
    assertSessionCookie(path, 201, session[0])
  } else if ((path === '/api/v1/auth/oidc/pending/account' || path === '/api/v1/auth/oidc/pending/link') && status === 409) {
    const cookies = cookieValues(headers['set-cookie'])
    if (cookies.length) {
      assert.equal(cookies.length, 1, `${path} HTTP ${status} may only clear the pending cookie`)
      assertPendingCookie(path, status, cookies[0], true)
    }
  } else if (path === '/api/v1/auth/oidc/account/discard' && status === 200) {
    const cookies = cookieValues(headers['set-cookie'])
    assert.equal(cookies.length, 2, `${path} HTTP ${status} must clear the session cookie and set the pending cookie`)
    const cleared = cookies.filter(value => /^(tendo_session|__Host-tendo_session)=/.test(value))
    const pending = cookies.filter(value => /^(tendo_oidc_pending|__Host-tendo_oidc_pending)=/.test(value))
    assert.equal(cleared.length, 1, `${path} HTTP ${status} must clear the session cookie`)
    assert.equal(pending.length, 1, `${path} HTTP ${status} must set the pending cookie`)
    assertSessionCookie(path, status, cleared[0])
    assertPendingCookie(path, status, pending[0], false)
  } else assert.equal(headers['set-cookie'], undefined, `${path} HTTP ${status} sends an undocumented Set-Cookie`)
  if (responseSpec.headers?.['Referrer-Policy']) assert.equal(headers['referrer-policy'], 'no-referrer')
  if (status === 303) {
    assert.equal(headers['referrer-policy'], 'no-referrer', `${path} HTTP 303 must set Referrer-Policy`)
    assert.ok(headers.location, `${path} HTTP 303 missing Location`)
  }
  if (responseSpec.headers?.Location) {
    const locationSchema = responseSpec.headers.Location.schema ?? {}
    if (locationSchema.const !== undefined) {
      assert.equal(
        headers.location,
        locationSchema.const,
        `${path} HTTP ${status} has invalid Location`,
      )
    }
    else {
      assert.ok(headers.location, `${path} HTTP ${status} missing Location`)
      if (locationSchema.pattern) assert.match(headers.location, new RegExp(locationSchema.pattern), `${path} HTTP ${status} has invalid Location`)
    }
  }
  assertBody(path, status, body, method, headers['content-type'])
  if (path === '/api/v1/auth/oidc' && method === 'get' && status === 200) {
    assert.equal(typeof body.enabled, 'boolean', `${path} enabled must be boolean`)
    assert.equal(Object.hasOwn(body, 'displayName'), body.enabled, `${path} displayName must be present exactly when enabled`)
    if (body.enabled) assert.equal(typeof body.displayName, 'string', `${path} displayName must be a string`)
  }
  if (path === '/api/v1/auth/oidc/callback' && status === 303) {
    assert.equal(body, undefined, `${path} HTTP 303 must have an empty body`)
  }
  if (body && typeof body === 'object' && 'status' in body && expectedMedia.includes('application/problem+json')) {
    assert.equal(body.status, Number(status), `${path} HTTP ${status} problem status does not match HTTP status`)
  }
  if (path === '/api/v1/households/{householdId}/items/summary' && Number(status) === 200) {
    assert.equal(headers.etag, undefined, `${path} HTTP 200 must not include ETag`)
    assert.equal(headers['cache-control'], 'no-store', `${path} HTTP 200 cache-control must be no-store`)
    const counters = ['needsAttention', 'inProgress', 'waiting', 'upcoming', 'paused', 'done', 'archived']
    assert.equal(body.total, counters.reduce((sum, name) => sum + body[name], 0), `${path} HTTP 200 total must equal the sum of its counters`)
  }
}

for (const [path, pathItem] of Object.entries(contract.paths)) {
  for (const [method, operation] of Object.entries(pathItem)) {
    if (!operation?.responses) continue
    for (const [status, response] of Object.entries(operation.responses)) {
      for (const [media, content] of Object.entries(response.content ?? {})) {
        if (content.example) assertBody(path, Number(status), content.example, method, media)
        const schemaName = content.schema?.$ref?.split('/').at(-1)
        assert.ok(schemaName && schemas[schemaName], `${path} ${method} ${status} ${media}: response schema missing`)
      }
    }
  }
}

const fixturePath = process.argv[2] ?? process.env.API_RESPONSE_FIXTURES
assert.ok(
  fixturePath || process.env.API_REQUIRE_OPERATION_COVERAGE !== '1',
  'API_REQUIRE_OPERATION_COVERAGE=1 requires captured responses (argument or API_RESPONSE_FIXTURES)',
)
if (fixturePath) {
  const fixtures = JSON.parse(await readFile(fixturePath, 'utf8'))
  assert.ok(Array.isArray(fixtures), 'response fixtures must be a JSON array')
  for (const fixture of fixtures) {
    const headers = Object.fromEntries(
      Object.entries(fixture.headers ?? {}).map(([key, value]) => [key.toLowerCase(), value]),
    )
    assertResponse(fixture.path, fixture.status, fixture.body, fixture.method.toLowerCase(), headers, { url: fixture.url })
  }
  if (process.env.API_REQUIRE_OPERATION_COVERAGE === '1') {
    const captured = new Map()
    for (const fixture of fixtures) {
      const operation = contract.paths[fixture.path]?.[fixture.method.toLowerCase()]
      if (operation?.operationId) {
        if (!captured.has(operation.operationId)) captured.set(operation.operationId, new Set())
        captured.get(operation.operationId).add(Number(fixture.status))
      }
    }
    const exemptionValues = (process.env.API_OPERATION_COVERAGE_EXEMPTIONS ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean)
      .map(value => value.split(':', 2))
    const exemptions = Object.fromEntries(exemptionValues)
    const scopeValues = (process.env.API_OPERATION_COVERAGE_SCOPE ?? '')
      .split(',')
      .map(value => value.trim())
      .filter(Boolean)
    const scope = new Set(scopeValues)
    const operationIds = Object.values(contract.paths).flatMap(pathItem =>
      Object.values(pathItem)
        .map(operation => operation?.operationId)
        .filter(Boolean),
    )
    const knownIds = new Set(operationIds)
    assert.deepEqual(
      [...scope].filter(operationId => !knownIds.has(operationId)),
      [],
      'coverage scope contains unknown operationId',
    )
    assert.deepEqual(
      Object.keys(exemptions).filter(operationId => !knownIds.has(operationId)),
      [],
      'coverage exemption contains unknown operationId',
    )
    if (scope.size === 0) {
      const missing = [...knownIds].filter(
        operationId => !captured.has(operationId) && !exemptions[operationId],
      )
      assert.deepEqual(missing, [], 'OpenAPI operations have no captured HTTP response')
    }
    const failures = Object.values(contract.paths).flatMap(pathItem => Object.values(pathItem))
      .filter(operation => operation?.operationId && (scope.size === 0 || scope.has(operation.operationId)))
      .flatMap(operation => {
        const statuses = captured.get(operation.operationId) ?? new Set()
        const declared = Object.keys(operation.responses ?? {}).map(Number)
        const successful = declared.filter(status => status >= 200 && status < 300)
        if (successful.length === 0) {
          successful.push(...declared.filter(status => status >= 300 && status < 400))
        }
        const critical = declared.filter(
          status => status >= 400 && [400, 401, 403, 404, 409, 412, 422, 428].includes(status),
        )
        if (critical.length === 0) {
          critical.push(...declared.filter(status => status >= 400))
        }
        const exemption = exemptions[operation.operationId]
        assert.ok(
          !exemption || String(exemption).trim().length > 0,
          `${operation.operationId} coverage exemption requires a reason`,
        )
        if (exemption) {
          assert.ok(
            statuses.size > 0,
            `${operation.operationId} exemption cannot replace a captured response`,
          )
        }
        return [
          ...(successful.length && !successful.some(status => statuses.has(status)) ? [`${operation.operationId}:success`] : []),
          ...(critical.length && !critical.some(status => statuses.has(status)) && !exemption ? [`${operation.operationId}:critical-error`] : []),
        ]
      })
    assert.deepEqual(failures, [], `OpenAPI operation response coverage incomplete: ${failures.join(', ')}`)
  }
}

const setupOrigin = process.env.SETUP_URL ?? process.env.CONTRACT_SETUP_ORIGIN
if (setupOrigin) {
  const token = process.env.SETUP_TOKEN
  const setupRequest = {
    login: process.env.SETUP_LOGIN ?? 'contract-smoke-owner',
    password: process.env.SETUP_PASSWORD ?? 'contract-smoke-passphrase-unique',
    householdName: process.env.SETUP_HOUSEHOLD_NAME ?? 'Contract smoke household',
    timezone: process.env.SETUP_TIMEZONE ?? 'UTC',
  }
  const response = await fetch(new URL('/api/v1/auth/setup', setupOrigin), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Origin: setupOrigin, ...(token ? { 'X-Tendo-Setup-Token': token } : {}) },
    body: JSON.stringify(setupRequest),
    signal: AbortSignal.timeout(3000),
  })
  const headers = Object.fromEntries(response.headers.entries())
  const raw = await response.text()
  const body = raw ? JSON.parse(raw) : undefined
  assertResponse('/api/v1/auth/setup', response.status, body, 'put', headers)
}

const healthOrigin = process.env.RUNTIME_HEALTH_ORIGIN
if (healthOrigin) {
  for (const [path, expectedCodes] of [['/health/live', [200]], ['/health/ready', process.env.RUNTIME_HEALTH_EXPECT === 'unavailable' ? [503] : [200]]]) {
    const response = await fetch(new URL(path, healthOrigin), { headers: { 'X-Request-ID': 'contract-smoke_01' }, signal: AbortSignal.timeout(3000) })
    assert.ok(expectedCodes.includes(response.status), `${path}: unexpected HTTP ${response.status}`)
    const expectedMediaType = response.status === 503 ? 'application/problem+json' : 'application/json'
    assert.equal(response.headers.get('content-type')?.split(';')[0], expectedMediaType)
    const requestId = response.headers.get('x-request-id')
    assert.ok(/^[A-Za-z0-9._-]{1,64}$/.test(requestId ?? ''), `${path}: invalid request ID ${requestId}`)
    assert.equal(requestId, 'contract-smoke_01')
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const body = await response.json()
    assertResponse(path, response.status, body, 'get', Object.fromEntries(response.headers.entries()))
    if (response.status === 503) assert.deepEqual(body, { type: 'about:blank', title: 'Service Unavailable', status: 503 })
    else assert.deepEqual(body, { status: 'ok' })
  }
}
