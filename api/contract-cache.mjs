import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { parse } from 'yaml'

// Test-only: parse openapi.yaml once per test file, not once per checker child process,
// and share the JSON copy through TENDO_CONTRACT_CACHE. This module is the only writer,
// and it writes into its private mktemp directory. Children inherit process.env.
const contractUrl = new URL('./openapi.yaml', import.meta.url)
const text = await readFile(contractUrl, 'utf8')
const directory = await mkdtemp(join(tmpdir(), 'tendo-contract-cache-'))
const cache = join(directory, 'contract.json')
await writeFile(cache, JSON.stringify({ digest: createHash('sha256').update(text).digest('hex'), contract: parse(text) }))
process.env.TENDO_CONTRACT_CACHE = cache

after(async () => {
  delete process.env.TENDO_CONTRACT_CACHE
  await rm(directory, { recursive: true, force: true })
})
