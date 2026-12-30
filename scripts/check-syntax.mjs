/**
 * 入口与 lib/*.js 的语法检查。
 *
 * npm 脚本里的 `lib/*.js` 在 Windows 的 cmd 下不会展开成文件列表，`node --check lib/*.js`
 * 会把字面量 `lib/*.js` 当模块路径而报 MODULE_NOT_FOUND；这里用 Node 自己展开。
 */
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const files = [
  'index.js',
  'client.js',
  ...readdirSync(path.join(root, 'lib'))
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => `lib/${name}`),
]

for (const file of files) {
  execFileSync(process.execPath, ['--check', path.join(root, file)], { stdio: 'inherit' })
}
