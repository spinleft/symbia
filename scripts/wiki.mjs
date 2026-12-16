import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const source = fileURLToPath(new URL('../docs/wiki/', import.meta.url))
const site = 'https://github.com/' + (process.env.GITHUB_REPOSITORY || 'spinleft/symbia')
const pages = new Map()
const navigation = new Set()
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const hash = (text) => createHash('sha256').update(text).digest('hex')
const marker = /^<!-- symbia-wiki:([a-f0-9]{64}) -->\n/

for (const entry of readdirSync(source, { withFileTypes: true })) {
  const name = entry.name
  if (name === 'README.md') continue
  if (!entry.isFile() || !/^(?:_Sidebar|_Footer|[\p{L}\p{N}][\p{L}\p{N}_-]*)\.md$/u.test(name))
    throw Error('Expected a Markdown page, got ' + name)
  const body = read(join(source, name)).trim()
  if (!body) throw Error('Empty page: ' + name)
  pages.set(name, body)
}
for (const name of ['Home.md', '_Sidebar.md', '_Footer.md']) {
  if (!pages.has(name)) throw Error('Missing ' + name)
}

// Keep relative links usable in the repository. GitHub Wiki URLs omit the extension.
for (const [name, body] of pages) {
  const rendered = body
    .split(/^(```[\s\S]*?^```\s*$)/gm)
    .map((part, i) => {
      if (i % 2) return part
      return part.replace(/\]\((?:\.\/)?([^():\s#]+\.md)(#[^)\s]+)?\)/gu, (_, file, fragment) => {
        if (!pages.has(file)) throw Error(name + ' links to missing page ' + file)
        if (name === '_Sidebar.md') navigation.add(file)
        return (
          '](' + site + '/wiki/' + encodeURIComponent(file.slice(0, -3)) + (fragment || '') + ')'
        )
      })
    })
    .join('')
  const edit = name.startsWith('_')
    ? ''
    : '\n\n---\n\n[在主仓库编辑本页 · Edit this page](' +
      site +
      '/edit/main/docs/wiki/' +
      encodeURIComponent(name) +
      ')'
  const text = rendered + edit + '\n'
  pages.set(name, '<!-- symbia-wiki:' + hash(text) + ' -->\n' + text)
}
for (const name of pages.keys()) {
  if (!name.startsWith('_') && !navigation.has(name)) throw Error('Add to _Sidebar.md: ' + name)
}
console.log('Validated ' + pages.size + ' Wiki files including navigation.')

// Only the publishing job passes a destination. Preserve unrelated Wiki pages.
const destination = process.argv[2]
if (destination) {
  if (!existsSync(join(destination, '.git'))) throw Error('Expected a separate Wiki checkout')
  const remote = execFileSync('git', ['remote', 'get-url', 'origin'], {
    cwd: destination,
    encoding: 'utf8',
  })
  if (remote.trim() !== site + '.wiki.git')
    throw Error('Destination must be the matching GitHub Wiki')
  const initial = readdirSync(destination).every((name) => ['.git', 'Home.md'].includes(name))
  const obsolete = []
  for (const entry of readdirSync(destination, { withFileTypes: true })) {
    if (!entry.name.endsWith('.md')) continue
    const path = join(destination, entry.name)
    if (!entry.isFile()) throw Error('Unexpected Wiki entry: ' + path)
    const content = read(path)
    const stamp = marker.exec(content)
    if (!stamp) {
      if (pages.has(entry.name) && !initial) throw Error('Unmanaged page: ' + path)
      continue
    }
    if (hash(content.slice(stamp[0].length)) !== stamp[1])
      throw Error('Direct Wiki edit detected. Reconcile with docs/wiki before publishing: ' + path)
    if (!pages.has(entry.name)) obsolete.push(path)
  }
  for (const [name, text] of pages) writeFileSync(join(destination, name), text)
  for (const path of obsolete) unlinkSync(path)
}
