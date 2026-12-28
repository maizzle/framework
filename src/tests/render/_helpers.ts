import { mkdtempSync, realpathSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

export function createTempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'maizzle-render-'))
  // The temp folder is a symlink on macOS, but Vite and process.cwd() use real paths
  return realpathSync(dir)
}

export function writeSfc(dir: string, path: string, content: string) {
  const full = join(dir, path)
  mkdirSync(join(dir, ...path.split('/').slice(0, -1)), { recursive: true })
  writeFileSync(full, content)
}
