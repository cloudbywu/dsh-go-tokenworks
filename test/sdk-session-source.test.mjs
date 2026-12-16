import assert from 'node:assert/strict'
import { test } from 'node:test'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { apply } from '../lib/index.js'

const root = process.env.DSH_GO_ROOT || path.resolve('..', 'dsh-Go-2.0.0', 'tokenworks')
const sdk = path.join(root, 'sdk/plugin-kit/lib/testing.js')
test('patched SDK registers a single native source and disposes it with the plugin',
  {skip: !existsSync(sdk) && !process.env.DSH_GO_ROOT ? 'Set DSH_GO_ROOT to the patched dsh-go checkout' : false},
  async () => {
    const {createTestHost} = await import(pathToFileURL(sdk))
    let fallback = 0
    const host = createTestHost({ services: { webServer: { register(){ fallback++ } } } })
    apply(host.ctx, {dataDir:mkdtempSync(path.join(tmpdir(),'tw-sdk-')), iwan:false})
    try {
      assert.equal(fallback,0)
      const source = host.sessionSources.get('tokenworks')
      assert.deepEqual(await source.list(),{connected:false,workspaces:[],sessions:[]})
      for(const method of ['open','prompt','cancel','release','respond']) assert.equal(typeof source[method],'function')
    } finally { host.dispose() }
    assert.equal(host.sessionSources.size,0)
  })
