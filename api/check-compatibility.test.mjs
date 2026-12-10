import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'
import { httpMethods, operationParameters, resolve } from './openapi-doc.mjs'

// The /api/v1 contract may only grow (.agents/API_CONTRACT.md "Contract-first").
// The baseline is the published v4.0.0 contract, vendored byte for byte so the
// check runs in a shallow CI checkout without tags. Its git blob ID pins it to
// `git rev-parse v4.0.0:api/openapi.yaml`; after a release, add that release's
// contract the same way and point `baselines` at it.
const baselines = [{ release: 'v4.0.0', file: 'compat/openapi-v4.0.0.yaml', blob: 'c31970d78610ba7099f2d74702963d9136adb5ca' }]

// What counts as a break. Request schemas must keep accepting everything they
// accepted; response schemas must not send anything a baseline client could
// not parse or stop sending a field it relied on. Adding a value to a response
// enum is treated as additive, like adding a response field.
const upperBounds = ['maxLength', 'maximum', 'exclusiveMaximum', 'maxItems', 'maxProperties']
const lowerBounds = ['minLength', 'minimum', 'exclusiveMinimum', 'minItems', 'minProperties']
const exactKeywords = ['pattern', 'format']
const schemeFields = ['type', 'in', 'name', 'scheme', 'bearerFormat', 'flows', 'openIdConnectUrl']

function typeSet(schema) {
  if (schema.type === undefined) return null
  return new Set(Array.isArray(schema.type) ? schema.type : [schema.type])
}

// narrower reports whether `to` accepts less than `from` for one bound keyword.
function narrower(keyword, from, to) {
  if (to === undefined) return false
  if (from === undefined) return true
  return upperBounds.includes(keyword) ? to < from : to > from
}

function compareTypes(ctx, base, cur, where, direction) {
  const baseTypes = typeSet(base)
  const curTypes = typeSet(cur)
  if (direction === 'request') {
    if (!baseTypes && curTypes) ctx.breaks.push(`${where}: type narrowed to ${[...curTypes]}`)
    if (baseTypes && curTypes) for (const type of baseTypes) if (!curTypes.has(type)) ctx.breaks.push(`${where}: type no longer accepts ${type}`)
  } else {
    if (baseTypes && !curTypes) ctx.breaks.push(`${where}: type widened from ${[...baseTypes]}`)
    if (baseTypes && curTypes) for (const type of curTypes) if (!baseTypes.has(type)) ctx.breaks.push(`${where}: type may now be ${type}`)
  }
}

function compareConstraints(ctx, base, cur, where, direction) {
  // A request may not accept less; a response may not send more.
  const [from, to] = direction === 'request' ? [base, cur] : [cur, base]
  for (const keyword of [...upperBounds, ...lowerBounds]) {
    if (narrower(keyword, from[keyword], to[keyword])) ctx.breaks.push(`${where}: ${keyword} ${direction === 'request' ? 'tightened' : 'loosened'}`)
  }
  for (const keyword of exactKeywords) {
    if (to[keyword] !== undefined && to[keyword] !== from[keyword]) ctx.breaks.push(`${where}: ${keyword} changed`)
  }
  if (direction === 'request' && base.additionalProperties !== false && cur.additionalProperties === false) {
    ctx.breaks.push(`${where}: unknown properties newly refused`)
  }
}

// compareSchema reports changes that break an existing client. Pairs of
// resolved schema objects already compared are skipped, which also ends
// recursion through reference cycles.
function compareSchema(ctx, rawBase, rawCur, where, direction) {
  const base = resolve(ctx.base, rawBase)
  const cur = resolve(ctx.cur, rawCur)
  if (!base || typeof base !== 'object') return
  if (!cur || typeof cur !== 'object') return ctx.breaks.push(`${where}: schema removed`)
  const seen = ctx.seen[direction]
  if (!seen.has(base)) seen.set(base, new Set())
  if (seen.get(base).has(cur)) return
  seen.get(base).add(cur)

  // Enum values: a request enum may only grow or be lifted; a response enum may
  // grow (additive, see above) but not be lifted. Removing a value is reported
  // in both directions, which is stricter than needed for a response-only enum.
  const curValues = cur.enum ?? (cur.const !== undefined ? [cur.const] : null)
  if (base.enum && curValues) for (const value of base.enum) if (!curValues.includes(value)) ctx.breaks.push(`${where}: enum value ${JSON.stringify(value)} removed`)
  if (base.enum && !curValues && direction === 'response') ctx.breaks.push(`${where}: enum lifted in a response`)
  if (!base.enum && base.const === undefined && curValues && direction === 'request') ctx.breaks.push(`${where}: values newly restricted to an enum`)
  if (base.const !== undefined && cur.const !== undefined && base.const !== cur.const) ctx.breaks.push(`${where}: const changed`)
  compareTypes(ctx, base, cur, where, direction)
  compareConstraints(ctx, base, cur, where, direction)

  for (const name of Object.keys(base.properties ?? {})) {
    if (!cur.properties?.[name]) ctx.breaks.push(`${where}.${name}: property removed`)
    else compareSchema(ctx, base.properties[name], cur.properties[name], `${where}.${name}`, direction)
  }
  const baseRequired = new Set(base.required ?? [])
  const curRequired = new Set(cur.required ?? [])
  if (direction === 'request') for (const name of curRequired) if (!baseRequired.has(name)) ctx.breaks.push(`${where}.${name}: newly required in a request`)
  if (direction === 'response') for (const name of baseRequired) if (!curRequired.has(name)) ctx.breaks.push(`${where}.${name}: no longer required in a response`)
  if (base.items) compareSchema(ctx, base.items, cur.items, `${where}[]`, direction)
  if (base.additionalProperties && typeof base.additionalProperties === 'object') {
    compareSchema(ctx, base.additionalProperties, cur.additionalProperties, `${where}{}`, direction)
  }
  for (const keyword of ['allOf', 'oneOf', 'anyOf']) {
    ;(base[keyword] ?? []).forEach((branch, index) => compareSchema(ctx, branch, cur[keyword]?.[index], `${where}.${keyword}[${index}]`, direction))
  }
}

function compareResponse(ctx, label, status, baseResponse, curResponse) {
  for (const [media, content] of Object.entries(baseResponse.content ?? {})) {
    if (!curResponse.content?.[media]) ctx.breaks.push(`${label}: response ${status} media ${media} removed`)
    else compareSchema(ctx, content.schema, curResponse.content[media].schema, `${label} ${status} ${media}`, 'response')
  }
  const curHeaders = new Map(Object.entries(curResponse.headers ?? {}).map(([name, header]) => [name.toLowerCase(), header]))
  for (const [name, rawHeader] of Object.entries(baseResponse.headers ?? {})) {
    const curHeader = curHeaders.get(name.toLowerCase())
    if (!curHeader) {
      ctx.breaks.push(`${label}: response ${status} header ${name} removed`)
      continue
    }
    const baseSchema = resolve(ctx.base, rawHeader)?.schema
    compareSchema(ctx, baseSchema, resolve(ctx.cur, curHeader)?.schema, `${label} ${status} header ${name}`, 'response')
  }
}

function compareOperation(ctx, label, basePathItem, baseOp, curPathItem, curOp) {
  const { base, cur } = ctx
  if (baseOp.operationId !== curOp.operationId) ctx.breaks.push(`${label}: operationId ${baseOp.operationId} renamed to ${curOp.operationId}`)
  if (JSON.stringify(baseOp.security ?? base.security) !== JSON.stringify(curOp.security ?? cur.security)) ctx.breaks.push(`${label}: security changed`)

  const baseParams = operationParameters(base, basePathItem, baseOp)
  const curParams = operationParameters(cur, curPathItem, curOp)
  for (const [key, parameter] of baseParams) {
    if (!curParams.has(key)) ctx.breaks.push(`${label}: parameter ${key} removed`)
    else compareSchema(ctx, parameter.schema, curParams.get(key).schema, `${label} parameter ${key}`, 'request')
  }
  for (const [key, parameter] of curParams) {
    if (parameter.required && !baseParams.get(key)?.required) ctx.breaks.push(`${label}: parameter ${key} is newly required`)
  }

  const baseBody = resolve(base, baseOp.requestBody)
  const curBody = resolve(cur, curOp.requestBody)
  if (baseBody && !curBody) ctx.breaks.push(`${label}: request body removed`)
  if (curBody?.required && !baseBody?.required) ctx.breaks.push(`${label}: request body is newly required`)
  for (const [media, content] of Object.entries(baseBody?.content ?? {})) {
    if (!curBody?.content?.[media]) ctx.breaks.push(`${label}: request media ${media} removed`)
    else compareSchema(ctx, content.schema, curBody.content[media].schema, `${label} request ${media}`, 'request')
  }

  for (const [status, rawResponse] of Object.entries(baseOp.responses ?? {})) {
    const curRaw = curOp.responses?.[status]
    if (!curRaw) ctx.breaks.push(`${label}: response ${status} removed`)
    else compareResponse(ctx, label, status, resolve(base, rawResponse), resolve(cur, curRaw))
  }
}

// compatibilityBreaks lists the changes from baseline to current that a client
// of baseline would notice as a break, for the kinds of change modelled above.
// An empty list means none of those were found.
export function compatibilityBreaks(base, cur) {
  const ctx = { base, cur, breaks: [], seen: { request: new Map(), response: new Map() } }
  for (const [path, basePathItem] of Object.entries(base.paths ?? {})) {
    for (const method of httpMethods) {
      const baseOp = basePathItem[method]
      if (!baseOp) continue
      const label = `${method.toUpperCase()} ${path}`
      const curPathItem = cur.paths?.[path]
      const curOp = curPathItem?.[method]
      if (!curOp) ctx.breaks.push(`${label}: operation removed`)
      else compareOperation(ctx, label, basePathItem, baseOp, curPathItem, curOp)
    }
  }
  for (const [name, scheme] of Object.entries(base.components?.securitySchemes ?? {})) {
    const curScheme = cur.components?.securitySchemes?.[name]
    const changed = !curScheme || schemeFields.some(field => JSON.stringify(scheme[field]) !== JSON.stringify(curScheme[field]))
    if (changed) ctx.breaks.push(`security scheme ${name} changed or removed`)
  }
  return ctx.breaks
}

const gitBlobID = bytes => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')

// The tag's own blob ID, when the tag is present locally (the local gate); a
// shallow CI checkout has no tags and relies on the pinned constant.
function taggedBlobID(release) {
  try {
    return execFileSync('git', ['rev-parse', '--verify', '--quiet', `${release}:api/openapi.yaml`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return null
  }
}

const current = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))

for (const baseline of baselines) {
  test(`the contract stays compatible with the published ${baseline.release} contract`, async () => {
    const bytes = await readFile(new URL(`./${baseline.file}`, import.meta.url))
    assert.equal(gitBlobID(bytes), baseline.blob, `${baseline.file} must be byte-identical to ${baseline.release}:api/openapi.yaml`)
    const tagged = taggedBlobID(baseline.release)
    if (tagged) assert.equal(baseline.blob, tagged, `the pinned blob ID must be ${baseline.release}:api/openapi.yaml`)
    assert.deepEqual(
      compatibilityBreaks(parse(bytes.toString('utf8')), current),
      [],
      `api/openapi.yaml breaks ${baseline.release} clients; a breaking /api/v1 change needs migration guidance and a reviewed exception`,
    )
  })
}

// Each mutation applies a known breaking change to a copy of the current
// contract; the checker must report it, so an empty result above is not vacuous.
test('the compatibility checker reports each kind of breaking change', () => {
  const findOp = (doc, operationId) => {
    for (const pathItem of Object.values(doc.paths)) for (const method of httpMethods) if (pathItem[method]?.operationId === operationId) return pathItem[method]
    throw new Error(`no operation ${operationId}`)
  }
  const schemas = doc => doc.components.schemas
  const mutations = {
    'operation removed': doc => { delete doc.paths['/api/v1/households/{householdId}/items'].get },
    'renamed to': doc => { findOp(doc, 'listItems').operationId = 'listHouseholdItems' },
    'response 412 removed': doc => { delete findOp(doc, 'updateItem').responses['412'] },
    'security changed': doc => { findOp(doc, 'listItems').security = [] },
    'parameter query cursor removed': doc => {
      const op = findOp(doc, 'listItems')
      op.parameters = op.parameters.filter(parameter => !String(parameter.$ref).endsWith('/Cursor'))
    },
    'is newly required': doc => { findOp(doc, 'listItems').parameters.push({ name: 'tenant', in: 'query', required: true, schema: { type: 'string' } }) },
    'enum value "waiting" removed': doc => { schemas(doc).WorkflowState.enum = schemas(doc).WorkflowState.enum.filter(value => value !== 'waiting') },
    'newly required in a request': doc => { schemas(doc).CreateSubjectRequest.required.push('linkedUserId') },
    'property removed': doc => { delete schemas(doc).Session.properties.login },
    'no longer required in a response': doc => { schemas(doc).Session.required = schemas(doc).Session.required.filter(name => name !== 'login') },
    'may now be null': doc => { schemas(doc).Session.properties.login = { type: ['string', 'null'] } },
    'login: type widened': doc => { schemas(doc).Session.properties.login = { oneOf: [{ type: 'string' }, { type: 'null' }] } },
    'request body is newly required': doc => { findOp(doc, 'issueHouseholdAccountPasswordReset').requestBody.required = true },
    'header ETag removed': doc => { delete findOp(doc, 'getItem').responses['200'].headers.ETag },
    'header ETag: pattern changed': doc => { findOp(doc, 'getItem').responses['200'].headers.ETag = { schema: { type: 'string', pattern: '^W/".*"$' } } },
    'parameter query limit: maximum tightened': doc => { doc.components.parameters.Limit.schema.maximum = 10 },
    'name: maxLength tightened': doc => { schemas(doc).CreateSubjectRequest.properties.name.maxLength = 10 },
    'unknown properties newly refused': doc => { schemas(doc).McpTokenRequest.additionalProperties = false },
    'security scheme SessionCookie changed': doc => { doc.components.securitySchemes.SessionCookie.name = 'sid' },
  }
  assert.deepEqual(compatibilityBreaks(current, structuredClone(current)), [], 'the contract must be compatible with itself')
  for (const [expected, mutate] of Object.entries(mutations)) {
    const mutated = structuredClone(current)
    mutate(mutated)
    const breaks = compatibilityBreaks(current, mutated)
    assert.ok(breaks.some(line => line.includes(expected)), `mutation "${expected}" not reported; got ${JSON.stringify(breaks)}`)
  }
})

test('the compatibility checker does not report harmless edits', () => {
  const edited = structuredClone(current)
  edited.components.securitySchemes.SessionCookie.description = 'Reworded.'
  const etag = edited.paths['/api/v1/households/{householdId}/items/{itemId}'].get.responses['200'].headers
  etag.etag = etag.ETag
  delete etag.ETag
  assert.deepEqual(compatibilityBreaks(current, edited), [])
})

test('an inline schema compared against a shared reference is still checked', () => {
  const doc = (x, y) => ({
    paths: { '/a': { get: { operationId: 'a', responses: { 200: { content: { 'application/json': { schema: { type: 'object', properties: { x, y } } } } } } } } },
    components: { schemas: { Y: { type: 'string' } } },
  })
  const base = doc({ type: 'string' }, { type: 'integer' })
  const cur = doc({ $ref: '#/components/schemas/Y' }, { $ref: '#/components/schemas/Y' })
  assert.ok(compatibilityBreaks(base, cur).some(line => line.includes('.y: type may now be string')))
})
