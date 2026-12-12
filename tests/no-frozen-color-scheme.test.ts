// 幽灵 token 守卫（0.41.4 native-select 深色跟进 · media-lens 侧）。
//
// 缺陷形态：`const surface = 'var(--dsw-alias-bg-surface, rgba(127,127,127,0.12))'`
// —— 宿主从来没有 `--dsw-alias-bg-surface`（docs/native-control-color-scheme.md §3
// 已逐 tag 验证 0 命中），所以实际生效的永远是回退值。视觉风险低（回退是半透明灰），
// 但它让「这仓用了幽灵 token」的扫描永远报红，也让以后想改主题的人以为这个 token 存在。
//
// 守两条：① src/ 内 bg-surface 零命中；② surface 常量确实换成了真实 token bg-layer-3
// （防止有人直接删掉常量也算通过）。
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..')
const SRC = path.join(root, 'src')

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(p, out)
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(p)
  }
  return out
}

const files = walk(SRC)
const rel = (p: string) => path.relative(root, p).split(path.sep).join('/')

describe('设置卡片：不许引用幽灵 token --dsw-alias-bg-surface', () => {
  it('判据有效：src/ 下扫到了源码文件（否则下面的断言是空转）', () => {
    expect(files.length).toBeGreaterThan(10)
  })

  it('src/ 内 bg-surface 零命中', () => {
    const hits: string[] = []
    for (const f of files) {
      fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (/dsw-alias-bg-surface/.test(line)) hits.push(`${rel(f)}:${i + 1} ${line.trim()}`)
      })
    }
    expect(hits).toEqual([])
  })

  it('surface 常量用真实 token bg-layer-3（不是把常量删掉蒙混过关）', () => {
    const card = fs.readFileSync(path.join(SRC, 'client', 'MediaLensSettingsCard.tsx'), 'utf8')
    const m = card.match(/const surface = '([^']+)'/)
    expect(m, 'MediaLensSettingsCard.tsx 里找不到 surface 常量（判据失效）').toBeTruthy()
    expect(m![1]).toContain('--dsw-alias-bg-layer-3')
  })
})
