import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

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

/**
 * 收集插件注册的路由与 effect，并提供一个假的 PluginManager。
 * @param {object} manager - 假的 pluginManager 服务
 */
function harness(manager) {
  const routes = []
  const disposers = []
  const ctx = {
    get: (name) => (name === 'pluginManager' ? manager : undefined),
    inject: (deps, callback) => {
      assert.deepEqual(deps, ['webServer'])
      callback({
        effect: (fn) => {
          const dispose = fn()
          if (typeof dispose === 'function') disposers.push(dispose)
        },
        webServer: {
          register: (route) => {
            routes.push(route)
            return () => {}
          },
        },
      })
    },
    logger: { warn: () => {} },
  }
  apply(ctx)
  assert.equal(routes.length, 1, 'one route is registered')
  return { route: routes[0], disposers }
}

/** 调一次路由，拿到状态码与解析后的 JSON。 */
async function call(route, { method = 'GET', url = '/perf-freeze/update', headers = {} } = {}) {
  const response = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    end(body) {
      this.body = typeof body === 'string' ? body : ''
    },
  }
  await route.handler({ method, url, headers }, response)
  return { status: response.statusCode, body: response.body === '' ? null : JSON.parse(response.body) }
}

test('GET answers with the version view', async () => {
  const { route } = harness({ listBundles: async () => [bundle()] })
  const answer = await call(route)
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, '/perf-freeze/update')
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, true)
  assert.equal(answer.body.current, '0.2.0')
  assert.equal(answer.body.mode, 'local')
  assert.ok(answer.body.versions.length >= 3, 'packaged history is included')
})

test('POST without the custom header is refused', async () => {
  const { route } = harness({ listBundles: async () => [bundle()] })
  const answer = await call(route, { method: 'POST' })
  assert.equal(answer.status, 403)
  assert.equal(answer.body.ok, false)
})

test('a local install refuses to update through the registry', async () => {
  const { route } = harness({ listBundles: async () => [bundle()] })
  const answer = await call(route, { method: 'POST', headers: { 'x-perf-freeze': '1' } })
  assert.equal(answer.status, 200)
  assert.equal(answer.body.ok, false)
  assert.match(String(answer.body.error), /local directory/)
})

test('POST starts a registry update and reports it', async () => {
  const calls = []
  const { route } = harness({
    listBundles: async () => [bundle({ update: 'registry', source: 'dsh-perf-freeze@^0.2.0' })],
    listVersions: async () => ({
      status: 'listed',
      installed: '0.2.0',
      registry: 'https://registry.npmjs.org/',
      attempts: [],
      omitted: 0,
      versions: [{ version: '0.3.0', publishedAt: '2026-12-12T00:00:00.000Z', tags: ['latest'], prerelease: false, bundle: true }],
    }),
    updateBundle: async (name, version) => {
      calls.push({ name, version })
      return { from: '0.2.0', to: version, step: 'install', result: { changed: true, application: 'restart-required', stage: 'install', target: name, version } }
    },
  })
  const answer = await call(route, { method: 'POST', headers: { 'x-perf-freeze': '1' } })
  assert.equal(answer.status, 200)
  assert.equal(answer.body.phase, 'installing')
  assert.equal(answer.body.latest, '0.3.0')
  await new Promise((resolve) => setTimeout(resolve, 10))
  const after = await call(route, { url: '/perf-freeze/update?fresh=1' })
  assert.equal(after.body.phase, 'installed')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].version, '0.3.0')
})

test('other methods are refused with an Allow header', async () => {
  const { route } = harness({ listBundles: async () => [bundle()] })
  const response = {
    statusCode: 0,
    headers: {},
    setHeader(name, value) {
      this.headers[name] = value
    },
    end() {},
  }
  await route.handler({ method: 'DELETE', url: '/perf-freeze/update', headers: {} }, response)
  assert.equal(response.statusCode, 405)
  assert.equal(response.headers.allow, 'GET, POST')
})
