import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'
import { httpMethods, operationParameters, resolve } from './openapi-doc.mjs'

// Structural rules from .agents/API_CONTRACT.md that every operation must keep.
// Each exception names its operation or value and why it is allowed; an
// exception that is no longer needed fails the sweep, so the list cannot go
// stale.

const strongETag = '^"[1-9][0-9]*"$'

// PUT, PATCH or DELETE on a path whose GET has an ETag, but which take no
// If-Match.
const ifMatchExceptions = new Map([
  ['createInitialOwner', 'one-time setup; the setup ETag marks the setup state, not a resource version, and the setup token authorizes the write'],
  ['updateSession', 'the default household is a last-write-wins navigation hint; the session ETag identifies the session, not this body'],
  ['deleteSession', 'sign-out needs no precondition: it is idempotent and succeeds without a cookie'],
  ['transferMemberPerson', 'both subject versions are named in the body; a stale one is 412'],
  ['assignAdminHouseholdAccount', 'creates a membership or replays the same role idempotently; changing a role is the PATCH, which takes If-Match'],
])

// Enum and const wire values that are not lowercase snake_case. A rule with
// `where` applies only at locations matching it.
const wireValueExceptions = [
  {
    value: /^tendo:(read|write)( tendo:(read|write))*$/,
    reason: 'OAuth scope tokens and space-separated scope strings (RFC 6749 section 3.3); declared deviation in ADR 0023',
  },
  { value: /^Bearer$/, where: /\/McpTokenResponse\/properties\/token_type$/, reason: 'OAuth 2.0 token type (RFC 6750)' },
  { value: /^S256$/, where: /(code_challenge_methods_supported\/items|\/oauth\/authorize\/get\/parameters\/\d+\/schema)$/, reason: 'PKCE challenge method (RFC 7636)' },
  { value: /^2\.0$/, where: /\/McpJsonRpcMessage\/properties\/jsonrpc$/, reason: 'JSON-RPC 2.0 version marker' },
  { value: /^Tendo$/, where: /\/McpProtectedResourceMetadata\/properties\/resource_name$/, reason: 'the product name shown as the RFC 9728 resource_name' },
  { value: /^[a-z][A-Za-z0-9]*$/, where: /\/properties\/(field|parameter)$/, reason: 'names a camelCase request field or query parameter' },
]

export function structuralViolations(doc) {
  const out = []
  const operationIds = new Map()
  const usedIfMatchExceptions = new Set()
  const usedWireValueExceptions = new Set()
  for (const [path, pathItem] of Object.entries(doc.paths)) {
    for (const method of httpMethods) {
      const op = pathItem[method]
      if (!op) continue
      const label = `${method.toUpperCase()} ${path}`
      if (!/^[a-z][A-Za-z0-9]*$/.test(op.operationId ?? '')) out.push(`${label}: missing or non-camelCase operationId`)
      else if (operationIds.has(op.operationId)) out.push(`${label}: operationId ${op.operationId} also used by ${operationIds.get(op.operationId)}`)
      else operationIds.set(op.operationId, label)
      if (!Array.isArray(op.tags) || op.tags.length === 0) out.push(`${label}: no tags`)
      if (!Array.isArray(op.security)) out.push(`${label}: security not declared`)
      const params = [...operationParameters(doc, pathItem, op).values()]

      if (path.startsWith('/api/v1/')) {
        for (const [status, raw] of Object.entries(op.responses ?? {})) {
          if (Number(status) < 400) continue
          const media = Object.keys(resolve(doc, raw).content ?? {})
          if (media.length !== 1 || media[0] !== 'application/problem+json') out.push(`${label}: ${status} must be application/problem+json only, has ${media.join(', ') || 'no content'}`)
        }
      }

      const listSchema = resolve(doc, resolve(doc, op.responses?.['200'])?.content?.['application/json']?.schema)
      if (method === 'get' && path.startsWith('/api/v1/') && [listSchema?.type].flat().includes('array')) out.push(`${label}: a collection must be an {items, nextCursor} object, not a bare array`)
      if (method === 'get' && listSchema?.properties?.items?.type === 'array') {
        const limit = params.find(parameter => parameter.in === 'query' && parameter.name === 'limit')
        const cursor = params.find(parameter => parameter.in === 'query' && parameter.name === 'cursor')
        if (!limit || limit.required || limit.schema?.type !== 'integer' || limit.schema.minimum !== 1 || !(limit.schema.maximum <= 100)) out.push(`${label}: list needs an optional integer limit with minimum 1 and maximum at most 100`)
        if (!cursor || cursor.required || cursor.schema?.type !== 'string') out.push(`${label}: list needs an optional string cursor`)
        if (!(listSchema.required ?? []).includes('items') || !listSchema.properties.nextCursor) out.push(`${label}: list response needs required items and a nextCursor`)
      }

      if (method !== 'get') {
        // PUT, PATCH and DELETE on a versioned resource need If-Match; any write
        // that takes If-Match (also the completion POST) must take it strictly.
        const versioned = ['put', 'patch', 'delete'].includes(method) &&
          Object.values(pathItem.get?.responses ?? {}).some(response => Object.keys(resolve(doc, response)?.headers ?? {}).some(name => name.toLowerCase() === 'etag'))
        const ifMatch = params.find(parameter => parameter.in === 'header' && parameter.name.toLowerCase() === 'if-match')
        if (ifMatchExceptions.has(op.operationId)) {
          if (versioned) usedIfMatchExceptions.add(op.operationId)
          if (ifMatch) out.push(`${label}: takes If-Match, so drop its exception`)
        } else if (versioned || ifMatch) {
          if (!ifMatch?.required || ifMatch.schema?.pattern !== strongETag) out.push(`${label}: needs a required strong If-Match (${strongETag})`)
          if (!op.responses?.['412'] || !op.responses?.['428']) out.push(`${label}: If-Match write must document 412 and 428`)
        }
      }
    }
  }

  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) return node.forEach((child, index) => walk(child, `${where}/${index}`))
    const values = [...(Array.isArray(node.enum) ? node.enum : []), ...(node.const !== undefined ? [node.const] : [])]
    for (const value of values) {
      if (typeof value !== 'string' || /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/.test(value)) continue
      const index = wireValueExceptions.findIndex(rule => (rule.value ? rule.value.test(value) : true) && (rule.where ? rule.where.test(where) : true))
      if (index < 0) out.push(`${where}: wire value ${JSON.stringify(value)} is not lowercase snake_case`)
      else usedWireValueExceptions.add(index)
    }
    for (const [key, child] of Object.entries(node)) if (key !== 'example' && key !== 'examples' && key !== 'headers') walk(child, `${where}/${key}`)
  }
  walk(doc.components.schemas, '#/components/schemas')
  walk(doc.components.parameters, '#/components/parameters')
  for (const [path, pathItem] of Object.entries(doc.paths)) walk(pathItem, `#/paths/${path}`)

  for (const operationId of ifMatchExceptions.keys()) {
    if (!usedIfMatchExceptions.has(operationId)) out.push(`If-Match exception ${operationId} matches no versioned write; remove it`)
  }
  wireValueExceptions.forEach((rule, index) => {
    if (!usedWireValueExceptions.has(index)) out.push(`wire value exception "${rule.reason}" matches nothing; remove it`)
  })
  return out
}

const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))

test('every operation keeps the structural API rules', () => {
  assert.deepEqual(structuralViolations(contract), [])
})

// Each mutation breaks one rule in a copy of the contract; the sweep must
// report it, so the empty result above is not vacuous.
test('the structural sweep reports each broken rule', () => {
  const op = (doc, path, method) => doc.paths[path][method]
  const items = '/api/v1/households/{householdId}/items'
  const item = '/api/v1/households/{householdId}/items/{itemId}'
  const withoutParam = (operation, suffix) => { operation.parameters = operation.parameters.filter(parameter => !String(parameter.$ref).endsWith(suffix)) }
  const withoutIfMatch = operation => { operation.parameters = operation.parameters.filter(parameter => parameter.name !== 'If-Match') }
  const ifMatchOf = operation => operation.parameters.find(parameter => parameter.name === 'If-Match')
  const completions = `${item}/completions`
  const mutations = {
    'non-camelCase operationId': doc => { delete op(doc, items, 'get').operationId },
    'also used by': doc => { op(doc, items, 'get').operationId = 'getItem' },
    'no tags': doc => { op(doc, items, 'get').tags = [] },
    'security not declared': doc => { delete op(doc, items, 'get').security },
    '404 must be application/problem+json': doc => {
      const response = op(doc, item, 'get').responses['404']
      response.content = { 'application/json': response.content['application/problem+json'] }
    },
    'not a bare array': doc => { op(doc, items, 'get').responses['200'].content['application/json'].schema = { type: 'array', items: { $ref: '#/components/schemas/Item' } } },
    [`GET ${items}: a collection must be an {items, nextCursor} object`]: doc => { op(doc, items, 'get').responses['200'].content['application/json'].schema = { type: ['array'], items: { $ref: '#/components/schemas/Item' } } },
    [`PATCH ${item}: needs a required strong If-Match`]: doc => {
      const headers = op(doc, item, 'get').responses['200'].headers
      headers.etag = headers.ETag
      delete headers.ETag
      withoutIfMatch(op(doc, item, 'patch'))
    },
    'optional integer limit': doc => withoutParam(op(doc, items, 'get'), '/Limit'),
    'optional string cursor': doc => withoutParam(op(doc, items, 'get'), '/Cursor'),
    'required items and a nextCursor': doc => { delete doc.components.schemas.ItemList.properties.nextCursor },
    'needs a required strong If-Match': doc => withoutIfMatch(op(doc, item, 'patch')),
    'must document 412 and 428': doc => { delete op(doc, item, 'patch').responses['428'] },
    [`POST ${completions}: needs a required strong If-Match`]: doc => { ifMatchOf(op(doc, completions, 'post')).required = false },
    'so drop its exception': doc => { op(doc, '/api/v1/session', 'patch').parameters.push(structuredClone(ifMatchOf(op(doc, item, 'patch')))) },
    'If-Match exception deleteSession matches no versioned write': doc => { delete doc.paths['/api/v1/session'].delete },
    'If-Match exception updateSession matches no versioned write': doc => { delete doc.paths['/api/v1/session'].get.responses['200'].headers.ETag },
    'is not lowercase snake_case': doc => { doc.components.schemas.WorkflowState.enum.push('onHold') },
    'wire value "Some-Field!"': doc => { doc.components.schemas.ValidationProblem.allOf[1].properties.field.enum = ['Some-Field!'] },
    'OAuth scope tokens and space-separated scope strings (RFC 6749 section 3.3); declared deviation in ADR 0023" matches nothing': doc => {
      const rename = node => {
        if (!node || typeof node !== 'object') return
        if (Array.isArray(node.enum)) node.enum = node.enum.map(value => (typeof value === 'string' ? value.replaceAll('tendo:', 'tendo_') : value))
        if (typeof node.const === 'string') node.const = node.const.replaceAll('tendo:', 'tendo_')
        Object.values(node).forEach(rename)
      }
      rename(doc)
    },
  }
  for (const [expected, mutate] of Object.entries(mutations)) {
    const mutated = structuredClone(contract)
    mutate(mutated)
    const violations = structuralViolations(mutated)
    assert.ok(violations.some(line => line.includes(expected)), `mutation "${expected}" not reported; got ${JSON.stringify(violations)}`)
  }
})
