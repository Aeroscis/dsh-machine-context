import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  CustomFieldStore,
  collectCustomFields,
  normalizeFieldDefinition,
  runCollectScript,
  scriptValueToText,
} from '../lib/custom-fields.js'
import { StoreError } from '../lib/store.js'

test('normalizeFieldDefinition validates key, reserved names, and shapes', () => {
  const field = normalizeFieldDefinition({ key: 'battery_health', label: '电池健康', description: ' 健康度 ', collect: 'async function collect() { return 1 }' })
  assert.deepEqual(field, {
    key: 'battery_health',
    label: '电池健康',
    description: '健康度',
    collect: 'async function collect() { return 1 }',
  })
  assert.throws(() => normalizeFieldDefinition({ key: '' }), StoreError)
  assert.throws(() => normalizeFieldDefinition({ key: '1abc' }), StoreError)
  assert.throws(() => normalizeFieldDefinition({ key: 'notes' }), StoreError)
  assert.throws(() => normalizeFieldDefinition({ key: 'id' }), StoreError)
})

test('CustomFieldStore persists definitions and rejects duplicates', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-fields-'))
  try {
    const store = new CustomFieldStore({ dataDir: dir })
    assert.deepEqual(store.read(), [])
    const saved = store.write([{ key: 'battery', label: '电池' }])
    assert.equal(saved.length, 1)
    assert.equal(store.read()[0].key, 'battery')
    assert.throws(() => store.write([{ key: 'K', label: 'a' }, { key: 'k', label: 'b' }]), StoreError)
    writeFileSync(join(dir, 'fields.json'), '{ bad json', 'utf8')
    assert.throws(() => store.read(), StoreError)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runCollectScript executes async collect(ctx) with read-only helpers', async () => {
  const result = await runCollectScript('async function collect(ctx) { return ctx.platform + ":" + ctx.hostname }')
  assert.equal(result.ok, true)
  assert.match(String(result.value), /:./u)

  const json = await runCollectScript('async function collect() { return { ok: true, n: 3 } }')
  assert.equal(json.ok, true)
  assert.deepEqual(json.value, { ok: true, n: 3 })
  assert.equal(scriptValueToText(json.value), '{\n  "ok": true,\n  "n": 3\n}')

  const missing = await runCollectScript('const x = 1')
  assert.equal(missing.ok, false)
  assert.match(missing.error, /collect/u)

  const thrown = await runCollectScript('async function collect() { throw new Error("boom") }')
  assert.equal(thrown.ok, false)
  assert.match(thrown.error, /boom/u)
})

test('runCollectScript can read a file via ctx.readFile and times out infinite loops', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mc-script-'))
  try {
    const file = join(dir, 'value.txt')
    writeFileSync(file, 'hello-script', 'utf8')
    const read = await runCollectScript(`async function collect(ctx) { return await ctx.readFile(${JSON.stringify(file)}) }`)
    assert.equal(read.ok, true)
    assert.equal(read.value, 'hello-script')

    const timeout = await runCollectScript('async function collect() { while (true) {} }', 400)
    assert.equal(timeout.ok, false)
    assert.match(timeout.error, /超时/u)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('collectCustomFields isolates individual script failures', async () => {
  const results = await collectCustomFields([
    { key: 'ok', label: 'OK', collect: 'async function collect() { return "fine" }' },
    { key: 'bad', label: 'Bad', collect: 'async function collect() { throw new Error("nope") }' },
    { key: 'manual', label: 'Manual' },
  ])
  assert.equal(results.length, 2)
  assert.equal(results[0].text, 'fine')
  assert.equal(results[1].key, 'bad')
  assert.match(results[1].error, /nope/u)
})
