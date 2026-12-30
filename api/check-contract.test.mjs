import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import './contract-cache.mjs'

const checker = new URL('./check-health.mjs', import.meta.url)

async function checkSetupResponse({ status = 201, headers = {}, body = '{"required":false}' } = {}) {
  const server = createServer((request, response) => {
    request.resume()
    response.writeHead(status, headers)
    response.end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  const child = spawn(process.execPath, [checker.pathname], {
    env: { ...process.env, SETUP_URL: `http://127.0.0.1:${port}`, SETUP_TOKEN: undefined },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try {
    const [code] = await once(child, 'close')
    return { code, stderr }
  } finally {
    server.close()
    await once(server, 'close')
  }
}

test('OIDC plain schemas preserve purpose values and document field combinations', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ strict: false })
  for (const [name, schema] of Object.entries(contract.components.schemas)) ajv.addSchema(schema, `#/components/schemas/${name}`)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStatus)({ enabled: false }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStatus)({ enabled: false, displayName: 'hidden' }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStatus)({ enabled: true, displayName: 'IdP' }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCIdentityStatus)({ linked: true }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStartRequest)({ purpose: 'login' }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStartRequest)({ purpose: 'login', currentPassword: 'secret' }), true)
  assert.equal(ajv.compile(contract.components.schemas.OIDCStartRequest)({ purpose: 'link', currentPassword: 'secret' }), true)
})

test('OIDC contract documents callback redirects and multiple cookies', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const callback = contract.paths['/api/v1/auth/oidc/callback'].get
  assert.equal(callback.operationId, 'completeOidcCallback')
  assert.match(callback.responses['303'].headers.Location.schema.pattern, /login#oidcError/)
  assert.deepEqual(callback.responses['303'].headers['Set-Cookie'].schema, { type: 'array', items: { type: 'string' } })
  assert.equal(callback.responses['303'].headers['Referrer-Policy'].schema.const, 'no-referrer')
  assert.ok(callback.responses['303'].headers.Location.schema.pattern.includes('account'))
  for (const name of ['code', 'state', 'error', 'error_description', 'iss']) assert.ok(callback.parameters.some(parameter => parameter.name === name))
})

test('invitation request and response examples satisfy contract schemas', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const addFormats = (await import('ajv-formats')).default
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv)
  for (const [name, schema] of Object.entries(contract.components.schemas)) ajv.addSchema(schema, `#/components/schemas/${name}`)
  for (const name of ['EmptyObject','AcceptInvitationRequest','AcceptInvitationNewAccountRequest','Invitation','InvitationCreated','InvitationList','Membership','InvitedAccount','MemberList']) assert.ok(ajv.compile(contract.components.schemas[name]), `${name} schema compiles`)
  assert.equal(ajv.compile(contract.components.schemas.EmptyObject)({}), true)
  assert.equal(ajv.compile(contract.components.schemas.EmptyObject)({a:1}), false)
  const invitation = {id:'0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b90',role:'member',status:'pending',createdAt:'2026-10-08T10:00:00Z',expiresAt:'2026-10-15T10:00:00Z',acceptedAt:null,revokedAt:null}
  assert.equal(ajv.compile(contract.components.schemas.Invitation)(invitation),true)
  assert.equal(ajv.compile(contract.components.schemas.InvitationCreated)({...invitation,token:'A'.repeat(43)}),true)
  assert.equal(ajv.compile(contract.components.schemas.InvitedAccount)({userId:invitation.id,login:'invited',householdId:invitation.id,role:'member'}),true)
  assert.equal(ajv.compile(contract.components.schemas.Membership)({userId:invitation.id,householdId:invitation.id,role:'member'}),true)
  assert.equal(ajv.compile(contract.components.schemas.Membership)({userId:invitation.id,login:'must-not-be-present',householdId:invitation.id,role:'member'}),false)
})

test('invitation and member operations document protected and middleware responses', async t => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const paths = [
    ['/api/v1/households/{householdId}/invitations', 'post'],
    ['/api/v1/households/{householdId}/invitations', 'get'],
    ['/api/v1/households/{householdId}/invitations/{invitationId}', 'delete'],
    ['/api/v1/auth/invitations/accept', 'post'],
    ['/api/v1/invitations/accept', 'post'],
    ['/api/v1/households/{householdId}/members', 'get'],
    ['/api/v1/households/{householdId}/accounts/{userId}/password-reset', 'post'],
    ['/api/v1/households/{householdId}/accounts/{userId}/password-reset', 'delete'],
    ['/api/v1/auth/password-reset', 'post'],
  ]
  for (const [path, method] of paths) {
    await t.test(`${method.toUpperCase()} ${path} contract completeness`, () => {
    const operation = contract.paths[path][method]
    const responses = operation.responses
    assert.ok(responses['421'], `${method.toUpperCase()} ${path} must document wrong authority`)
    assert.ok(responses['503'], `${method.toUpperCase()} ${path} must document persistence failure`)
    if (operation.requestBody) { assert.ok(responses['413'], `${method.toUpperCase()} ${path} must document body limit`); assert.ok(responses['415'], `${method.toUpperCase()} ${path} must document media type`) }
    if (path === '/api/v1/auth/invitations/accept' || path === '/api/v1/invitations/accept') assert.ok(responses['429'], `${method.toUpperCase()} ${path} must document acceptance rate limit`)
    if (operation.security?.some(requirement => requirement.SessionCookie)) assert.ok(responses['401'], `${method.toUpperCase()} ${path} must document session authentication`)
    if (operation.requestBody || ['post', 'patch', 'delete'].includes(method)) assert.ok(responses['403'], `${method.toUpperCase()} ${path} must document Origin rejection`)
    if (operation.requestBody && operation.security?.some(requirement => requirement.SessionCookie)) assert.ok(responses['400'], `${method.toUpperCase()} ${path} must document malformed trusted forwarding`)
    for (const [code, response] of Object.entries(responses)) {
      const headers = response.headers ?? {}
      assert.ok(headers['X-Request-ID']?.$ref === '#/components/headers/RequestId', `${method.toUpperCase()} ${path} ${code} missing request ID`)
      assert.ok(headers['Cache-Control']?.$ref === '#/components/headers/NoStore', `${method.toUpperCase()} ${path} ${code} missing no-store`)
      if (code === '429') assert.ok(headers['Retry-After'], `${method.toUpperCase()} ${path} 429 missing Retry-After`)
    }
    if (contract.paths[path][method].security?.some(requirement => requirement.SessionCookie)) {
      assert.equal(responses['401']?.headers?.['Set-Cookie']?.$ref, '#/components/headers/ClearStaleSessionCookie', `${method.toUpperCase()} ${path} 401 must document stale-cookie clearing`)
    }
    })
  }
})

test('password reset contract examples and account reset facts are strict', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const addFormats = (await import('ajv-formats')).default
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv)
  for (const [name, schema] of Object.entries(contract.components.schemas)) ajv.addSchema(schema, `#/components/schemas/${name}`)
  const token = 'A'.repeat(43)
  assert.equal(ajv.compile(contract.components.schemas.PasswordResetCreated)({ token, createdAt: '2026-11-10T10:00:00Z', expiresAt: '2026-11-11T10:00:00Z' }), true)
  assert.equal(ajv.compile(contract.components.schemas.PasswordResetCreated)({ token: 'short', createdAt: '2026-11-10T10:00:00Z', expiresAt: '2026-11-11T10:00:00Z' }), false)
  assert.equal(ajv.compile(contract.components.schemas.PasswordResetRedeemRequest)({ token, password: 'a-long-unique-passphrase' }), true)
  assert.equal(ajv.compile(contract.components.schemas.PasswordResetRedeemed)({ login: 'bob' }), true)
  const account = { userId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62', login: 'bob', role: 'member', signInMethods: { password: true, oidc: false }, passwordReset: null }
  assert.equal(ajv.compile(contract.components.schemas.Account)(account), true)
  assert.equal(ajv.compile(contract.components.schemas.Account)({ ...account, passwordReset: { createdAt: '2026-11-10T10:00:00Z', expiresAt: '2026-11-11T10:00:00Z' } }), true)
  assert.equal(ajv.compile(contract.components.schemas.Account)({ ...account, passwordReset: { createdAt: '2026-11-10T10:00:00Z' } }), false)
  const withoutReset = { ...account }
  delete withoutReset.passwordReset
  assert.equal(ajv.compile(contract.components.schemas.Account)(withoutReset), false)

  const issue = contract.paths['/api/v1/households/{householdId}/accounts/{userId}/password-reset']
  assert.equal(issue.post.operationId, 'issueHouseholdAccountPasswordReset')
  assert.equal(issue.delete.operationId, 'revokeHouseholdAccountPasswordReset')
  assert.ok(issue.post.security.some(requirement => requirement.SessionCookie))
  const redeem = contract.paths['/api/v1/auth/password-reset'].post
  assert.equal(redeem.operationId, 'redeemPasswordReset')
  assert.deepEqual(redeem.security, [])
  assert.ok(redeem.responses['404'])
  assert.ok(redeem.responses['422'].content['application/problem+json'].schema.$ref.endsWith('/ValidationProblem'))
})

test('item create schema accepts omission and a historical date but rejects null', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const addFormats = (await import('ajv-formats')).default
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ strict: false })
  addFormats(ajv)
  for (const [name, schema] of Object.entries(contract.components.schemas)) ajv.addSchema(schema, `#/components/schemas/${name}`)
  const schema = contract.components.schemas.CreateItemRequest
  const validate = ajv.compile(schema)
  const base = { title: 'A valid item', subjectId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70' }
  assert.equal(validate(base), true)
  assert.equal(validate({ ...base, historicalCompletedOn: '2025-10-31' }), true)
  assert.equal(validate({ ...base, historicalCompletedOn: null }), false)
  assert.equal(validate({ ...base, responsibleUserId: null }), true)
  assert.equal(validate({ ...base, responsibleUserId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b60' }), true)
  assert.equal(validate({ ...base, responsibleUserId: 7 }), false)

  const itemSchema = contract.components.schemas.Item
  const validateItem = ajv.compile(itemSchema)
  const representation = {
    id: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b80',
    subjectId: base.subjectId,
    responsibleUserId: null,
    title: 'A valid item',
    notes: null,
    attentionOn: null,
    recurrence: null,
    workflowState: 'open',
    attention: 'needs_attention',
    archived: false,
    done: false,
    lastCompletedOn: null,
    createdAt: '2026-10-07T10:00:00Z',
    updatedAt: '2026-10-07T10:00:00Z',
  }
  assert.equal(validateItem(representation), true)
  const missingResponsible = { ...representation }
  delete missingResponsible.responsibleUserId
  assert.equal(validateItem(missingResponsible), false)

  const patchSchema = contract.components.schemas.UpdateItemRequest
  const validatePatch = ajv.compile(patchSchema)
  assert.equal(validatePatch({ responsibleUserId: null }), true)
  assert.equal(validatePatch({ responsibleUserId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b60' }), true)
  assert.equal(validatePatch({ responsibleUserId: 7 }), false)
})

test('item create-key 422 fixtures enforce ItemCreateProblem conditionals', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-item-create-key-'))
  const fixturePath = join(directory, 'responses.json')
  const collection = '/api/v1/households/{householdId}/items'
  const base = { 'x-request-id': 'contract-check', 'cache-control': 'no-store', 'content-type': 'application/problem+json' }
  const reused = { path: collection, method: 'post', status: 422, headers: base, body: { type: 'about:blank', title: 'Unprocessable Entity', status: 422, code: 'idempotency_key_reused' } }
  const invalid = { path: collection, method: 'post', status: 422, headers: base, body: { type: 'about:blank', title: 'Validation Failed', status: 422, code: 'invalid_length', field: 'title' } }
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''; child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close'); return { code, stderr }
  }
  try {
    for (const fixture of [reused, invalid]) assert.equal((await run(fixture)).code, 0, JSON.stringify(fixture))
    for (const [name, fixture, mutate] of [
      ['reused key with field', reused, f => { f.body.field = 'title' }],
      ['field validation without field', invalid, f => { delete f.body.field }],
      ['unknown item field', invalid, f => { f.body.field = 'archived' }],
      ['reused key missing code', reused, f => { delete f.body.code }],
    ]) await t.test(name, async () => { const copy=structuredClone(fixture); mutate(copy); const result=await run(copy); assert.notEqual(result.code,0); assert.match(result.stderr,/body invalid/) })
  } finally { await rm(directory,{recursive:true,force:true}) }
})

test('historically initialized item-create response is checked against OpenAPI', async () => {
  const fixturePath = await mkdtemp(join(tmpdir(), 'tendo-api-item-')).then(directory => join(directory, 'responses.json'))
  const household = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61'
  const id = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b80'
  const fixture = { path: '/api/v1/households/{householdId}/items', method: 'post', status: 201, headers: { 'content-type': 'application/json', 'x-request-id': 'contract-check', 'cache-control': 'no-store', etag: '"2"', location: `/api/v1/households/${household}/items/${id}` }, body: { id, subjectId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70', responsibleUserId: null, title: 'Replace water filter', notes: null, attentionOn: '2027-04-06', recurrence: { intervalValue: 6, intervalUnit: 'month', mode: 'fixed' }, workflowState: 'open', attention: 'upcoming', archived: false, done: false, lastCompletedOn: '2026-10-06', createdAt: '2026-10-07T10:00:00Z', updatedAt: '2026-10-07T10:00:00Z' } }
  await writeFile(fixturePath, JSON.stringify([fixture]))
  const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
  let stderr = ''
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
  try { const [code] = await once(child, 'close'); assert.equal(code, 0, stderr) }
  finally { await rm(join(fixturePath, '..'), { recursive: true, force: true }) }
})

test('setup live validator accepts its documented creation response', async () => {
  const result = await checkSetupResponse({ status: 201, headers: { 'content-type': 'application/json', 'x-request-id': 'contract-check', 'cache-control': 'no-store', location: '/api/v1/auth/setup' }, body: '{"required":false}' })
  assert.equal(result.code, 0, result.stderr)
})

test('captured response fixture validation enforces the same strict envelope', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-fixture-'))
  const fixturePath = join(directory, 'responses.json')
  const valid = { path: '/api/v1/auth/setup', method: 'put', status: 201, headers: { 'content-type': 'application/json', 'x-request-id': 'contract-check', 'cache-control': 'no-store', location: '/api/v1/auth/setup' }, body: { required: false } }
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    return { code, stderr }
  }
  try {
    assert.equal((await run(valid)).code, 0)
    for (const [name, mutate, diagnostic] of [
      ['wrong media', fixture => { fixture.headers['content-type'] = 'text/plain' }, 'wrong media type'],
      ['missing ETag', fixture => { fixture.path = '/api/v1/auth/setup'; fixture.method = 'get'; fixture.status = 200; fixture.body = { required: true }; delete fixture.headers.location; fixture.headers.etag = undefined }, 'missing ETag'],
      ['problem status mismatch', fixture => { fixture.method = 'put'; fixture.status = 401; fixture.body = { type: 'about:blank', title: 'Unauthorized', status: 403 }; delete fixture.headers.location; fixture.headers['content-type'] = 'application/problem+json' }, 'problem status does not match HTTP status'],
    ]) {
      await t.test(name, async () => {
        const fixture = structuredClone(valid)
        mutate(fixture)
        const result = await run(fixture)
        assert.notEqual(result.code, 0)
        assert.match(result.stderr, new RegExp(diagnostic))
      })
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('setup live validator enforces media, cache, request id, Location, and body schema', async t => {
  const validHeaders = {
    'content-type': 'application/json',
    'x-request-id': 'contract-smoke_01',
    'cache-control': 'no-store',
    location: '/api/v1/auth/setup',
  }
  for (const [name, override, expected] of [
    ['valid setup creation', {}, 0],
    ['wrong content type', { headers: { 'content-type': 'text/plain' } }, 1],
    ['missing cache header', { headers: { 'cache-control': undefined } }, 1],
    ['invalid request ID', { headers: { 'x-request-id': 'bad id' } }, 1],
    ['wrong Location', { headers: { location: '/wrong' } }, 1],
    ['invalid response body', { body: '{"required":"false"}' }, 1],
  ]) {
    await t.test(name, async () => {
      const headers = { ...validHeaders, ...override.headers }
      for (const [key, value] of Object.entries(headers)) if (value === undefined) delete headers[key]
      const result = await checkSetupResponse({ headers, body: override.body ?? '{"required":false}' })
      assert.equal(result.code, expected, result.stderr)
      if (expected !== 0) {
        const diagnostic = name === 'wrong content type' ? 'wrong media type'
          : name === 'missing cache header' ? 'cache-control must be no-store'
            : name === 'invalid request ID' ? 'invalid request ID'
              : name === 'wrong Location' ? 'invalid Location' : 'body invalid'
        assert.match(result.stderr, new RegExp(diagnostic))
      }
    })
  }
})

test('session cookie fixtures enforce cookie attributes, ETag pattern, and Location', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-session-'))
  const fixturePath = join(directory, 'responses.json')
  const token = 'A'.repeat(43)
  const session = { userId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b60', login: 'owner', defaultHouseholdId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61', expiresAt: '2026-11-05T10:00:00Z', instanceAdmin: true, onboardingRequired: false, signInMethod: 'password' }
  const base = { 'content-type': 'application/json', 'x-request-id': 'contract-check', 'cache-control': 'no-store' }
  const created = { path: '/api/v1/session', method: 'post', status: 201, headers: { ...base, location: '/api/v1/session', 'set-cookie': `tendo_session=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax` }, body: session }
  const current = { path: '/api/v1/session', method: 'get', status: 200, headers: { ...base, etag: '"session-0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b62"' }, body: session }
  const deleted = { path: '/api/v1/session', method: 'delete', status: 204, headers: { 'x-request-id': 'contract-check', 'cache-control': 'no-store', 'set-cookie': 'tendo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' } }
  const changed = { path: '/api/v1/auth/password', method: 'post', status: 200, headers: { ...base, 'set-cookie': `tendo_session=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax` }, body: session }
  const unauthenticated = { path: '/api/v1/session', method: 'get', status: 401, headers: { ...base, 'content-type': 'application/problem+json' }, body: { type: 'about:blank', title: 'Unauthorized', status: 401, code: 'unauthenticated' } }
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    return { code, stderr }
  }
  try {
    const staleCleared = { ...unauthenticated, headers: { ...unauthenticated.headers, 'set-cookie': 'tendo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' } }
    for (const fixture of [created, current, deleted, unauthenticated, staleCleared, changed]) assert.equal((await run(fixture)).code, 0, JSON.stringify(fixture))
    for (const [name, fixture, mutate, diagnostic] of [
      ['missing HttpOnly', created, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace('; HttpOnly', '') }, 'HttpOnly'],
      ['wrong SameSite', created, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace('Lax', 'None') }, 'SameSite=Lax'],
      ['Domain attribute', created, f => { f.headers['set-cookie'] += '; Domain=example.com' }, 'Domain'],
      ['__Host- without Secure', created, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace('tendo_session=', '__Host-tendo_session=') }, 'Secure'],
      ['short token', created, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace(token, 'short') }, '43 base64url'],
      ['missing cookie', created, f => { delete f.headers['set-cookie'] }, 'missing Set-Cookie'],
      ['non-clearing 401', staleCleared, f => { f.headers['set-cookie'] = `tendo_session=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax` }, 'clearing cookie must be empty'],
      ['undocumented cookie on 200', current, f => { f.headers['set-cookie'] = 'tendo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' }, 'undocumented Set-Cookie'],
      ['non-clearing delete', deleted, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace('Max-Age=0', 'Max-Age=5') }, 'Max-Age=0'],
      ['cleared cookie on password change', changed, f => { f.headers['set-cookie'] = 'tendo_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax' }, '43 base64url'],
      ['short rotated cookie', changed, f => { f.headers['set-cookie'] = f.headers['set-cookie'].replace(token, 'short') }, '43 base64url'],
      ['bad ETag', current, f => { f.headers.etag = '"other"' }, 'ETag does not match'],
      ['wrong Location', created, f => { f.headers.location = '/api/v1/other' }, 'invalid Location'],
      ['token in body', created, f => { f.body = { ...session, token } }, 'body invalid'],
    ]) {
      await t.test(name, async () => {
        const copy = structuredClone(fixture)
        mutate(copy)
        const result = await run(copy)
        assert.notEqual(result.code, 0)
        assert.match(result.stderr, new RegExp(diagnostic))
      })
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('household fixtures enforce the ETag pattern, problem media type, and body schema', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-household-'))
  const fixturePath = join(directory, 'responses.json')
  const path = '/api/v1/households/{householdId}'
  const base = { 'x-request-id': 'contract-check', 'cache-control': 'no-store' }
  const household = { id: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61', name: 'Veselí', timezone: 'Europe/Prague', createdAt: '2026-10-06T10:00:00Z', viewerRole: 'admin', viewerMembershipVersion: 1 }
  const ok = { path, method: 'get', status: 200, headers: { ...base, 'content-type': 'application/json', etag: '"1"' }, body: household }
  const notFound = { path, method: 'get', status: 404, headers: { ...base, 'content-type': 'application/problem+json' }, body: { type: 'about:blank', title: 'Not Found', status: 404, code: 'not_found' } }
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    return { code, stderr }
  }
  try {
    for (const fixture of [ok, notFound]) assert.equal((await run(fixture)).code, 0, JSON.stringify(fixture))
    for (const [name, fixture, mutate, diagnostic] of [
      ['unquoted ETag', ok, f => { f.headers.etag = '1' }, 'ETag does not match'],
      ['weak ETag', ok, f => { f.headers.etag = 'W/"1"' }, 'ETag does not match'],
      ['zero version ETag', ok, f => { f.headers.etag = '"0"' }, 'ETag does not match'],
      ['missing ETag', ok, f => { delete f.headers.etag }, 'missing ETag'],
      ['extra version field', ok, f => { f.body = { ...household, version: 1 } }, 'body invalid'],
      ['missing timezone', ok, f => { f.body = { id: household.id, name: household.name, createdAt: household.createdAt, viewerRole: 'admin', viewerMembershipVersion: 1 } }, 'body invalid'],
      ['missing viewerRole', ok, f => { const { viewerRole: _omit, ...rest } = household; f.body = rest }, 'body invalid'],
      ['legacy owner viewerRole', ok, f => { f.body = { ...household, viewerRole: 'owner' } }, 'body invalid'],
      ['missing viewerMembershipVersion', ok, f => { const { viewerMembershipVersion: _omit, ...rest } = household; f.body = rest }, 'body invalid'],
      ['zero viewerMembershipVersion', ok, f => { f.body = { ...household, viewerMembershipVersion: 0 } }, 'body invalid'],
      ['404 wrong media', notFound, f => { f.headers['content-type'] = 'application/json' }, 'wrong media type'],
      ['404 status mismatch', notFound, f => { f.body.status = 403 }, 'problem status does not match HTTP status'],
      ['undocumented status', notFound, f => { f.status = 409; f.body.status = 409 }, 'undocumented HTTP 409'],
    ]) {
      await t.test(name, async () => {
        const copy = structuredClone(fixture)
        mutate(copy)
        const result = await run(copy)
        assert.notEqual(result.code, 0)
        assert.match(result.stderr, new RegExp(diagnostic))
      })
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('completion order and cursor compatibility query contract', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const operation = contract.paths['/api/v1/households/{householdId}/items/{itemId}/completions'].get
  const order = operation.parameters.find(parameter => parameter.name === 'order')
  assert.deepEqual(order.schema, { type: 'string', enum: ['oldest', 'newest'], default: 'oldest' })
  assert.match(order.description, /c1.*oldest.*c2.*newest.*cross-order/i)
  assert.match(operation.description, /live keyset walk, not a snapshot/i)
  assert.ok(operation.responses['400'])
  assert.deepEqual(contract.components.schemas.QueryProblem.allOf[1].properties.parameter.enum.includes('order'), true)
})

test('item list sort and freshness query contract', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const path = '/api/v1/households/{householdId}/items'
  const operation = contract.paths[path].get
  const sort = operation.parameters.find(parameter => parameter.name === 'sort')
  const guard = operation.parameters.find(parameter => parameter.name === 'attentionDate')
  assert.deepEqual(sort.schema, { type: 'string', enum: ['created', 'attention_on'], default: 'created' })
  assert.equal(guard.schema.format, 'date')
  assert.equal(guard.schema.pattern, '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
  assert.ok(new RegExp(guard.schema.pattern).test('2026-03-01'))
  assert.ok(!new RegExp(guard.schema.pattern).test('2026-3-01'))
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const addFormats = (await import('ajv-formats')).default
  const ajv = new Ajv2020({ strict: false }); addFormats(ajv)
  const validateGuard = ajv.compile(guard.schema)
  assert.equal(validateGuard('2026-03-01'), true)
  assert.equal(validateGuard('2028-02-29'), true)
  for (const invalid of ['2026-02-30','2026-3-01','2026-03-01T00:00:00Z',' 2026-03-01','2026-03-01 ','']) assert.equal(validateGuard(invalid), false, `accepted ${invalid}`)
  // ajv-formats validates RFC3339 full-date calendar values but accepts year 0000; service Date range validation rejects it.
  assert.equal(validateGuard('0000-01-01'), true)
  const validateSort = ajv.compile(sort.schema)
  for (const value of ['created','attention_on']) assert.equal(validateSort(value), true)
  for (const value of ['Created','attention-on','',' created']) assert.equal(validateSort(value), false, `accepted ${value}`)
  assert.match(JSON.stringify(contract.components.schemas.QueryProblem), /sort/)
  assert.match(JSON.stringify(contract.components.schemas.QueryProblem), /attentionDate/)
  assert.ok(operation.responses['400'].content['application/problem+json'])
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-item-list-'))
  const fixturePath = join(directory, 'responses.json')
  const headers = { 'x-request-id': 'contract-check', 'cache-control': 'no-store', 'content-type': 'application/problem+json' }
  const prefix = { type: 'about:blank', title: 'Bad Request', status: 400, code: 'invalid_query' }
  const fixtures = ['sort', 'attentionDate'].map(parameter => ({ path, method: 'get', status: 400, headers, body: { ...prefix, parameter } }))
  const id = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b80'
  fixtures.push({ path, method: 'get', status: 200, headers: { ...headers, 'content-type': 'application/json' }, body: { items: [{ id, subjectId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70', responsibleUserId: null, title: 'A valid item', notes: null, attentionOn: null, recurrence: null, workflowState: 'open', attention: 'needs_attention', archived: false, done: false, lastCompletedOn: null, createdAt: '2026-10-07T10:00:00Z', updatedAt: '2026-10-07T10:00:00Z' }], nextCursor: null } })
  try {
    await writeFile(fixturePath, JSON.stringify(fixtures))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''; child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close'); assert.equal(code, 0, stderr)
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('item summary operation contract and captured responses are strict', async t => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const path = '/api/v1/households/{householdId}/items/summary'
  const operation = contract.paths[path]?.get
  assert.ok(operation, 'getItemsSummary operation exists')
  assert.equal(operation.operationId, 'getItemsSummary')
  assert.ok(operation.security.some(requirement => requirement.SessionCookie))
  assert.deepEqual(operation.parameters.map(parameter => parameter.$ref?.split('/').at(-1) ?? parameter.name), ['RequestId', 'HouseholdId', 'ItemSearchQ', 'subjectId', 'responsibleUserId', 'mineOrUnassigned', 'workflowState', 'attention', 'recurring', 'attentionDate'])
  for (const code of ['200', '400', '401', '403', '404', '421', '503']) assert.ok(operation.responses[code], `missing ${code} response`)
  const schema = contract.components.schemas.ItemSummary
  assert.equal(schema.additionalProperties, false)
  assert.deepEqual(schema.required, ['evaluatedOn', 'total', 'needsAttention', 'inProgress', 'waiting', 'upcoming', 'paused', 'done', 'archived'])
  for (const name of schema.required.filter(name => name !== 'evaluatedOn')) {
    assert.equal(schema.properties[name].type, 'integer', `${name} integer`)
    assert.equal(schema.properties[name].format, 'int64', `${name} int64`)
    assert.equal(schema.properties[name].minimum, 0, `${name} nonnegative`)
  }
  assert.equal(schema.properties.evaluatedOn.format, 'date')

  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-item-summary-'))
  const fixturePath = join(directory, 'responses.json')
  const headers = { 'x-request-id': 'contract-check', 'cache-control': 'no-store', 'content-type': 'application/json' }
  const base = '/api/v1/households/{householdId}/items/summary'
  const zero = { evaluatedOn: '2026-10-16', total: 0, needsAttention: 0, inProgress: 0, waiting: 0, upcoming: 0, paused: 0, done: 0, archived: 0 }
  const mixed = { ...zero, total: 28, needsAttention: 3, inProgress: 2, waiting: 4, upcoming: 5, paused: 6, done: 7, archived: 1 }
  const good = body => ({ path: base, method: 'get', status: 200, headers: { ...headers }, body: structuredClone(body) })
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''; child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close'); return { code, stderr }
  }
  try {
    for (const fixture of [good(zero), good(mixed)]) assert.equal((await run(fixture)).code, 0, JSON.stringify(fixture))
    const invalids = [
      ['missing counter', f => { delete f.body.paused }],
      ['missing evaluatedOn', f => { delete f.body.evaluatedOn }],
      ['null counter', f => { f.body.paused = null }],
      ['string counter', f => { f.body.paused = '0' }],
      ['fractional counter', f => { f.body.paused = 0.5 }],
      ['negative counter', f => { f.body.paused = -1 }],
      ['extra field', f => { f.body.extra = true }],
      ['inconsistent total', f => { f.body.total++ }],
      ['ETag present', f => { f.headers.etag = '"1"' }],
      ['wrong content type', f => { f.headers['content-type'] = 'text/plain' }],
      ['missing no-store', f => { delete f.headers['cache-control'] }],
      ['missing request ID', f => { delete f.headers['x-request-id'] }],
    ]
    for (const [name, mutate] of invalids) await t.test(name, async () => {
      const fixture = good(mixed); mutate(fixture)
      const result = await run(fixture)
      assert.notEqual(result.code, 0, `${name} unexpectedly accepted`)
    })
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('subject fixtures enforce Location, ETag, list envelope, concurrency problems, and strict bodies', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'tendo-api-subject-'))
  const fixturePath = join(directory, 'responses.json')
  const household = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b61'
  const id = '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70'
  const collection = '/api/v1/households/{householdId}/subjects'
  const item = '/api/v1/households/{householdId}/subjects/{subjectId}'
  const base = { 'x-request-id': 'contract-check', 'cache-control': 'no-store' }
  const json = { ...base, 'content-type': 'application/json' }
  const problem = { ...base, 'content-type': 'application/problem+json' }
  const subject = { id, type: 'vehicle', name: 'Octavia', linkedUserId: null, archived: false, createdAt: '2026-10-07T10:00:00Z', updatedAt: '2026-10-07T10:00:00Z' }
  const created = { path: collection, method: 'post', status: 201, headers: { ...json, etag: '"1"', location: `/api/v1/households/${household}/subjects/${id}` }, body: subject }
  const reused = { path: collection, method: 'post', status: 422, headers: problem, body: { type: 'about:blank', title: 'Unprocessable Entity', status: 422, code: 'idempotency_key_reused' } }
  const list = { path: collection, method: 'get', status: 200, headers: json, body: { items: [subject], nextCursor: null } }
  const listNext = { ...structuredClone(list), body: { items: [subject], nextCursor: 'czE6MDE5OGEyZjA' } }
  const got = { path: item, method: 'get', status: 200, headers: { ...json, etag: '"1"' }, body: subject }
  const patched = { path: item, method: 'patch', status: 200, headers: { ...json, etag: '"2"' }, body: { ...subject, archived: true } }
  const failed = { path: item, method: 'patch', status: 412, headers: problem, body: { type: 'about:blank', title: 'Precondition Failed', status: 412, code: 'precondition_failed' } }
  const required = { path: item, method: 'patch', status: 428, headers: problem, body: { type: 'about:blank', title: 'Precondition Required', status: 428, code: 'precondition_required' } }
  const badQuery = { path: collection, method: 'get', status: 400, headers: problem, body: { type: 'about:blank', title: 'Bad Request', status: 400, code: 'invalid_query', parameter: 'limit' } }
  const invalid = { path: collection, method: 'post', status: 422, headers: problem, body: { type: 'about:blank', title: 'Validation Failed', status: 422, code: 'invalid_length', field: 'name' } }
  const run = async fixture => {
    await writeFile(fixturePath, JSON.stringify([fixture]))
    const child = spawn(process.execPath, [checker.pathname], { env: { ...process.env, API_RESPONSE_FIXTURES: fixturePath, SETUP_URL: undefined, CONTRACT_SETUP_ORIGIN: undefined }, stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
    const [code] = await once(child, 'close')
    return { code, stderr }
  }
  try {
    for (const fixture of [created, reused, list, listNext, got, patched, failed, required, badQuery, invalid]) assert.equal((await run(fixture)).code, 0, JSON.stringify(fixture))
    for (const parameter of ['subjectId', 'responsibleUserId', 'workflowState', 'attention', 'recurring', 'sort', 'attentionDate', 'q']) {
      const accepted = structuredClone(badQuery); accepted.body.parameter = parameter
      assert.equal((await run(accepted)).code, 0, `accepted query parameter ${parameter}`)
    }
    for (const [name, fixture, mutate, diagnostic] of [
      ['created without ETag', created, f => { delete f.headers.etag }, 'missing ETag'],
      ['created without Location', created, f => { delete f.headers.location }, 'missing Location'],
      ['created with wrong Location', created, f => { f.headers.location = '/api/v1/subjects/1' }, 'invalid Location'],
      ['weak ETag', got, f => { f.headers.etag = 'W/"1"' }, 'ETag does not match'],
      ['zero version ETag', patched, f => { f.headers.etag = '"0"' }, 'ETag does not match'],
      ['patched without ETag', patched, f => { delete f.headers.etag }, 'missing ETag'],
      ['list missing nextCursor', list, f => { delete f.body.nextCursor }, 'body invalid'],
      ['list nextCursor wrong type', list, f => { f.body.nextCursor = 5 }, 'body invalid'],
      ['list item extra field', list, f => { f.body.items[0].householdId = household }, 'body invalid'],
      ['subject leaks version', got, f => { f.body.version = 1 }, 'body invalid'],
      ['subject extra field', created, f => { f.body.extra = true }, 'body invalid'],
      ['subject unknown type', got, f => { f.body.type = 'robot' }, 'body invalid'],
      ['subject missing archived', got, f => { delete f.body.archived }, 'body invalid'],
      ['412 status mismatch', failed, f => { f.body.status = 428 }, 'problem status does not match HTTP status'],
      ['412 wrong media', failed, f => { f.headers['content-type'] = 'application/json' }, 'wrong media type'],
      ['428 documented on get is undocumented', { ...required, method: 'get', path: item }, () => {}, 'undocumented HTTP 428'],
      ['query problem unknown parameter', badQuery, f => { f.body.parameter = 'offset' }, 'body invalid'],
      ['422 unknown field', invalid, f => { f.body.field = 'archived' }, 'body invalid'],
      ['422 reused key with field rejected', reused, f => { f.body.field = 'name' }, 'body invalid'],
      ['422 reused key missing code rejected', reused, f => { delete f.body.code }, 'body invalid'],
      ['422 field validation missing field rejected', invalid, f => { delete f.body.field }, 'body invalid'],
      ['422 unrecognized problem code rejected by schema', invalid, f => { f.body.code = 'not_a_documented_validation_code' }, 'body invalid'],
      ['201 missing Location rejected', created, f => { delete f.headers.location }, 'missing Location'],
      ['201 missing ETag rejected', created, f => { delete f.headers.etag }, 'missing ETag'],
      ['422 body/status disagreement rejected', invalid, f => { f.body.status = 400 }, 'problem status does not match HTTP status'],

      ['422 reused key on patch rejected', { ...reused, path: item, method: 'patch' }, () => {}, 'body invalid'],
      ['undocumented status on list', list, f => { f.status = 412 }, 'undocumented HTTP 412'],
    ]) {
      await t.test(name, async () => {
        const copy = structuredClone(fixture)
        mutate(copy)
        const result = await run(copy)
        assert.notEqual(result.code, 0)
        assert.match(result.stderr, new RegExp(diagnostic))
      })
    }
  } finally { await rm(directory, { recursive: true, force: true }) }
})

test('error examples name only codes the server sends and listInvitations documents every query parameter', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const { httpMethods, operationParameters, resolve } = await import('./openapi-doc.mjs')
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const unsentCodes = new Set(['invalid_forwarded_request', 'forbidden_origin', 'origin_not_allowed', 'invalid_timezone'])
  const offenders = []
  for (const [path, pathItem] of Object.entries(contract.paths)) {
    for (const method of httpMethods.filter(method => pathItem[method])) {
      for (const [status, rawResponse] of Object.entries(pathItem[method].responses)) {
        if (!/^[45]/.test(status)) continue
        for (const media of Object.values(resolve(contract, rawResponse).content ?? {})) {
          const examples = [media.example, ...Object.values(media.examples ?? {}).map(example => resolve(contract, example)?.value)]
          for (const example of examples) if (unsentCodes.has(example?.code)) offenders.push(`${method.toUpperCase()} ${path} ${status} example code ${example.code}`)
        }
      }
    }
  }
  const listing = contract.paths['/api/v1/households/{householdId}/invitations']
  const queryNames = [...operationParameters(contract, listing, listing.get).values()].filter(parameter => parameter.in === 'query').map(parameter => parameter.name)
  const enumValues = contract.components.schemas.QueryProblem.allOf[1].properties.parameter.enum
  const undocumentedQueryParameters = queryNames.filter(name => !enumValues.includes(name))
  assert.deepEqual({ unsentCodes: offenders, undocumentedQueryParameters }, { unsentCodes: [], undocumentedQueryParameters: [] })
})

test('MCP policy event scope lists accept empty arrays and still reject a non-scope value (#942)', async () => {
  const { readFile } = await import('node:fs/promises')
  const { parse } = await import('yaml')
  const Ajv2020 = (await import('ajv/dist/2020.js')).default
  const contract = parse(await readFile(new URL('./openapi.yaml', import.meta.url), 'utf8'))
  const ajv = new Ajv2020({ strict: false })
  for (const [name, schema] of Object.entries(contract.components.schemas)) ajv.addSchema(schema, `#/components/schemas/${name}`)
  const validate = ajv.compile(contract.components.schemas.McpPolicyEvent)
  // The bodies the Go test TestPolicyEventScopeListsSerializeEmptyArrays pins.
  const household = {
    id: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b70', policy: 'household', householdId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4c01',
    actorUserId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63', actorLogin: null, targetUserId: null, targetLogin: null,
    enabled: null, defaultAccountEnabled: null, scopes: null, allowedScopes: [], deniedScopes: ['tendo:read', 'tendo:write'],
    occurredAt: '2026-11-24T10:00:00Z',
  }
  const personal = {
    id: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b71', policy: 'user',
    actorUserId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63', actorLogin: null, targetUserId: '0198a2f0-7c1e-7a53-9b0e-5d3f2c1a4b63', targetLogin: null,
    enabled: true, defaultAccountEnabled: null, scopes: ['tendo:read'], allowedScopes: ['tendo:read'], deniedScopes: [],
    occurredAt: '2026-11-24T10:00:00Z',
  }
  assert.equal(validate(household), true, JSON.stringify(validate.errors))
  assert.equal(validate(personal), true, JSON.stringify(validate.errors))
  assert.equal(validate({ ...personal, deniedScopes: ['tendo:admin'] }), false)
  assert.equal(validate({ ...personal, allowedScopes: ['tendo:read', 'tendo:read'] }), false)
})
