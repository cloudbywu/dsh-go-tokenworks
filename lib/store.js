// SPDX-FileCopyrightText: 2026 dsh-go-tokenworks contributors
// SPDX-License-Identifier: AGPL-3.0-only

// Small JSON-file store: state (no secrets) and an owner-only secrets file.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export function defaultDataDir() {
  const home = process.env.DSH_HOME || path.join(homedir(), '.dsh')
  return path.join(home, 'dsh-go', 'tokenworks-plugin')
}

export class FileStore {
  /**
   * @param {{dir?: string}} [options]
   */
  constructor(options = {}) {
    this.dir = options.dir || defaultDataDir()
  }

  ensureDir() {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 })
  }

  /** Read one named JSON document (defaults to state.json). Missing/invalid -> null. */
  read(name = 'state') {
    return readJson(path.join(this.dir, name + '.json'))
  }

  /** Write one named JSON document atomically. Secrets get mode 0600. */
  write(name, value, secret = false) {
    this.ensureDir()
    writeJson(path.join(this.dir, name + '.json'), value, secret ? 0o600 : 0o600)
  }

  remove(name) {
    try { rmSync(path.join(this.dir, name + '.json'), { force: true }) } catch { /* ignore */ }
  }
}

function readJson(file) {
  try {
    if (!existsSync(file)) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function writeJson(file, value, mode) {
  const temporary = file + '.' + randomBytes(4).toString('hex') + '.tmp'
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: mode ?? 0o600 })
  renameSync(temporary, file)
  try { chmodSync(file, mode ?? 0o600) } catch { /* best effort on non-POSIX volumes */ }
}
