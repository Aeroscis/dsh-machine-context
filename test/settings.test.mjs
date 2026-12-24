import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { DEFAULT_INJECTION_SERVICE_LIMIT, loadInjectionSettings, normalizeServiceLimit, saveInjectionSettings } from '../lib/settings.js'

test('injection settings default to 2 and round-trip number or all', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-settings-'))
  try {
    assert.equal(DEFAULT_INJECTION_SERVICE_LIMIT, 2)
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 2 })
    assert.deepEqual(saveInjectionSettings(dir, { serviceLimit: '3' }), { serviceLimit: 3 })
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 3 })
    assert.deepEqual(saveInjectionSettings(dir, { serviceLimit: 'all' }), { serviceLimit: 'all' })
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 'all' })
    assert.deepEqual(saveInjectionSettings(dir, { serviceLimit: 0 }), { serviceLimit: 0 })
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 0 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('injection settings reject invalid values and fall back when file is corrupt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-settings-'))
  try {
    assert.throws(() => normalizeServiceLimit(-1), /大于等于 0/u)
    assert.throws(() => normalizeServiceLimit('abc'), /大于等于 0/u)
    assert.throws(() => normalizeServiceLimit(1.5), /大于等于 0/u)
    writeFileSync(join(dir, 'settings.json'), '{not json', 'utf8')
    assert.deepEqual(loadInjectionSettings(dir), { serviceLimit: 2 })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
