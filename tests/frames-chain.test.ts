/**
 * 抽帧链（frames）载荷错位回归 —— issue #1 / plan media-lens-frames-chain-fix。
 *
 * 纪律：
 * - 打桩 ffmpeg 桥（sampleFrames/cleanupPaths/probe）：CI 与开发机不一定装 ffmpeg，
 *   真抽帧慢且非确定。
 * - 帧文件写真实字节到临时目录：buildVlContent 只按扩展名判定媒体类型、不校验
 *   magic byte，但要 readFile，文件必须真实存在。
 * - 视频路径**不落盘**：任何"把 req.path 当图片发"的旧行为都会在 readFile 上抛
 *   ENOENT，从而被用例捕获。
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { LlmRuntime, RequestMessage } from '@deepseek-ai/dsh-llm'
import type { ModelSelection } from '../src/discovery.ts'
import { EMPTY_SNAPSHOT } from '../src/discovery.ts'
import type { LensRequest } from '../src/router/registry.ts'
import type { RegisteredDeps } from '../src/providers/registered.ts'
import { buildVlContent, imagePayloadItems } from '../src/providers/openai-vl.ts'
import { callRegisteredModel } from '../src/providers/registered.ts'
import { createLocalFileProvider } from '../src/providers/local-file.ts'
import { createConfiguredOpenAiProvider, createFrameLensProvider } from '../src/tools/chains.ts'
import { runChain } from '../src/router/failover.ts'

const ffmpegStub = vi.hoisted(() => ({
  sampleFrames: vi.fn(),
  cleanupPaths: vi.fn(async () => {}),
}))

vi.mock('../src/providers/ffmpeg.ts', () => ({
  sampleFrames: ffmpegStub.sampleFrames,
  cleanupPaths: ffmpegStub.cleanupPaths,
  probe: vi.fn(async () => ({ sizeBytes: 2048 })),
  hasFfmpeg: vi.fn(async () => true),
  reencode: vi.fn(async () => undefined),
  readFrameBytes: vi.fn(async () => new Uint8Array([1])),
}))

let dir = ''

/** 写 n 张真实 jpg 帧（内容不重要，扩展名决定 mediaType）。 */
async function writeFrames(count: number): Promise<{ t: number; path: string }[]> {
  const frames: { t: number; path: string }[] = []
  for (let i = 0; i < count; i++) {
    const path = join(dir, `frame-${String(i).padStart(2, '0')}.jpg`)
    await writeFile(path, Buffer.from([0xff, 0xd8, 0xff, 0xe0, i]))
    frames.push({ t: i + 0.5, path })
  }
  return frames
}

function baseReq(path: string): LensRequest {
  return { path, sizeBytes: 1024, media: 'video', budget: 'sampleFrames' }
}

function fakeLlm(answer: string): { calls: { messages: RequestMessage[] }[]; llm: LlmRuntime } {
  const calls: { messages: RequestMessage[] }[] = []
  const face = {
    stream(options: { messages: RequestMessage[] }) {
      calls.push({ messages: options.messages })
      async function* gen() {
        yield { type: 'text-delta', text: answer }
        yield { type: 'finish', reason: { kind: 'stop' } }
      }
      return gen()
    },
  }
  return { calls, llm: face as unknown as LlmRuntime }
}

function fakeAttachments() {
  return {
    saveImage: vi.fn(async (input: { name: string }) => ({ path: `img/${input.name}`, mediaType: 'image/jpeg', bytes: 4 })),
    saveFile: vi.fn(async (input: { name: string }) => ({ path: `file/${input.name}`, bytes: 4 })),
  }
}

function registeredDeps(llm: LlmRuntime, attachments: ReturnType<typeof fakeAttachments>): RegisteredDeps {
  return {
    llm,
    attachments: attachments as unknown as RegisteredDeps['attachments'],
    snapshot: () => EMPTY_SNAPSHOT,
    selectionFor: () => undefined,
  }
}

const selection: ModelSelection = { provider: 'p', model: 'm', source: 'explicit' }

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ml-frames-chain-'))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true }).catch(() => {})
})

describe('T1 imagePayloadItems 三分支（单一真源）', () => {
  it('frames 非空取帧、单图取 req.path、视频无帧返回空', async () => {
    const frames = await writeFrames(2)
    const videoPath = join(dir, 'test.mp4')
    const imagePath = join(dir, 'photo.png')

    expect(imagePayloadItems({ ...baseReq(videoPath), media: 'image', frames })).toEqual(frames)
    expect(imagePayloadItems({ ...baseReq(imagePath), media: 'image' })).toEqual([{ path: imagePath }])
    expect(imagePayloadItems({ ...baseReq(videoPath), media: 'video' })).toEqual([])
  })
})

describe('T2/T3 buildVlContent 载荷选择', () => {
  it('T2 抽帧形状：media=image + 2 帧 → 2 个 image_url、逐帧时间锚点，且不读视频路径', async () => {
    const frames = await writeFrames(2)
    const videoPath = join(dir, 'test.mp4')
    const content = (await buildVlContent({ ...baseReq(videoPath), media: 'image', frames })) as {
      type: string
      text?: string
      image_url?: { url: string }
    }[]

    const images = content.filter((part) => part.type === 'image_url')
    expect(images).toHaveLength(2)
    expect(images[0]?.image_url?.url.startsWith('data:image/jpeg;base64,')).toBe(true)

    const texts = content.filter((part) => part.type === 'text').map((part) => part.text ?? '')
    expect(texts.filter((text) => text.startsWith('Frame at t='))).toHaveLength(2)
    expect(texts.some((text) => text === 'Image:')).toBe(false)
  })

  it('T3 单图反向回归：无 frames + media=image 仍发 req.path 单图（文本 "Image:"）', async () => {
    const imagePath = join(dir, 'photo.png')
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const content = (await buildVlContent({ ...baseReq(imagePath), media: 'image' })) as {
      type: string
      text?: string
      image_url?: { url: string }
    }[]

    const images = content.filter((part) => part.type === 'image_url')
    expect(images).toHaveLength(1)
    expect(images[0]?.image_url?.url.startsWith('data:image/png;base64,')).toBe(true)
    expect(content.some((part) => part.type === 'text' && part.text === 'Image:')).toBe(true)
  })
})

describe('T4/T5 callRegisteredModel 逐帧发图与反向回归', () => {
  it('T4 抽帧形状：每一帧各 saveImage 一次、saveFile 零次，证据形状仍是 video', async () => {
    const frames = await writeFrames(2)
    const answer = JSON.stringify({ timeline: [{ t: 0.5, text: 'a cat' }, { t: 1.5, text: 'a dog' }] })
    const { calls, llm } = fakeLlm(answer)
    const attachments = fakeAttachments()

    const chunk = await callRegisteredModel(
      registeredDeps(llm, attachments),
      selection,
      { ...baseReq(join(dir, 'test.mp4')), media: 'image', frames },
    )

    expect(attachments.saveImage).toHaveBeenCalledTimes(2)
    expect(attachments.saveFile).not.toHaveBeenCalled()

    const blocks = calls[0]?.messages[0]?.content as { type: string; text?: string }[]
    expect(blocks.filter((block) => block.type === 'image')).toHaveLength(2)
    expect(blocks.some((block) => block.type === 'text' && (block.text ?? '').startsWith('Frame at t='))).toBe(true)

    expect(chunk.kind).toBe('video')
    expect(chunk.timeline).toHaveLength(2)
    expect(chunk.meta.provider).toBe('registered:p/m')
  })

  it('T5 反向回归：单图 saveImage 恰 1 次 / saveFile 0 次；视频直传仍走 saveFile', async () => {
    const imagePath = join(dir, 'photo.png')
    await writeFile(imagePath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const singleImage = fakeAttachments()
    const imageLlm = fakeLlm(JSON.stringify({ regions: [{ text: 'hello', kind: 'title' }] }))

    const imageChunk = await callRegisteredModel(
      registeredDeps(imageLlm.llm, singleImage),
      selection,
      { ...baseReq(imagePath), media: 'image', budget: 'full' },
    )
    expect(singleImage.saveImage).toHaveBeenCalledTimes(1)
    expect(singleImage.saveFile).not.toHaveBeenCalled()
    expect(imageChunk.kind).toBe('image')

    // 无 frames 的 video 直传：file 块（saveFile）不变——直传本就该读原始媒体。
    const clipPath = join(dir, 'clip.mp4')
    await writeFile(clipPath, Buffer.from([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]))
    const direct = fakeAttachments()
    const directLlm = fakeLlm(JSON.stringify({ timeline: [{ t: 0, text: 'x' }] }))
    const videoChunk = await callRegisteredModel(
      registeredDeps(directLlm.llm, direct),
      selection,
      { ...baseReq(clipPath), media: 'video', budget: 'full' },
    )
    expect(direct.saveImage).not.toHaveBeenCalled()
    expect(direct.saveFile).toHaveBeenCalledTimes(1)
    expect(videoChunk.kind).toBe('video')
  })
})

describe('T6 端到端：frames 链不再静默降级到 local:metadata', () => {
  it('抽帧成功后 meta.provider 以 frames: 开头，attempts 中无 local:metadata', async () => {
    const frames = await writeFrames(3)
    ffmpegStub.sampleFrames.mockResolvedValue(frames)
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ timeline: [{ t: 0.5, text: 'a cat on a sofa' }] }) } }],
    }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const framesProvider = createFrameLensProvider([
      createConfiguredOpenAiProvider(() => ({ baseUrl: 'https://vl.example/v1', apiKey: 'k', model: 'm' })),
    ])
    const result = await runChain(
      [framesProvider, createLocalFileProvider()],
      { ...baseReq(join(dir, 'test.mp4')), media: 'video', budget: 'sampleFrames', durationSec: 3 },
    )

    expect(result.kind).toBe('video')
    expect(result.meta.provider).toBe('frames:configured:openai')
    expect(result.meta.provider.startsWith('frames:')).toBe(true)
    expect(result.meta.attempts.some((attempt) => attempt.provider === 'local:metadata')).toBe(false)
    expect(result.timeline?.[0]?.text).toBe('a cat on a sofa')
    expect(ffmpegStub.cleanupPaths).toHaveBeenCalled()
  })
})
