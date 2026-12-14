/**
 * media_read_pdf tool contract: the PDF modality switch is a hard gate, the
 * direct-send provider only enters the chain when a registered PDF model
 * exists, and without one the tool degrades to local probe metadata instead of
 * pretending the document was read.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createReadPdfTool } from '../src/tools/read-pdf.ts'
import { buildPdfChain } from '../src/tools/chains.ts'
import { CooldownGate } from '../src/router/failover.ts'
import { EMPTY_SNAPSHOT } from '../src/discovery.ts'
import type { DiscoverySnapshot } from '../src/discovery.ts'

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n', 'ascii')

let dir: string | undefined

afterEach(async () => {
  if (dir !== undefined) await rm(dir, { recursive: true, force: true }).catch(() => {})
  dir = undefined
})

function withPdfModel(): DiscoverySnapshot {
  const model = { provider: 'openai', id: 'gpt-4o', name: 'GPT-4o', modalities: ['text', 'file'] }
  return { available: true, models: [model], groups: { image: [], audio: [], video: [], pdf: [model] } }
}

function deps(snapshot: DiscoverySnapshot, pdfEnabled = true) {
  return {
    registered: {
      llm: {} as never,
      attachments: {} as never,
      snapshot: () => snapshot,
      selectionFor: () => 'auto',
    },
    vlConfig: () => ({ baseUrl: '', apiKey: '', model: '' }),
    asrEndpoints: () => [],
    strictLocalOnly: () => false,
    modalityEnabled: () => pdfEnabled,
  }
}

const noop = (): void => {}
const openGate = new CooldownGate(60_000)

describe('media_read_pdf definition', () => {
  it('declares the pdf tool name, triggering description and a required path', () => {
    const tool = createReadPdfTool(deps(EMPTY_SNAPSHOT) as never, openGate as never, noop)
    expect(tool.name).toBe('media_read_pdf')
    expect(tool.description).toContain('PDF')
    expect(tool.description).toMatch(/local PDF document/)
    const parameters = JSON.parse(JSON.stringify(tool.parameters)) as {
      properties: Record<string, { required?: boolean }>
      required?: string[]
    }
    expect(parameters.properties['path']).toBeDefined()
    expect(parameters.properties['instruction']).toBeDefined()
    expect(parameters.required ?? []).toContain('path')
    expect(parameters.required ?? []).not.toContain('instruction')
  })

  it('rejects every call while the pdf modality switch is off', async () => {
    const tool = createReadPdfTool(deps(EMPTY_SNAPSHOT, false) as never, openGate as never, noop)
    await expect(tool.execute({ path: 'whatever.pdf' }, {} as never)).rejects.toThrow(/modalities\.pdf = false/)
    await expect(tool.execute({ path: 'whatever.pdf' }, {} as never)).rejects.toThrow(/^media-lens:/)
  })
})

describe('media_read_pdf chain composition', () => {
  it('puts the registered multimodal provider first when a pdf model exists', () => {
    const chain = buildPdfChain(deps(withPdfModel()) as never)
    expect(chain[0]?.name).toBe('multimodal:auto')
    expect(chain[0]?.media).toContain('pdf')
    expect(chain.map((provider) => provider.name)).toContain('local:metadata')
  })

  it('keeps only the local metadata fallback when no pdf model is registered', () => {
    const chain = buildPdfChain(deps(EMPTY_SNAPSHOT) as never)
    expect(chain).toHaveLength(1)
    expect(chain[0]?.name).toBe('local:metadata')
  })
})

describe('media_read_pdf execution', () => {
  it('degrades to probe metadata and records the provider instead of faking content', async () => {
    dir = await mkdtemp(join(tmpdir(), 'media-lens-pdf-'))
    const pdf = join(dir, 'report.pdf')
    await writeFile(pdf, PDF_BYTES)
    const tool = createReadPdfTool(deps(EMPTY_SNAPSHOT) as never, openGate as never, noop)
    const exec = { agent: { session: { header: { cwd: dir } } } }

    const result = (await tool.execute({ path: 'report.pdf', instruction: ' extract tables ' }, exec as never)) as {
      kind: string
      source: { path: string; sizeBytes: number }
      timeline?: { t: number; text: string }[]
      meta: { provider: string; degraded?: string; attempts: { provider: string; ok: boolean }[] }
    }

    expect(result.kind).toBe('pdf')
    expect(result.source.path.toLowerCase()).toBe(pdf.toLowerCase())
    expect(result.source.sizeBytes).toBe(PDF_BYTES.length)
    expect(result.meta.provider).toBe('local:metadata')
    expect(result.meta.degraded).toBe('local-metadata-only')
    expect(result.meta.attempts[0]?.provider).toBe('local:metadata')
    expect(result.meta.attempts[0]?.ok).toBe(true)
    expect(result.timeline?.[0]?.text).toContain('Metadata only')
  })

  it('reports a missing pdf file through the shared path guard', async () => {
    dir = await mkdtemp(join(tmpdir(), 'media-lens-pdf-'))
    const tool = createReadPdfTool(deps(EMPTY_SNAPSHOT) as never, openGate as never, noop)
    const exec = { agent: { session: { header: { cwd: dir } } } }
    await expect(tool.execute({ path: 'ghost.pdf' }, exec as never)).rejects.toThrow(/not found/)
  })
})
