// SPDX-License-Identifier: AGPL-3.0-only
// Run via npm run pack:plugin. Only the exact archive printed here is published.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const { name, version, license, private: isPrivate, publishConfig, keywords, dsh } = JSON.parse(readFileSync('package.json', 'utf8'))
if (name !== 'dsh-go-tokenworks' || license !== 'AGPL-3.0-only' || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error('Unexpected plugin name, license or release version')
}
if (isPrivate || publishConfig?.access !== 'public' || publishConfig.registry !== 'https://registry.npmjs.org/') {
  throw new Error('Expected a public npm package')
}
if (dsh?.bundle?.patch !== './cordis.patch.yml' || !['dsh-plugin', 'dsh-bundle'].every(k => keywords?.includes(k))) {
  throw new Error('Check DSH bundle metadata and discovery keywords')
}
const folder = join('dist', 'v' + version)
mkdirSync(folder, { recursive: true })
const packages = JSON.parse(execFileSync(process.execPath, [
  process.env.npm_execpath, 'pack', '--offline', '--ignore-scripts', '--json', '--pack-destination', folder,
], { encoding: 'utf8' }))
const [pkg] = packages
if (packages.length !== 1 || pkg.filename !== name + '-' + version + '.tgz') throw new Error('Expected one versioned plugin TGZ')

const included = new Set(pkg.files.map(f => f.path))
const metadata = ['package.json', 'README.md', 'README.en.md', 'LICENSE', 'cordis.patch.yml', 'icon.svg',
  'docs/DETAIL.md', 'docs/THIRD-PARTY.md']
for (const path of included) {
  if (!metadata.includes(path) && !/^(lib|locale|vendor)\//.test(path)) throw new Error('Unexpected plugin file: ' + path)
  if (/\.(apk|aab|apks|xapk|patch|tgz|jks|keystore|pem|p12|zip)$/i.test(path) || path === 'lib/session-source-routes.js') {
    throw new Error('Not a plugin resource: ' + path)
  }
}
for (const path of [...metadata, 'lib/index.js', 'lib/remote-panel.js', 'lib/remote-library.js',
  'lib/remote-models.js', 'lib/subagent-tasks.js', 'lib/workspace-menu.js', 'lib/hive-work.js',
  'lib/remote-activity.js', 'lib/remote-recovery.js', 'lib/activity-views.js', 'lib/status-mcp.js',
  'lib/acp.js', 'lib/acp-stdio.js', 'lib/remote-image.js', 'vendor/channel-core/tokenworks_channel_core_bg.wasm',
  'vendor/channel-core/LICENSE', 'vendor/companion-protocol/LICENSE', 'vendor/dsh-ustc-iwan/LICENSE']) {
  if (!included.has(path)) throw new Error('Missing plugin file: ' + path)
}
const file = join(folder, pkg.filename)
const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
console.log(sha256 + '  ' + file)
