import assert from 'node:assert/strict'
import test from 'node:test'
import { createUpdater, currentVersion, readChangelog } from '../update.js'

/** 一个最小的宿主上下文：只要 `get('pluginManager')`。 */
function contextWith(manager) {
  return { get: (name) => (name === 'pluginManager' ? manager : undefined) }
}

/** 本包的 bundle 记录，默认本地 link 安装。 */
function bundle(overrides = {}) {
  return {
    name: 'dsh-perf-freeze',
    version: '0.2.0',
    installed: true,
    enabled: true,
    availability: 'profile',
    source: 'link:/tmp/dsh-perf-freeze',
    ...overrides,
  }
}

test('reads the packaged changelog', () => {
  const sections = readChangelog()
  assert.ok(sections.size >= 3, `expected at least 3 versions, got ${String(sections.size)}`)
  const latest = sections.get('0.3.1')
  assert.ok(latest, 'missing 0.3.1')
  assert.equal(latest.date, '2026-12-28')
  assert.ok(latest.notes.length > 0, '0.3.1 should list changes')
  assert.ok(sections.get('0.3.0'), 'missing 0.3.0')
  assert.ok(sections.get('0.2.0'), 'missing 0.2.0')
  assert.ok(sections.get('0.1.0'), 'missing 0.1.0')
})

test('reports the version this checkout carries', () => {
  assert.equal(currentVersion(), '0.3.1')
})

test('falls back to the changelog when no plugin manager is available', async () => {
  const updater = createUpdater({ ctx: contextWith(undefined) })
  const view = await updater.check()
  assert.equal(view.ok, true)
  assert.equal(view.problem.code, 'no-manager')
  assert.equal(view.available, false)
  assert.ok(view.versions.length >= 3, 'changelog history still lists versions')
  assert.ok(view.versions.some((entry) => entry.version === '0.3.1' && entry.state === 'current'))
  assert.ok(view.versions.some((entry) => entry.version === '0.3.0' && entry.state === 'packaged'))
})

test('a linked checkout is not offered an update', async () => {
  const updater = createUpdater({
    ctx: contextWith({ listBundles: async () => [bundle()] }),
  })
  const view = await updater.check()
  assert.equal(view.mode, 'local')
  assert.equal(view.available, false)
  assert.equal(view.source, 'link:/tmp/dsh-perf-freeze')
  await assert.rejects(() => updater.start(), /local directory/)
})

test('a registry bundle resolves its newest usable version', async () => {
  const listed = {
    status: 'listed',
    installed: '0.2.0',
    registry: 'https://registry.npmjs.org/',
    attempts: [],
    omitted: 0,
    versions: [
      { version: '0.4.0', publishedAt: '2026-12-12T00:00:00.000Z', tags: ['latest'], prerelease: false, bundle: true },
      { version: '0.3.0', publishedAt: '2026-12-10T00:00:00.000Z', tags: [], prerelease: false, bundle: true, incompatible: { code: 'incompatible-version' } },
      { version: '0.2.9-rc.1', publishedAt: '2026-12-09T00:00:00.000Z', tags: [], prerelease: true, bundle: true },
      { version: '0.2.8', publishedAt: '2026-12-08T00:00:00.000Z', tags: [], prerelease: false, bundle: false },
    ],
  }
  const updater = createUpdater({
    ctx: contextWith({
      listBundles: async () => [bundle({ update: 'registry', source: 'dsh-perf-freeze@^0.2.0' })],
      listVersions: async () => listed,
    }),
  })
  const view = await updater.check()
  assert.equal(view.mode, 'registry')
  assert.equal(view.available, true)
  assert.equal(view.latest, '0.4.0')
  assert.equal(view.registry, 'https://registry.npmjs.org/')
  // 被排除的版本要带上原因，页面才能解释「为什么有新版却不动」。
  const reasons = Object.fromEntries(view.skipped.map((item) => [item.version, item.reason]))
  assert.equal(reasons['0.3.0'], 'incompatible')
  assert.equal(reasons['0.2.9-rc.1'], 'prerelease')
  assert.equal(reasons['0.2.8'], 'not-a-bundle')
  const history = Object.fromEntries(view.versions.map((entry) => [entry.version, entry]))
  assert.equal(history['0.4.0'].date, '2026-12-12')
  assert.equal(history['0.2.0'].state, 'current', 'packaged versions fill the tail of the list')
  assert.equal(history['0.2.0'].notes.length > 0, true, 'packaged notes are attached')
})

test('an update runs through the plugin manager and reports its outcome', async () => {
  const calls = []
  const manager = {
    listBundles: async () => [bundle({ update: 'registry', source: 'dsh-perf-freeze@^0.2.0' })],
    listVersions: async () => ({
      status: 'listed',
      installed: '0.2.0',
      registry: 'https://registry.npmjs.org/',
      attempts: [],
      omitted: 0,
      versions: [{ version: '0.3.0', publishedAt: '2026-12-12T00:00:00.000Z', tags: ['latest'], prerelease: false, bundle: true }],
    }),
    updateBundle: async (name, version, options) => {
      calls.push({ name, version, options })
      return { from: '0.2.0', to: version, step: 'install', result: { changed: true, application: 'restart-required', stage: 'install', target: name, version } }
    },
  }
  const updater = createUpdater({ ctx: contextWith(manager) })
  const started = await updater.start()
  assert.equal(started.phase, 'installing')
  // 后台 promise 结算后再读一次。
  await new Promise((resolve) => setTimeout(resolve, 10))
  const settled = await updater.check({ fresh: true })
  assert.equal(settled.phase, 'installed')
  assert.equal(settled.version, '0.3.0')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'dsh-perf-freeze')
  assert.equal(calls[0].version, '0.3.0')
  assert.equal(calls[0].options.registry, 'https://registry.npmjs.org/')
  assert.match(calls[0].options.requestId, /^perf-freeze-/)
})

test('a refused version listing is reported instead of thrown', async () => {
  const updater = createUpdater({
    ctx: contextWith({
      listBundles: async () => [bundle({ update: 'registry', source: 'dsh-perf-freeze@^0.2.0' })],
      listVersions: async () => ({ status: 'refused', problem: 'network', reason: 'registry unreachable', attempts: [] }),
    }),
  })
  const view = await updater.check()
  assert.equal(view.available, false)
  assert.equal(view.problem.code, 'network')
  assert.equal(view.problem.reason, 'registry unreachable')
  assert.ok(view.versions.length >= 3, 'packaged history still shown')
})

test('a bundle this profile does not have is reported', async () => {
  const updater = createUpdater({ ctx: contextWith({ listBundles: async () => [] }) })
  const view = await updater.check()
  assert.equal(view.problem.code, 'not-installed')
  assert.equal(view.installed, false)
})
