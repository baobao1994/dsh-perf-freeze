/**
 * dsh-perf-freeze — versions and updates.
 *
 * DSH 0.3.0 自带版本与更新能力，这里不重复实现 registry 协议：
 *
 *   pluginManager.listBundles()  → 这个包怎么装的（`source`）、能不能更新（`update`）
 *   pluginManager.listVersions() → 比当前新的版本，逐版带 deprecated / bundle /
 *                                  incompatible（engines.dsh 是否拒绝运行中的 DSH）
 *   pluginManager.updateBundle() → 真正执行替换，返回 `result.application`
 *
 * 本文件只把它们拼成页面要的一个视图，再把 registry 不提供的更新说明从包内
 * CHANGELOG.md 补上：离线、未发布、本地 link 安装时，版本历史仍然读得到。
 *
 * 不直接访问 registry，不自己算"哪个版本更新"——新版列表已经是"比当前新"且
 * 由新到旧排好；本地只负责筛选（预发布 / 已弃用 / 不兼容 / 不是 bundle）。
 */
import { readFileSync } from 'node:fs'

/** 包清单与包内更新记录：都从本模块所在目录读，不依赖进程 cwd。 */
const PACKAGE_URL = new URL('./package.json', import.meta.url)
const CHANGELOG_URL = new URL('./CHANGELOG.md', import.meta.url)

/** 一次检查的结果放多久；页面「检查更新」会带 fresh=1 跳过它。 */
const CHECK_TTL_MS = 10 * 60_000

/** 版本历史最多列这么多条。 */
const HISTORY_LIMIT = 16

/** 一次更新结束后，phase 保留多久再回到 idle。 */
const SETTLE_TTL_MS = 30 * 60_000

/** 读 JSON；文件缺失或损坏时退回空对象，不让版本页整个挂掉。 */
function readJson(url) {
  try {
    const value = JSON.parse(readFileSync(url, 'utf8'))
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}
  } catch {
    return {}
  }
}

/** 当前 checkout 的包名（link 安装时就是目录里的那份 package.json）。 */
export function packageName() {
  const name = readJson(PACKAGE_URL).name
  return typeof name === 'string' && name !== '' ? name : 'dsh-perf-freeze'
}

/** 当前 checkout 的版本；每次调用都重读，改完目录里的 package.json 立刻可见。 */
export function currentVersion() {
  const version = readJson(PACKAGE_URL).version
  return typeof version === 'string' && version !== '' ? version : '0.0.0'
}

/**
 * 解析 `## [1.2.3] - 2026-12-13` 小节与其中的 `- 条目`。
 * @returns {Map<string, { version: string, date: string, notes: string[] }>} 按文件顺序（新→旧）
 */
export function readChangelog() {
  const sections = new Map()
  let text
  try {
    text = readFileSync(CHANGELOG_URL, 'utf8')
  } catch {
    return sections
  }
  let current = null
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    const head = /^##\s+\[?v?([0-9][\w.\-+]*)\]?\s*(?:[-–—]\s*(\d{4}-\d{2}-\d{2}))?\s*$/.exec(line)
    if (head !== null) {
      current = { version: head[1], date: head[2] ?? '', notes: [] }
      sections.set(current.version, current)
      continue
    }
    if (current === null) continue
    if (/^##\s/.test(line)) {
      current = null
      continue
    }
    const item = /^[-*]\s+(.+)$/.exec(line)
    if (item !== null) current.notes.push(item[1])
  }
  return sections
}

/** ISO 时间 → `YYYY-MM-DD`；无法解析时原样返回空串。 */
function dateOf(value) {
  if (typeof value !== 'string' || value === '') return ''
  const at = new Date(value)
  return Number.isNaN(at.getTime()) ? '' : at.toISOString().slice(0, 10)
}

/** 一条错误的可读文本，截断到页面放得下的长度。 */
function messageOf(error) {
  const text = error instanceof Error ? error.message : String(error ?? '')
  return text.trim().slice(0, 400)
}

/**
 * 一个版本能不能作为更新目标：必须是 bundle、未弃用、非预发布，且 engines.dsh
 * 不拒绝运行中的版本。被排除的项会带回原因，页面据此解释「为什么有新版却不动」。
 */
function candidateOf(version) {
  if (version.bundle !== true) return 'not-a-bundle'
  if (typeof version.deprecated === 'string') return 'deprecated'
  if (version.prerelease === true) return 'prerelease'
  if (version.incompatible !== undefined) return 'incompatible'
  return null
}

/** 按「registry 新版在前 → 包内更新记录补后排重」的规则合成版本历史。 */
function historyOf(changelog, listed, current) {
  const entries = []
  const seen = new Set()
  for (const version of listed) {
    seen.add(version.version)
    entries.push({
      version: version.version,
      date: dateOf(version.publishedAt),
      notes: changelog.get(version.version)?.notes ?? [],
      tags: Array.isArray(version.tags) ? version.tags : [],
      state: version.version === current ? 'current' : 'published',
    })
  }
  for (const entry of changelog.values()) {
    if (seen.has(entry.version)) continue
    entries.push({
      version: entry.version,
      date: entry.date,
      notes: entry.notes,
      tags: [],
      state: entry.version === current ? 'current' : 'packaged',
    })
  }
  return entries.slice(0, HISTORY_LIMIT)
}

/**
 * Build the version/update view for one host plugin context.
 * @param {object} options
 * @param {object} options.ctx - host plugin context (for `pluginManager`).
 * @param {(message: string) => void} [options.warn] - diagnostics sink.
 */
export function createUpdater({ ctx, warn } = {}) {
  let cache = { at: 0, value: null }
  let running = false
  let settled = { phase: 'idle', version: null, application: null, error: null, at: 0 }

  const manager = () => {
    try {
      return typeof ctx?.get === 'function' ? ctx.get('pluginManager') : undefined
    } catch {
      return undefined
    }
  }
  const note = (message, error) => {
    try {
      warn?.(`${message}: ${messageOf(error)}`)
    } catch {
      // 日志坏掉不能连带弄坏一次检查。
    }
  }

  /** 一次更新结束后保留一会儿结果，过期后回到 idle。 */
  function phaseNow() {
    if (running) return { phase: 'installing', version: settled.version, application: null, error: null }
    if (settled.phase !== 'idle' && Date.now() - settled.at > SETTLE_TTL_MS) {
      settled = { phase: 'idle', version: null, application: null, error: null, at: 0 }
    }
    return settled
  }

  /** 组装当前视图：安装方式、版本列表、可更新目标、版本历史。 */
  async function compose() {
    const name = packageName()
    const current = currentVersion()
    const changelog = readChangelog()
    const base = {
      ok: true,
      name,
      current,
      mode: 'unknown',
      source: null,
      installed: false,
      available: false,
      latest: null,
      registry: null,
      versions: [],
      skipped: [],
      problem: null,
      checkedAt: Date.now(),
      ...phaseNow(),
    }

    const service = manager()
    if (service === undefined || typeof service.listBundles !== 'function') {
      return { ...base, problem: { code: 'no-manager', reason: 'this profile has no plugin manager' }, versions: historyOf(changelog, [], current) }
    }

    let bundles
    try {
      bundles = await service.listBundles()
    } catch (error) {
      note('listing bundles failed', error)
      return { ...base, problem: { code: 'list-failed', reason: messageOf(error) }, versions: historyOf(changelog, [], current) }
    }
    const own = Array.isArray(bundles) ? bundles.find((bundle) => bundle?.name === name) : undefined
    if (own === undefined) {
      return { ...base, problem: { code: 'not-installed', reason: `${name} is not a bundle of this profile` }, versions: historyOf(changelog, [], current) }
    }

    const source = typeof own.source === 'string' ? own.source : null
    const installedVersion = typeof own.version === 'string' && own.version !== '' ? own.version : current
    const mode = own.update === 'registry'
      ? 'registry'
      : own.update === 'git'
        ? 'git'
        : /^(link|file):/i.test(source ?? '') || /^([a-z]:[\\/]|[\\/]|~|\.)/.test(source ?? '')
          ? 'local'
          : 'unknown'

    const view = { ...base, current: installedVersion, source, installed: own.installed === true, mode }
    if (mode !== 'registry' || typeof service.listVersions !== 'function') {
      // 本地 link / Git 安装没有 registry 版本可比对：版本历史仍来自包内更新记录。
      return { ...view, versions: historyOf(changelog, [], installedVersion) }
    }

    let listing
    try {
      listing = await service.listVersions(name, {})
    } catch (error) {
      note('listing versions failed', error)
      return { ...view, problem: { code: 'list-failed', reason: messageOf(error) }, versions: historyOf(changelog, [], installedVersion) }
    }
    if (listing === null || typeof listing !== 'object' || listing.status !== 'listed') {
      const reason = typeof listing?.reason === 'string' ? listing.reason : 'the registry did not answer'
      return {
        ...view,
        problem: { code: typeof listing?.problem === 'string' ? listing.problem : 'refused', reason },
        versions: historyOf(changelog, [], installedVersion),
      }
    }

    const newer = Array.isArray(listing.versions) ? listing.versions : []
    const skipped = []
    let target = null
    for (const version of newer) {
      const refusal = candidateOf(version)
      if (refusal !== null) {
        // 仍然逐个评估：页面要能解释「比它更新的版本为什么没用」。
        skipped.push({ version: version.version, reason: refusal })
        continue
      }
      if (target === null) target = version.version
    }
    const registry = typeof listing.registry === 'string' ? listing.registry : null
    return {
      ...view,
      mode: 'registry',
      available: target !== null,
      latest: target,
      registry,
      skipped: skipped.slice(0, 8),
      versions: historyOf(changelog, newer, installedVersion),
    }
  }

  /** 当前视图；`fresh` 跳过缓存。 */
  async function check({ fresh = false } = {}) {
    if (!fresh && cache.value !== null && Date.now() - cache.at < CHECK_TTL_MS) return cache.value
    const value = await compose()
    cache = { at: Date.now(), value }
    return value
  }

  /**
   * 开始更新到最新可用的 registry 版本；结果通过 `check()` 的 phase 读回。
   * 本地 link / Git 安装没有目标，会直接拒绝而不是假装在装。
   */
  async function start() {
    const view = await check({ fresh: true })
    if (view.available !== true || typeof view.latest !== 'string') {
      throw new Error(view.mode === 'local'
        ? 'this bundle is installed from a local directory; reload the plugin instead'
        : 'no update is available')
    }
    if (running) return view

    const service = manager()
    if (service === undefined || typeof service.updateBundle !== 'function') {
      throw new Error('this profile has no plugin manager')
    }

    const target = view.latest
    const registry = typeof view.registry === 'string' ? view.registry : undefined
    running = true
    settled = { phase: 'installing', version: target, application: null, error: null, at: Date.now() }
    cache = { at: 0, value: null }

    void Promise.resolve()
      .then(() => service.updateBundle(view.name, target, {
        requestId: `perf-freeze-${String(Date.now())}`,
        ...(registry === undefined ? {} : { registry }),
      }))
      .then((answer) => {
        const result = answer?.result ?? {}
        const application = typeof result.application === 'string' ? result.application : 'failed'
        if (application === 'applied' || application === 'restart-required') {
          settled = {
            phase: 'installed',
            version: typeof result.version === 'string' && result.version !== '' ? result.version : target,
            application,
            error: null,
            at: Date.now(),
          }
          cache = { at: 0, value: null }
          return
        }
        const error = result.error ?? {}
        settled = {
          phase: 'failed',
          version: target,
          application,
          error: String(error.diagnostic ?? error.code ?? `update ${application}`).slice(0, 400),
          at: Date.now(),
        }
      })
      .catch((error) => {
        note('update failed', error)
        settled = { phase: 'failed', version: target, application: null, error: messageOf(error), at: Date.now() }
      })
      .finally(() => {
        running = false
        cache = { at: 0, value: null }
      })

    return { ...view, ...phaseNow() }
  }

  return { check, start }
}
