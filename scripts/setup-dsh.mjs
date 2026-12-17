import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'

const runtime = join(homedir(), '.teachdesk', 'runtime')
const args = ['install', '--prefix', runtime, '--no-audit', '--no-fund', '@deepseek-ai/dsh@0.3.0-rc.3', 'node@24.22.3']
const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
