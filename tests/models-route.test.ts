/**
 * /api/dsh-media-lens/models settings-card candidate route: soft-reads the host
 * webServer, registers both exact paths once, disposes them through ctx.effect,
 * and serializes the discovery snapshot down to provider/id/name/value.
 */
import { describe, expect, it } from 'vitest'
import { wireModelsRoute } from '../src/models-route.ts'
import type { DiscoverySnapshot } from '../src/discovery.ts'
import type { DiscoveredModel } from '../src/discovery.ts'

function model(provider: string, id: string, name: string): DiscoveredModel {
  return { provider, id, name, modalities: ['text'] }
}

function snapshot(): DiscoverySnapshot {
  const gpt = model('openai', 'gpt-4o', 'GPT-4o')
  const claude = model('anthropic', 'claude', 'Claude')
  return {
    available: true,
    models: [gpt, claude],
    groups: { image: [gpt], audio: [claude], video: [], pdf: [] },
  }
}

interface Registered { kind: string; path: string; handler: (req: unknown, res: unknown) => void }

function fakeCtx(webServer?: unknown, throwOnGet = false) {
  const routes: Registered[] = []
  const effects: Array<{ factory: () => () => void; label: string | undefined }> = []
  const injected: Array<{ deps: string[]; cb: (arg: unknown) => void }> = []
  const ctx = {
    get: (name: string) => {
      if (throwOnGet) throw new Error('service webServer is not registered')
      return name === 'webServer' ? webServer : undefined
    },
    effect: (factory: () => () => void, label?: string) => { effects.push({ factory, label }) },
    inject: (deps: string[], cb: (arg: unknown) => void) => { injected.push({ deps, cb }) },
  }
  return { ctx: ctx as never, routes, effects, injected }
}

function fakeWebServer(routes: Registered[], disposed: string[], failOnRegister = false) {
  return {
    register(route: Registered) {
      if (failOnRegister) throw new Error('kaput')
      routes.push(route)
      return () => { disposed.push(route.path) }
    },
  }
}

function fakeRes() {
  const calls: Array<{ code: number; headers?: Record<string, string>; body?: string }> = []
  const res = {
    writeHead: (code: number, headers?: Record<string, string>) => { calls.push({ code, headers }) },
    end: (body?: string) => { calls.push({ code: -1, body }) },
  }
  return { res: res as never, calls }
}

describe('registered-model candidates route', () => {
  it('mounts both exact paths once and disposes them through ctx.effect', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx, effects, injected } = fakeCtx(fakeWebServer(routes, disposed))
    wireModelsRoute(ctx, snapshot, () => {})

    expect(routes.map((route) => route.path)).toEqual([
      '/endpoint/dsh-media-lens/models',
      '/api/dsh-media-lens/models',
    ])
    expect(routes.every((route) => route.kind === 'exact')).toBe(true)
    expect(injected).toHaveLength(0)
    expect(effects).toHaveLength(1)
    expect(effects[0]?.label).toContain('registered-model candidates route')
    const dispose = effects[0]!.factory()
    expect(disposed).toHaveLength(0)
    dispose()
    expect(disposed.sort()).toEqual(['/api/dsh-media-lens/models', '/endpoint/dsh-media-lens/models'])
  })

  it('serializes candidates to provider/id/name/value and hides runtime fields', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx } = fakeCtx(fakeWebServer(routes, disposed))
    wireModelsRoute(ctx, snapshot, () => {})
    const { res, calls } = fakeRes()

    routes[0]!.handler({}, res)

    expect(calls[0]?.code).toBe(200)
    expect(calls[0]?.headers?.['content-type']).toBe('application/json; charset=utf-8')
    const body = JSON.parse(calls[1]!.body!) as {
      ok: boolean
      available: boolean
      groups: Record<string, Array<Record<string, string>>>
      all: unknown[]
    }
    expect(body.ok).toBe(true)
    expect(body.available).toBe(true)
    expect(body.groups['image']?.[0]).toEqual({
      provider: 'openai', id: 'gpt-4o', name: 'GPT-4o', value: 'openai/gpt-4o',
    })
    expect(body.all).toHaveLength(2)
    expect(JSON.stringify(body)).not.toContain('modalities')
  })

  it('answers a 500 JSON payload when the snapshot throws', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx } = fakeCtx(fakeWebServer(routes, disposed))
    wireModelsRoute(ctx, () => { throw new Error('discovery exploded') }, () => {})
    const { res, calls } = fakeRes()

    routes[0]!.handler({}, res)

    expect(calls[0]?.code).toBe(500)
    const body = JSON.parse(calls[1]!.body!) as { ok: boolean; error: string }
    expect(body.ok).toBe(false)
    expect(body.error).toBe('discovery exploded')
  })

  it('ignores responses without a writable head/end pair', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx } = fakeCtx(fakeWebServer(routes, disposed))
    wireModelsRoute(ctx, snapshot, () => {})

    expect(() => routes[0]!.handler({}, undefined)).not.toThrow()
    expect(() => routes[0]!.handler({}, { writeHead: () => {} })).not.toThrow()
  })

  it('falls back to ctx.inject when the host webServer is absent or unreachable', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx, injected, effects } = fakeCtx(undefined, true)
    const logs: string[] = []
    wireModelsRoute(ctx, snapshot, (message) => logs.push(message))

    expect(injected).toHaveLength(1)
    expect(injected[0]?.deps).toEqual(['webServer'])
    expect(routes).toHaveLength(0)
    expect(logs).toHaveLength(0)

    injected[0]!.cb({ webServer: fakeWebServer(routes, disposed) })
    injected[0]!.cb({ webServer: fakeWebServer(routes, disposed) })
    expect(routes).toHaveLength(2)
    expect(effects).toHaveLength(1)
    expect(logs).toEqual(['[media-lens] registered-model candidates route mounted'])
  })

  it('logs registration failures instead of throwing at plugin load', () => {
    const routes: Registered[] = []
    const disposed: string[] = []
    const { ctx, injected, effects } = fakeCtx(undefined, true)
    const logs: string[] = []
    wireModelsRoute(ctx, snapshot, (message) => logs.push(message))

    expect(() => injected[0]!.cb({ webServer: fakeWebServer(routes, disposed, true) })).not.toThrow()
    expect(routes).toHaveLength(0)
    expect(effects).toHaveLength(0)
    expect(logs).toHaveLength(1)
    expect(logs[0]).toContain('models route registration failed: kaput')
  })
})
