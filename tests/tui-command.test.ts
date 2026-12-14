/**
 * /media TUI command: one-line clips, capped line counts, settings-section
 * lookup with an endpoints fallback, and a single-line --json projection.
 */
import { describe, expect, it } from 'vitest'
import { clip, describeSection, registerMediaCommand, renderLines, runMediaCommand } from '../src/tui-command.ts'
import type { MediaDeps } from '../src/tui-command.ts'

function deps(section: Record<string, unknown> | undefined, attempts: string[] = []): MediaDeps {
  return { ns: 'dsh-media-lens', section: () => section, lastAttempts: () => attempts }
}

describe('clip', () => {
  it('folds newlines and trailing blanks into one short line', () => {
    expect(clip('a\nb\r\nc  ')).toBe('a b c')
    expect(clip('  padded  ')).toBe('  padded')
  })

  it('truncates past the width with an ellipsis and never exceeds it', () => {
    const long = 'x'.repeat(120)
    const clipped = clip(long, 10)
    expect(clipped).toHaveLength(10)
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped.slice(0, -1)).toBe('x'.repeat(9))
    expect(clip('short', 10)).toBe('short')
    expect(clip('x'.repeat(100))).toHaveLength(100)
  })
})

describe('renderLines', () => {
  it('keeps short blocks verbatim', () => {
    expect(renderLines(['one', 'two'])).toBe('one\ntwo')
    expect(renderLines(['one', 'two'], 2)).toBe('one\ntwo')
  })

  it('caps oversized blocks and announces the hidden remainder', () => {
    const lines = ['a', 'b', 'c', 'd', 'e']
    const rendered = renderLines(lines, 3).split('\n')
    expect(rendered).toHaveLength(3)
    expect(rendered.slice(0, 2)).toEqual(['a', 'b'])
    expect(rendered[2]).toContain('还有 3 行')
    expect(rendered[2]).toContain('--all')
  })
})

describe('describeSection', () => {
  const ctxWith = (describe: (() => unknown) | undefined) =>
    ({ get: (name: string) => (name === 'settings' ? { describe } : undefined) }) as never

  it('returns the section whose namespace matches first', () => {
    const section = describeSection(ctxWith(() => [
      { ns: 'other', value: { irrelevant: true } },
      { ns: 'dsh-media-lens', value: { endpoints: ['a'], cooldownMs: 5 } },
    ]), 'dsh-media-lens')
    expect(section).toEqual({ endpoints: ['a'], cooldownMs: 5 })
    expect(section?.['cooldownMs']).toBe(5)
  })

  it('falls back to the entry carrying the endpoints needle', () => {
    const section = describeSection(ctxWith(() => [
      { ns: 'other', value: { unrelated: true } },
      { ns: 'another', value: { endpoints: [{ command: 'x' }] } },
    ]), 'dsh-media-lens')
    expect(section).toEqual({ endpoints: [{ command: 'x' }] })
  })

  it('returns undefined for absent, non-object and needle-less entries', () => {
    expect(describeSection(ctxWith(undefined), 'dsh-media-lens')).toBeUndefined()
    expect(describeSection(ctxWith(() => ({ namespaces: 'nope' })), 'dsh-media-lens')).toBeUndefined()
    expect(describeSection(ctxWith(() => [{ ns: 'dsh-media-lens', value: null }]), 'dsh-media-lens')).toBeUndefined()
    expect(describeSection(ctxWith(() => [{ ns: 'other', value: { nothing: 1 } }]), 'dsh-media-lens')).toBeUndefined()
  })

  it('accepts a namespaces wrapper envelope', () => {
    const section = describeSection(
      ctxWith(() => ({ namespaces: [{ ns: 'dsh-media-lens', value: { model: 'm' } }] })),
      'dsh-media-lens',
    )
    expect(section).toEqual({ model: 'm' })
  })
})

describe('runMediaCommand status', () => {
  it('reports a missing section with the next step', () => {
    const result = runMediaCommand('', deps(undefined))
    expect(result.kind).toBe('success')
    expect(result.text).toContain('缺失')
    expect(result.text).toContain('next')
  })

  it('prints section keys, caps them at ten and appends fallback attempts', () => {
    const section: Record<string, unknown> = {}
    for (let i = 0; i < 12; i += 1) section[`field${i}`] = i
    const result = runMediaCommand('status', deps(section, ['registered:auto failed', 'configured:openai failed']))
    const lines = result.text.split('\n')
    expect(lines[0]).toContain('已加载')
    expect(lines.filter((line) => line.includes('field')).length).toBe(10)
    expect(result.text).toContain('还有 2 个字段')
    expect(result.text).toContain('last fallbacks')
    expect(result.text).toContain('registered:auto failed')
    expect(lines.every((line) => line.length <= 100)).toBe(true)
  })

  it('rejects an unknown subcommand with an error kind', () => {
    const result = runMediaCommand('frobnicate', deps({}))
    expect(result.kind).toBe('error')
    expect(result.text).toContain('未知子命令')
    expect(result.text).toContain('/media help')
  })

  it('emits one-line JSON for both success and error projections', () => {
    const ok = runMediaCommand('status --json', deps({ cooldownMs: 5 }, ['x failed']))
    expect(ok.text).not.toContain('\n')
    const okBody = JSON.parse(ok.text) as { ok: boolean; cmd: string; data: { section: Record<string, unknown> } }
    expect(okBody.ok).toBe(true)
    expect(okBody.cmd).toBe('media')
    expect(okBody.data.section).toEqual({ cooldownMs: 5 })

    const bad = runMediaCommand('bogus --json', deps({}))
    expect(bad.text).not.toContain('\n')
    const badBody = JSON.parse(bad.text) as { ok: boolean; error: { message: string } }
    expect(badBody.ok).toBe(false)
    expect(badBody.error.message).toContain('未知子命令')
  })

  it('serves help text and a help JSON marker', () => {
    expect(runMediaCommand('help', deps({})).text).toContain('/media status')
    const help = JSON.parse(runMediaCommand('? --json', deps({})).text) as { ok: boolean; data: { help: boolean } }
    expect(help.ok).toBe(true)
    expect(help.data.help).toBe(true)
  })
})

describe('registerMediaCommand', () => {
  it('registers the media command and wires its handler to runMediaCommand', () => {
    const registered: Array<Record<string, unknown>> = []
    const ctx = { commands: { register: (definition: Record<string, unknown>) => { registered.push(definition) } } } as never
    registerMediaCommand(ctx, deps({ cooldownMs: 5 }))

    expect(registered).toHaveLength(1)
    expect(registered[0]?.['definitionId']).toBe('dsh-media-lens')
    expect(registered[0]?.['name']).toBe('media')
    expect(registered[0]?.['description']).toContain('settings section')
    const handler = registered[0]?.['handler'] as (invocation: { rawInput?: string }) => { kind: string; text: string }
    const result = handler({ rawInput: '--json' })
    expect(result.kind).toBe('success')
    expect(JSON.parse(result.text)).toMatchObject({ ok: true, cmd: 'media' })
  })

  it('stays silent when the host exposes no command registry', () => {
    expect(() => registerMediaCommand({} as never, deps({}))).not.toThrow()
    expect(() => registerMediaCommand({ commands: {} } as never, deps({}))).not.toThrow()
  })
})
