import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after } from 'node:test'
import { parse } from 'yaml'

// Each checker child process would otherwise parse the same 500 KB openapi.yaml
// (about 200 ms per process). This test-only helper parses it once per test file
// and exposes the JSON copy to every child through TENDO_CONTRACT_CACHE. The
// checker verifies the copy's sha256 against the YAML bytes it reads, so a stale
// or mismatched copy falls back to parsing the YAML and cannot change a check.
// Children inherit process.env, so setting it here reaches every spawn in the file.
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
