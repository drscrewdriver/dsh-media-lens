/**
 * Client dictionary parity gate: zh is the source of truth for the key set, so
 * every shipped language must carry exactly the same keys with non-empty text,
 * and every extra language must point at the same dictionary instance.
 */
import { describe, expect, it } from 'vitest'
import { NS, dictionaries, extraLanguages, zh } from '../src/client/locales.ts'

const zhKeys = Object.keys(zh)

describe('media-lens client dictionaries', () => {
  it('ships ten languages whose key sets equal the zh source set', () => {
    expect(Object.keys(dictionaries)).toHaveLength(10)
    for (const lang of ['zh', 'en', 'ja', 'ko', 'fr', 'de', 'it', 'ru', 'es', 'pt']) {
      expect(dictionaries[lang], lang).toBeDefined()
      expect(Object.keys(dictionaries[lang] ?? {}), lang).toEqual(zhKeys)
    }
  })

  it('keeps the namespace stable and never leaves a translation empty', () => {
    expect(NS).toBe('dsh-media-lens')
    for (const [lang, dict] of Object.entries(dictionaries)) {
      for (const key of zhKeys) {
        const value = dict[key] ?? ''
        expect(typeof dict[key], `${lang}.${key}`).toBe('string')
        expect(value.trim(), `${lang}.${key}`).not.toBe('')
      }
    }
  })

  it('registers each non-built-in language exactly once against its dictionary', () => {
    const expectedIds = Object.keys(dictionaries).filter((lang) => lang !== 'zh' && lang !== 'en')
    expect(extraLanguages.map((entry) => entry.id)).toEqual(expectedIds)
    for (const entry of extraLanguages) {
      expect(entry.dict, entry.id).toBe(dictionaries[entry.id])
      expect(entry.label.trim(), entry.id).not.toBe('')
      expect(entry.label, entry.id).not.toBe(entry.id)
    }
    expect(new Set(extraLanguages.map((entry) => entry.label)).size).toBe(extraLanguages.length)
  })

  it('keeps long hint copy longer than its label in every language', () => {
    // A hint that collapsed to its label text would signal a copy/paste stub.
    for (const [lang, dict] of Object.entries(dictionaries)) {
      expect((dict['modelsHint'] ?? '').length, lang).toBeGreaterThan((dict['modelsTitle'] ?? '').length)
      expect((dict['refineEnabled'] ?? '').length, lang).toBeGreaterThan(3)
    }
  })
})
