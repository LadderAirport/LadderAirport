// Enforces web/DESIGN.md: the UI is built only from HeroUI components and
// gravity-ui icons, with HeroUI semantic colors.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import test from 'node:test'

const root = new URL('../src/', import.meta.url).pathname

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? walk(full) : /\.(tsx?|css)$/.test(name) ? [full] : []
  })
}

const files = walk(root).map((file) => ({ file: relative(root, file), text: readFileSync(file, 'utf8') }))

const rules = [
  { name: 'raw form/control elements', re: /<(button|input|select|textarea|table)[\s>]/, hint: 'use HeroUI Button / TextField / Select / TextArea / Table' },
  { name: 'foreign UI or icon library', re: /from ['"](@radix-ui\/[^'"]+|lucide-react|class-variance-authority|@\/components\/ui\/[^'"]*)['"]/, hint: 'use @heroui/react and @gravity-ui/icons' },
  { name: 'hard-coded color', re: /(?:bg|text|border|from|to|via|ring|fill|stroke)-\[#|\b(?:bg|text|border)-(?:zinc|slate|gray|neutral|stone|red|green|blue|yellow|amber|emerald|cyan|violet|purple|orange|sky|indigo|pink|rose|lime|teal)-\d/, hint: 'use HeroUI semantic tokens (text-muted, text-danger, bg-surface …)' },
  { name: 'legacy source import', re: /legacy-src/, hint: 'legacy-src is reference only' },
]

for (const rule of rules) {
  test(`no ${rule.name}`, () => {
    const hits = []
    for (const { file, text } of files) {
      if (file === 'styles.css' && rule.name !== 'foreign UI or icon library') continue
      text.split('\n').forEach((line, i) => {
        if (rule.re.test(line)) hits.push(`${file}:${i + 1}: ${line.trim()}`)
      })
    }
    assert.deepEqual(hits, [], `${rule.hint}\n${hits.join('\n')}`)
  })
}
