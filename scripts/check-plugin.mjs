// Run the dsh-go plugin-kit checker from a local dsh-go checkout.
// Usage: DSH_GO_ROOT=/path/to/dsh-go npm run check
//        node scripts/check-plugin.mjs [path-to-dsh-go]
import { existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

const root = process.argv[2] || process.env.DSH_STOCK_ROOT || process.env.DSH_GO_ROOT || path.resolve('..', 'dsh-Go-2.0.0', 'dsh-Go-2.0.0')
const bin = path.join(root, 'sdk', 'plugin-kit', 'bin', 'check.mjs')
if (!existsSync(bin)) {
  console.error('dsh-go plugin-kit not found at', bin)
  console.error('clone dsh-go (v2.0.0 commit) and pass its path: node scripts/check-plugin.mjs <dsh-go>')
  process.exit(2)
}
const result = spawnSync(process.execPath, [bin, '.', '--load'], { stdio: 'inherit' })
process.exit(result.status ?? 1)
