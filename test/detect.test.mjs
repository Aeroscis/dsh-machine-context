import assert from 'node:assert/strict'
import os from 'node:os'
import test from 'node:test'

import {
  detectLocalFacts,
  formatCapacity,
  parseOsRelease,
  roleFromChassisType,
  storageFromDf,
  storageFromLsblk,
} from '../lib/detect.js'

test('parseOsRelease reads quoted and unquoted values', () => {
  const info = parseOsRelease('NAME="Arch Linux"\nID=arch\nPRETTY_NAME="Arch Linux"\nCOMMENT=\'x y\'\n')
  assert.equal(info.NAME, 'Arch Linux')
  assert.equal(info.ID, 'arch')
  assert.equal(info.COMMENT, 'x y')
})

test('formatCapacity formats binary units with bounded decimals', () => {
  assert.equal(formatCapacity(0), '')
  assert.equal(formatCapacity(512), '512 B')
  assert.equal(formatCapacity(1024), '1 KB')
  assert.equal(formatCapacity(1024 * 1024 * 1.5), '1.5 MB')
  assert.equal(formatCapacity(4 * 1024 ** 4), '4 TB')
  assert.equal(formatCapacity(892005777408), '831 GB')
})

test('roleFromChassisType recognizes laptop/desktop DMI codes', () => {
  assert.equal(roleFromChassisType('10'), 'laptop')
  assert.equal(roleFromChassisType(31), 'laptop')
  assert.equal(roleFromChassisType('3'), 'local')
  assert.equal(roleFromChassisType('unknown'), undefined)
  assert.equal(roleFromChassisType(undefined), undefined)
})

test('storageFromLsblk flattens mounted devices, skips swap/loop, and maps media', () => {
  const json = JSON.stringify({
    blockdevices: [
      {
        name: 'nvme0n1',
        mountpoint: null,
        size: 2000398934016,
        rota: false,
        tran: 'nvme',
        model: 'SanDisk Ultra 3D NVMe',
        type: 'disk',
        children: [
          { name: 'nvme0n1p1', mountpoint: '/', size: 1073741824000, rota: false, tran: 'nvme', type: 'part' },
          { name: 'nvme0n1p2', mountpoint: '[SWAP]', size: 8589934592, rota: false, tran: 'nvme', type: 'part' },
        ],
      },
      { name: 'sda1', mountpoint: '/mnt/cold', size: 4000787030016, rota: true, tran: 'sata', model: 'ST4000DM004', type: 'part' },
      { name: 'loop0', mountpoint: '/snap/core', size: 100, rota: false, type: 'loop' },
    ],
  })
  const rows = storageFromLsblk(json)
  assert.deepEqual(rows, [
    { mount: '/', device: 'nvme0n1p1', model: 'SanDisk Ultra 3D NVMe', capacity: '1000 GB', media: 'nvme', usage: '' },
    { mount: '/mnt/cold', device: 'sda1', model: 'ST4000DM004', capacity: '3.6 TB', media: 'hdd', usage: '' },
  ])
  assert.deepEqual(storageFromLsblk('not json'), [])
})

test('storageFromDf parses mounted devices', () => {
  const text = [
    'Filesystem 1024-blocks Used Available Capacity Mounted on',
    '/dev/disk3s1 488245288 300000000 188245288 62% /',
    'devfs 123 123 0 100% /dev',
  ].join('\n')
  assert.deepEqual(storageFromDf(text), [
    { mount: '/', device: '/dev/disk3s1', model: '', capacity: '466 GB', media: '', usage: '' },
  ])
})

test('detectLocalFacts returns this hostname and safe arrays without throwing', () => {
  const facts = detectLocalFacts()
  assert.equal(facts.hostname, os.hostname())
  assert.equal(typeof facts.os, 'string')
  assert.equal(typeof facts.arch, 'string')
  assert.ok(Array.isArray(facts.addresses))
  assert.ok(Array.isArray(facts.storage))
  for (const row of facts.storage) {
    assert.equal(typeof row.mount, 'string')
    assert.ok(row.mount.length > 0)
  }
})
