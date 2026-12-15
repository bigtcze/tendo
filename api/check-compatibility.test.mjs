import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { parse, stringify } from 'yaml'
import { httpMethods, operationParameters, resolve } from './openapi-doc.mjs'

// The /api/v1 contract may only grow (.agents/API_CONTRACT.md "Contract-first").
// Each baseline is a published contract, vendored byte for byte in api/compat/
// so the check runs in a shallow CI checkout without tags. Its git blob ID pins
// it to `git rev-parse <release>:api/openapi.yaml`; when the tag is present
// locally the pinned ID must also match the tag. After a release, vendor its
// contract the same way and add it here.
const baselines = [
  { release: 'v4.0.0', file: 'compat/openapi-v4.0.0.yaml', blob: 'c31970d78610ba7099f2d74702963d9136adb5ca' },
  { release: 'v5.0.0', file: 'compat/openapi-v5.0.0.yaml', blob: '57edd85811f5a3edd28b6e8397f18b2ed3f48941' },
]

// oasdiff does the comparison. Its defaults are not Tendo's policy (some additive
// response changes are errors, some breaks are info), so oasdiff-severity.txt
// sets the levels. Every finding at WARN or above is a break.
const contractFile = fileURLToPath(new URL('./openapi.yaml', import.meta.url))
const severityFile = fileURLToPath(new URL('./oasdiff-severity.txt', import.meta.url))
const oasdiffWarn = 2

// oasdiff's own JSON levels: 3 = ERR, 2 = WARN, 1 = INFO.
function oasdiffBreaks(baseFile, revisionFile) {
  let stdout
  try {
    stdout = execFileSync('oasdiff', ['breaking', '--severity-levels', severityFile, '-f', 'json', baseFile, revisionFile], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('oasdiff is not on PATH; run this check through mise (mise exec -- npm run check)')
    throw error
  }
  return JSON.parse(stdout).filter(change => change.level >= oasdiffWarn).map(change => `${change.id}: ${change.text}`)
}

// oasdiff 1.43.0 covers top-level parameter enum, type, format, pattern and
// bounds, and top-level response-header bounds, format and type changes, but not
// a dropped or composed (oneOf, anyOf, allOf) response-header type. The custom
// checks below cover these cases:
// - response headers, at every level (top level, composed branches and items):
//   `pattern`, `const` and `format` changes, enum values lost or the enum lifted,
//   a type the base did not allow or a dropped type, and bounds loosened. This
//   overlaps oasdiff's top-level checks and nested nullability, harmlessly;
// - composed response-header schemas (oneOf, anyOf and allOf branches and items,
//   matched by index): a removed branch;
// - request parameters: `const` set or changed (waived by oasdiff);
// - items of an array parameter: `pattern` and `const` set or changed, and
//   bounds tightened or added (not reported by oasdiff);
// - request and response body schemas, at every level reachable through
//   properties, items, additionalProperties and composed branches: `items` of an
//   array schema may not be removed (oasdiff 1.43.0 leaves `items` unchecked);
// - any schema keyword outside the allowlists below (allowedKeywords) is rejected
//   as unsupported until the check supports it.
const upperBounds = ['maxLength', 'maximum', 'exclusiveMaximum', 'maxItems']
const lowerBounds = ['minLength', 'minimum', 'exclusiveMinimum', 'minItems']
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Per-kind allowlists of the schema keywords the checks handle, applied to both
// sides of a pair. Any other keyword, except an x- extension, is a break until
// the check supports it. Annotations are not checked, so they are allowed. Each
// other listed keyword is checked here or reported by oasdiff: a parameter's
// type, format, enum, pattern and bounds, and an items' type, format and enum.
const annotations = ['description', 'title', 'example', 'examples', 'default', 'deprecated']
const bounds = [...upperBounds, ...lowerBounds]
const itemsKeywords = [...annotations, 'type', 'format', 'enum', 'const', 'pattern', ...bounds]
const headerKeywords = [...itemsKeywords, 'oneOf', 'anyOf', 'allOf', 'items']
const allowedKeywords = { parameter: [...itemsKeywords, 'items'], items: itemsKeywords, header: headerKeywords, nested: headerKeywords }
const unsupportedShapes = (where, kind, schema) => {
  const found = Object.keys(schema).filter(key => !key.startsWith('x-') && !allowedKeywords[kind].includes(key))
  if ((kind === 'parameter' || kind === 'items') && Array.isArray(schema.type) && schema.type.filter(type => type !== 'null').length > 1) found.push('multi-type')
  return found.map(keyword => `${where}: unsupported schema shape (${keyword}); extend check-compatibility before using it`)
}
// schemaOf resolves a raw schema node. resolve() drops the keywords beside a
// `$ref`, so each such keyword (other than annotations and x- extensions) is kept
// as a marker that the allowlist rejects.
const schemaOf = (doc, raw) => {
  const siblings = raw?.$ref === undefined ? [] : Object.keys(raw).filter(key => key !== '$ref' && !key.startsWith('x-') && !annotations.includes(key))
  return { ...resolve(doc, raw), ...Object.fromEntries(siblings.map(key => [`$ref sibling ${key}`, true])) }
}

// constraintBreaks returns one line per break on one schema pair. Removing a
// pattern or const, or widening a bound, is not a break for parameters or items.
// For a response header and its nested schemas, any changed pattern, const or
// format is reported, including a removed one.
function constraintBreaks({ where, kind, base, cur }) {
  if (kind === 'removed') return [`${where}: removed on the response`]
  if (kind === 'body') return base.items !== undefined && cur.items === undefined ? [`${where}: items removed`] : []
  const breaks = [base, cur].flatMap(schema => unsupportedShapes(where, kind, schema))
  if (kind === 'header' || kind === 'nested') {
    for (const keyword of ['pattern', 'const', 'format']) {
      if (base[keyword] !== undefined && !same(cur[keyword], base[keyword])) breaks.push(`${where}: ${keyword} changed`)
    }
    if (base.enum && !cur.enum) breaks.push(`${where}: enum lifted`)
    for (const value of base.enum ?? []) {
      if (cur.enum && !cur.enum.includes(value)) breaks.push(`${where}: enum value ${JSON.stringify(value)} removed`)
    }
    // A response may not send a type or a bound the client did not allow before (old checker's response direction).
    const types = schema => (schema.type === undefined ? null : new Set([schema.type].flat()))
    const baseTypes = types(base)
    const curTypes = types(cur)
    if (baseTypes && !curTypes) breaks.push(`${where}: type widened from ${[...baseTypes]}`)
    if (baseTypes && curTypes) for (const type of curTypes) if (!baseTypes.has(type)) breaks.push(`${where}: type may now be ${type}`)
    for (const keyword of upperBounds) {
      if (base[keyword] !== undefined && (cur[keyword] === undefined || cur[keyword] > base[keyword])) breaks.push(`${where}: ${keyword} loosened`)
    }
    for (const keyword of lowerBounds) {
      if (base[keyword] !== undefined && (cur[keyword] === undefined || cur[keyword] < base[keyword])) breaks.push(`${where}: ${keyword} loosened`)
    }
    return breaks
  }
  const setOrChanged = (b, c) => c !== undefined && !same(c, b)
  if (kind === 'parameter') {
    if (setOrChanged(base.const, cur.const)) breaks.push(`${where}: const changed`)
    return breaks
  }
  // kind === 'items': the items schema of an array parameter.
  if (setOrChanged(base.pattern, cur.pattern)) breaks.push(`${where}: pattern changed`)
  if (setOrChanged(base.const, cur.const)) breaks.push(`${where}: const changed`)
  for (const keyword of upperBounds) {
    if (cur[keyword] !== undefined && (base[keyword] === undefined || cur[keyword] < base[keyword])) breaks.push(`${where}: ${keyword} tightened`)
  }
  for (const keyword of lowerBounds) {
    if (cur[keyword] !== undefined && (base[keyword] === undefined || cur[keyword] > base[keyword])) breaks.push(`${where}: ${keyword} tightened`)
  }
  return breaks
}

// nestedPairs yields the composed branches (oneOf, anyOf, allOf, matched by index)
// and the items of a response-header schema, recursing into each. A branch the
// current schema lacks is a break; the kind 'removed' carries no current schema.
function* nestedPairs(base, cur, where, baseSchema, curSchema) {
  for (const keyword of ['oneOf', 'anyOf', 'allOf']) {
    for (const [index, rawBranch] of (baseSchema[keyword] ?? []).entries()) {
      const label = `${where} ${keyword}[${index}]`
      const baseBranch = schemaOf(base, rawBranch)
      const rawCurBranch = curSchema[keyword]?.[index]
      if (!resolve(cur, rawCurBranch)) {
        yield { where: label, kind: 'removed', base: baseBranch }
        continue
      }
      const curBranch = schemaOf(cur, rawCurBranch)
      yield { where: label, kind: 'nested', base: baseBranch, cur: curBranch }
      yield* nestedPairs(base, cur, label, baseBranch, curBranch)
    }
  }
  if (baseSchema.items || curSchema.items) {
    const baseItems = schemaOf(base, baseSchema.items)
    if (!resolve(cur, curSchema.items)) yield { where: `${where} items`, kind: 'removed', base: baseItems }
    else {
      const curItems = schemaOf(cur, curSchema.items)
      yield { where: `${where} items`, kind: 'nested', base: baseItems, cur: curItems }
      yield* nestedPairs(base, cur, `${where} items`, baseItems, curItems)
    }
  }
}

// bodyPairs yields the base and current schemas of a request or response body
// (kind 'body') and of each schema reachable from it through properties, items,
// additionalProperties and composed branches, matched by name or index. A base
// `$ref` already on this path is not entered again, so a recursive schema ends.
function* bodyPairs(base, cur, where, rawBase, rawCur, ancestors = []) {
  const ref = rawBase?.$ref
  if (ref !== undefined) {
    if (ancestors.includes(ref)) return
    ancestors = [...ancestors, ref]
  }
  const baseSchema = schemaOf(base, rawBase)
  const curSchema = schemaOf(cur, rawCur)
  yield { where, kind: 'body', base: baseSchema, cur: curSchema }
  const schemaNode = value => typeof value === 'object' && value !== null
  for (const [name, rawProperty] of Object.entries(baseSchema.properties ?? {})) {
    const rawCurProperty = curSchema.properties?.[name]
    if (resolve(cur, rawCurProperty)) yield* bodyPairs(base, cur, `${where} properties.${name}`, rawProperty, rawCurProperty, ancestors)
  }
  for (const keyword of ['items', 'additionalProperties']) {
    if (schemaNode(baseSchema[keyword]) && schemaNode(curSchema[keyword])) yield* bodyPairs(base, cur, `${where} ${keyword}`, baseSchema[keyword], curSchema[keyword], ancestors)
  }
  for (const keyword of ['oneOf', 'anyOf', 'allOf']) {
    for (const [index, rawBranch] of (baseSchema[keyword] ?? []).entries()) {
      const rawCurBranch = curSchema[keyword]?.[index]
      if (resolve(cur, rawCurBranch)) yield* bodyPairs(base, cur, `${where} ${keyword}[${index}]`, rawBranch, rawCurBranch, ancestors)
    }
  }
}

// mediaPairs yields bodyPairs for the schema of each media type that both
// contracts define on a request body or a response.
function* mediaPairs(base, cur, where, baseNode, curNode) {
  for (const [mediaType, baseMedia] of Object.entries(baseNode?.content ?? {})) {
    const curMedia = curNode?.content?.[mediaType]
    if (baseMedia.schema && curMedia?.schema) yield* bodyPairs(base, cur, `${where} body ${mediaType}`, baseMedia.schema, curMedia.schema)
  }
}

// constraintPairs is the one walker behind the custom checks. For each operation
// present in both contracts it yields the base and current schemas of every
// response header (kind 'header'), every request and response body schema (kind
// 'body') and every parameter (kind 'parameter'), and for array parameters, the
// items schemas (kind 'items'). Parameters come from operationParameters, so
// path-level and operation-level parameters both count.
function* constraintPairs(base, cur) {
  for (const [route, basePathItem] of Object.entries(base.paths ?? {})) {
    for (const method of httpMethods) {
      const baseOp = basePathItem[method]
      const curPathItem = cur.paths?.[route]
      const curOp = curPathItem?.[method]
      if (!baseOp || !curOp) continue
      const op = `${method.toUpperCase()} ${route}`
      for (const [status, rawResponse] of Object.entries(baseOp.responses ?? {})) {
        const baseResponse = resolve(base, rawResponse)
        const curResponse = resolve(cur, curOp.responses?.[status])
        if (!curResponse) continue
        const curHeaders = new Map(Object.entries(curResponse.headers ?? {}).map(([name, header]) => [name.toLowerCase(), header]))
        for (const [name, rawHeader] of Object.entries(baseResponse.headers ?? {})) {
          const curHeader = curHeaders.get(name.toLowerCase())
          if (!curHeader) continue
          const where = `${op} response ${status} header ${name}`
          const baseSchema = schemaOf(base, resolve(base, rawHeader)?.schema)
          const curSchema = schemaOf(cur, resolve(cur, curHeader)?.schema)
          yield { where, kind: 'header', base: baseSchema, cur: curSchema }
          yield* nestedPairs(base, cur, where, baseSchema, curSchema)
        }
        yield* mediaPairs(base, cur, `${op} response ${status}`, baseResponse, curResponse)
      }
      yield* mediaPairs(base, cur, `${op} request`, resolve(base, baseOp.requestBody), resolve(cur, curOp.requestBody))
      const curParameters = operationParameters(cur, curPathItem, curOp)
      for (const [key, rawParameter] of operationParameters(base, basePathItem, baseOp)) {
        const curParameter = curParameters.get(key)
        if (!curParameter) continue
        const where = `${op} parameter ${key}`
        // A parameter with `content` instead of `schema` gets a stand-in the allowlist rejects.
        const baseSchema = rawParameter.schema ? schemaOf(base, rawParameter.schema) : { content: rawParameter.content }
        const curSchema = curParameter.schema ? schemaOf(cur, curParameter.schema) : { content: curParameter.content }
        yield { where, kind: 'parameter', base: baseSchema, cur: curSchema }
        if (baseSchema.items || curSchema.items) yield { where: `${where} items`, kind: 'items', base: schemaOf(base, baseSchema.items), cur: schemaOf(cur, curSchema.items) }
      }
    }
  }
}

// compatibilityBreaks lists every break from base to revision: oasdiff findings
// under the Tendo severity levels, plus the custom constraint checks above.
function compatibilityBreaks(baseFile, base, revisionFile, revision) {
  const custom = [...constraintPairs(base, revision)].flatMap(constraintBreaks)
  return [...oasdiffBreaks(baseFile, revisionFile), ...custom]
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

const currentText = await readFile(contractFile, 'utf8')
const current = parse(currentText)
const scratch = await mkdtemp(path.join(tmpdir(), 'tendo-compat-'))
after(() => rm(scratch, { recursive: true, force: true }))

for (const baseline of baselines) {
  test(`the contract stays compatible with the published ${baseline.release} contract`, async () => {
    const baseFile = fileURLToPath(new URL(`./${baseline.file}`, import.meta.url))
    const bytes = await readFile(baseFile)
    assert.equal(gitBlobID(bytes), baseline.blob, `${baseline.file} must be byte-identical to ${baseline.release}:api/openapi.yaml`)
    const tagged = taggedBlobID(baseline.release)
    if (tagged) assert.equal(baseline.blob, tagged, `the pinned blob ID must be ${baseline.release}:api/openapi.yaml`)
    assert.deepEqual(
      compatibilityBreaks(baseFile, parse(bytes.toString('utf8')), contractFile, current),
      [],
      `api/openapi.yaml breaks ${baseline.release} clients; a breaking /api/v1 change needs migration guidance and a reviewed exception`,
    )
  })
}

// Each mutation applies a known breaking change to a copy of the current contract;
// the checks must report it, so an empty result above is not vacuous.
test('the compatibility checks report each kind of breaking change', async () => {
  const findOp = (doc, operationId) => {
    for (const pathItem of Object.values(doc.paths)) for (const method of httpMethods) if (pathItem[method]?.operationId === operationId) return pathItem[method]
    throw new Error(`no operation ${operationId}`)
  }
  const schemas = doc => doc.components.schemas
  const mutations = {
    'api-removed-without-deprecation': doc => { delete doc.paths['/api/v1/households/{householdId}/items'].get },
    'api-operation-id-removed': doc => { findOp(doc, 'listItems').operationId = 'listHouseholdItems' },
    'response-non-success-status-removed': doc => { delete findOp(doc, 'updateItem').responses['412'] },
    'api-security-anonymous-access-added': doc => { findOp(doc, 'listItems').security = [] },
    'request-parameter-removed': doc => {
      const op = findOp(doc, 'listItems')
      op.parameters = op.parameters.filter(parameter => !String(parameter.$ref).endsWith('/Cursor'))
    },
    'new-required-request-parameter': doc => { findOp(doc, 'listItems').parameters.push({ name: 'tenant', in: 'query', required: true, schema: { type: 'string' } }) },
    'request-parameter-enum-value-removed': doc => { schemas(doc).WorkflowState.enum = schemas(doc).WorkflowState.enum.filter(value => value !== 'waiting') },
    'request-property-became-required': doc => { schemas(doc).CreateSubjectRequest.required.push('linkedUserId') },
    'response-required-property-removed': doc => { delete schemas(doc).Session.properties.login },
    'response-property-became-optional': doc => { schemas(doc).Session.required = schemas(doc).Session.required.filter(name => name !== 'login') },
    'response-property-became-nullable': doc => { schemas(doc).Session.properties.login = { type: ['string', 'null'] } },
    'response-header-type-compatible': doc => { findOp(doc, 'getItem').responses['200'].headers.ETag.schema.type = 'integer' },
    'response 200 body application/json properties.items: items removed': doc => { delete schemas(doc).ItemList.properties.items.items },
    'POST /oauth/register request body application/json properties.redirect_uris: items removed': doc => { delete schemas(doc).McpClientRegistrationRequest.properties.redirect_uris.items },
    'request-body-became-required': doc => { findOp(doc, 'issueHouseholdAccountPasswordReset').requestBody.required = true },
    'optional-response-header-removed': doc => { delete findOp(doc, 'getItem').responses['200'].headers.ETag },
    'response 200 header ETag: pattern changed': doc => { findOp(doc, 'getItem').responses['200'].headers.ETag = { schema: { type: 'string', pattern: '^W/".*"$' } } },
    'header ETag: enum value': doc => { doc.paths['/api/v1/auth/setup'].get.responses['200'].headers.ETag.schema.enum = ['"setup-v1-complete"'] },
    'header ETag: enum lifted': doc => { delete doc.paths['/api/v1/auth/setup'].get.responses['200'].headers.ETag.schema.enum },
    'header X-Request-ID: pattern changed': doc => { delete doc.components.headers.RequestId.schema.pattern },
    'header Retry-After oneOf[1]: pattern changed': doc => { findOp(doc, 'startOidc').responses['429'].headers['Retry-After'].schema.oneOf[1].pattern = '^[0-9]{2}$' },
    'header Set-Cookie items: type may now be integer': doc => { findOp(doc, 'completeOidcCallback').responses['303'].headers['Set-Cookie'].schema.items = { type: 'integer' } },
    'header Set-Cookie: type widened': doc => { delete doc.components.headers.SetSessionCookie.schema.type },
    'header Retry-After oneOf[0]: minimum loosened': doc => { findOp(doc, 'startOidc').responses['429'].headers['Retry-After'].schema.oneOf[0].minimum = -5 },
    'header Retry-After oneOf[1]: removed on the response': doc => { findOp(doc, 'startOidc').responses['429'].headers['Retry-After'].schema.oneOf.splice(1, 1) },
    'response 200 header Cache-Control: const changed': doc => { findOp(doc, 'getItem').responses['200'].headers['Cache-Control'] = { schema: { type: 'string', const: 'private' } } },
    'parameter query id items: pattern changed': doc => { findOp(doc, 'listSubjects').parameters.find(parameter => parameter.name === 'id').schema.items.pattern = '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' },
    'parameter query id items: maxLength tightened': doc => { findOp(doc, 'listSubjects').parameters.find(parameter => parameter.name === 'id').schema.items.maxLength = 3 },
    'parameter query id items: const changed': doc => { findOp(doc, 'listSubjects').parameters.find(parameter => parameter.name === 'id').schema.items.const = '00000000-0000-0000-0000-000000000000' },
    'parameter query id items: minLength tightened': doc => { findOp(doc, 'listSubjects').parameters.find(parameter => parameter.name === 'id').schema.items.minLength = 40 },
    'parameter query cursor: const changed': doc => { doc.components.parameters.Cursor.schema.const = 'x' },
    'parameter query cursor: unsupported schema shape (oneOf)': doc => { doc.components.parameters.Cursor.schema.oneOf = [{ type: 'string' }] },
    'parameter query cursor: unsupported schema shape (content)': doc => { const cursor = doc.components.parameters.Cursor; delete cursor.schema; cursor.content = { 'application/json': { schema: { type: 'string', maxLength: 2 } } } },
    'parameter query cursor: unsupported schema shape ($ref sibling maxLength)': doc => { doc.components.parameters.Cursor.schema = { $ref: '#/components/schemas/OIDCStatus', maxLength: 3 } },
    'parameter query id items: unsupported schema shape (items)': doc => { findOp(doc, 'listSubjects').parameters.find(parameter => parameter.name === 'id').schema.items.items = { type: 'string' } },
    'request-parameter-max-decreased': doc => { doc.components.parameters.Limit.schema.maximum = 10 },
    'request-property-max-length-set': doc => { schemas(doc).CreateSubjectRequest.properties.name.maxLength = 10 },
    'request-body-additional-properties-narrowed': doc => { schemas(doc).McpTokenRequest.additionalProperties = false },
    'api-security-component-api-key-name-changed': doc => { doc.components.securitySchemes.SessionCookie.name = 'sid' },
  }
  assert.deepEqual(compatibilityBreaks(contractFile, current, contractFile, current), [], 'the contract must be compatible with itself')
  let index = 0
  for (const [expected, mutate] of Object.entries(mutations)) {
    const mutated = structuredClone(current)
    mutate(mutated)
    const file = path.join(scratch, `mutation-${index++}.yaml`)
    await writeFile(file, stringify(mutated))
    const breaks = compatibilityBreaks(contractFile, current, file, mutated)
    assert.ok(breaks.some(line => line.includes(expected)), `mutation "${expected}" not reported; got ${JSON.stringify(breaks)}`)
  }
})

// Edits that keep existing clients working must not be reported: a reworded
// description, a header name in another case, additive response fields and enum
// values (Tendo policy: additive response changes are accepted), and loosening a
// parameter (removing an items pattern, raising a maximum).
test('the compatibility checks do not report harmless or additive edits', async () => {
  const edited = structuredClone(current)
  edited.components.securitySchemes.SessionCookie.description = 'Reworded.'
  const etag = edited.paths['/api/v1/households/{householdId}/items/{itemId}'].get.responses['200'].headers
  etag.etag = etag.ETag
  delete etag.ETag
  edited.components.schemas.WorkflowState.enum.push('archived')
  edited.components.schemas.Session.properties.extra = { type: 'string', description: 'Additive.' }
  const listSubjects = Object.values(edited.paths).map(pathItem => pathItem.get).find(get => get?.operationId === 'listSubjects')
  delete listSubjects.parameters.find(parameter => parameter.name === 'id').schema.items.pattern
  edited.components.parameters.Limit.schema.maximum = 500
  edited.paths['/api/v1/auth/oidc/start'].post.responses['429'].headers['Retry-After'].schema.oneOf[0].maximum = 1000
  const file = path.join(scratch, 'harmless.yaml')
  await writeFile(file, stringify(edited))
  assert.deepEqual(compatibilityBreaks(contractFile, current, file, edited), [])
})
