import { copyFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const name = process.platform === 'win32' ? 'dsh-text-image.exe' : 'dsh-text-image'
const target = process.env.CARGO_TARGET_DIR || 'target'
await mkdir('bin', { recursive: true })
await copyFile(join(target, 'release', name), join('bin', name))
