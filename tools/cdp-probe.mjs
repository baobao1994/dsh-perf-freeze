#!/usr/bin/env node
/**
 * DSH CDP baseline probe (Node built-ins only; needs global WebSocket, Node >= 22).
 *
 * First start the DSH window you want to measure with a CDP port, e.g.:
 *   "/Applications/DeepSeek Harness.app/Contents/MacOS/DeepSeek Harness" --remote-debugging-port=9222
 *
 * Then:
 *   node tools/cdp-probe.mjs --port 9222 --out docs/baselines/long-session.json
 *
 * The script is read-mostly: it runs GC, samples counters, types and clears a
 * short IME sequence in an EMPTY composer, scrolls around the middle of the
 * transcript, and opens/closes the first workspace context menu a few times.
 * It refuses to touch a non-empty composer. Run it on a cloned session/profile
 * when the user's live input must not change.
 */
import { writeFile, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'

const VERSION = 1
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const round1 = n => Math.round(n * 10) / 10

function parseArgs(argv) {
  const out = { port: 9222, target: null, out: null, mode: 'full', rounds: 5, note: null }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--help' || a === '-h') { console.log(usage()); process.exit(0) }
    if (a === '--port') out.port = Number(argv[++i])
    else if (a === '--target') out.target = argv[++i]
    else if (a === '--out') out.out = argv[++i]
    else if (a === '--mode') out.mode = argv[++i]
    else if (a === '--rounds') out.rounds = Number(argv[++i])
    else if (a === '--note') out.note = argv[++i]
    else throw new Error(`unknown argument: ${a}`)
  }
  if (!Number.isInteger(out.port) || out.port <= 0) throw new Error('--port must be a positive integer')
  if (!['full', 'read'].includes(out.mode)) throw new Error('--mode must be full or read')
  if (!Number.isInteger(out.rounds) || out.rounds < 1) throw new Error('--rounds must be >= 1')
  return out
}

function usage() {
  return [
    'Usage: node tools/cdp-probe.mjs [--port 9222] [--target <title/url substring>] [--out <json>]',
    '                                  [--mode full|read] [--rounds 5] [--note <text>]',
    '',
    '  --mode full   GC/memory + idle + IME input + scroll + workspace context menu (default)',
    '  --mode read   GC/memory + idle only; does not type, scroll, or open menus',
    '',
    'The page must already be a DSH window. Defaults to the first DSH page target on the CDP port.',
  ].join('\n')
}

class CDP {
  static async connect(wsUrl) {
    const cdp = new CDP(wsUrl)
    await new Promise((resolve, reject) => {
      cdp.ws.addEventListener('open', resolve, { once: true })
      cdp.ws.addEventListener('error', reject, { once: true })
    })
    return cdp
  }

  constructor(wsUrl) {
    this.nextId = 1
    this.pending = new Map()
    this.ws = new WebSocket(wsUrl)
    this.ws.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (!message.id) return
      const pending = this.pending.get(message.id)
      if (!pending) return
      this.pending.delete(message.id)
      if (message.error) pending.reject(new Error(`${pending.method}: ${message.error.message ?? JSON.stringify(message.error)}`))
      else pending.resolve(message.result)
    })
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      this.pending.set(id, { resolve, reject, method })
      this.ws.send(JSON.stringify({ id, method, params }))
    })
  }

  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (result.exceptionDetails) {
      const detail = result.exceptionDetails.exception?.description ?? result.exceptionDetails.text
      throw new Error(`evaluate: ${detail ?? 'exception'}`)
    }
    return result.result?.value
  }

  close() { this.ws.close() }
}

async function discoverPage(port, targetNeedle) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
  const pages = list.filter(t => t.type === 'page' && !String(t.url).startsWith('devtools://'))
  const matches = targetNeedle
    ? pages.filter(t => String(t.url).includes(targetNeedle) || String(t.title).includes(targetNeedle))
    : pages.filter(t => String(t.url).startsWith('dsh-app:') || String(t.title).includes('DeepSeek Harness'))
  const pool = matches.length > 0 ? matches : pages
  if (pool.length === 0) throw new Error(`no page target on CDP port ${port}`)
  return pool[0]
}

const STATE_EXPR = `(() => {
  const q = s => document.querySelectorAll(s).length
  const s = document.querySelector('[data-conversation-scroll]')
  const animations = document.getAnimations().map(a => ({
    name: a.animationName || a.transitionProperty || a.constructor?.name || 'unknown',
    playState: a.playState,
  }))
  return {
    href: location.href,
    title: document.title,
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
    sessionId: document.querySelector('[data-conversation-session]')?.getAttribute('data-conversation-session') ?? null,
    nodes: q('*'),
    counts: {
      chatAnchorRows: q('[data-chat-anchor-key]'),
      chatAnchorHidden: q('[data-chat-anchor-key][hidden]'),
      chatNodeKeys: q('[data-chat-node-key]'),
      hidden: q('[hidden]'),
      hiddenUntilFound: q('[hidden="until-found"]'),
      dataSlot: q('[data-slot]'),
      composerInputs: q('[data-composer-input]'),
      menuMaterial: q('[data-menu-material]'),
      menuBacking: q('[data-menu-backing]'),
      images: q('img'),
      canvases: q('canvas'),
    },
    scroller: s ? {
      top: Math.round(s.scrollTop), height: s.clientHeight, scrollHeight: s.scrollHeight,
      max: Math.max(0, s.scrollHeight - s.clientHeight),
    } : null,
    animations: { count: animations.length, items: animations.slice(0, 16) },
    resources: performance.getEntriesByType('resource').length,
  }
})()`

const PERF_KEYS = [
  'Timestamp', 'TaskDuration', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration',
  'LayoutCount', 'RecalcStyleCount', 'JSHeapUsedSize', 'JSHeapTotalSize', 'Nodes', 'Documents',
  'JSEventListeners',
]
function pickPerformance(metrics) {
  const indexed = Object.fromEntries(metrics.map(m => [m.name, m.value]))
  return Object.fromEntries(PERF_KEYS.filter(k => k in indexed).map(k => [k, indexed[k]]))
}
async function performanceMetrics(cdp) {
  return pickPerformance((await cdp.send('Performance.getMetrics')).metrics)
}
function deltaMetrics(a, b) {
  const out = {}
  for (const k of PERF_KEYS) if (typeof a[k] === 'number' && typeof b[k] === 'number') out[k] = b[k] - a[k]
  return out
}

async function installLongTaskObserver(cdp) {
  await cdp.evaluate(`(() => {
    if (!window.__dshCdpProbeLongTasks) {
      window.__dshCdpProbeLongTasks = []
      try {
        new PerformanceObserver(list => {
          for (const entry of list.getEntries()) window.__dshCdpProbeLongTasks.push({ start: entry.startTime, dur: entry.duration, name: entry.name })
        }).observe({ entryTypes: ['longtask'] })
      } catch (error) { window.__dshCdpProbeLongTaskError = String(error) }
    }
    return true
  })()`)
}
async function longTasksSince(cdp, sincePerfNow) {
  await sleep(100)
  return cdp.evaluate(`JSON.stringify((window.__dshCdpProbeLongTasks || []).filter(e => e.start >= ${Number(sincePerfNow)}).map(e => ({ start: e.start, dur: e.dur })))`)
    .catch(() => '[]')
}

async function collectState(cdp) { return cdp.evaluate(STATE_EXPR) }

async function collectGcMemory(cdp) {
  try { await cdp.send('HeapProfiler.enable') } catch {}
  await cdp.send('HeapProfiler.collectGarbage')
  await sleep(250)
  await cdp.send('HeapProfiler.collectGarbage')
  await sleep(250)
  const [counters, perf] = await Promise.all([
    cdp.send('Memory.getDOMCounters'),
    performanceMetrics(cdp),
  ])
  const jsMemory = await cdp.evaluate(`performance.memory ? ({
    usedJSHeapSize: performance.memory.usedJSHeapSize,
    totalJSHeapSize: performance.memory.totalJSHeapSize,
    jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
  }) : null`)
  return { gc: 'HeapProfiler.collectGarbage x2', memory: counters, jsMemory, performance: perf }
}

async function idleWindow(cdp, ms = 3000) {
  const a = await performanceMetrics(cdp)
  await sleep(ms)
  const b = await performanceMetrics(cdp)
  const d = deltaMetrics(a, b)
  return {
    ms,
    taskMs: round1((d.TaskDuration ?? 0) * 1000),
    scriptMs: round1((d.ScriptDuration ?? 0) * 1000),
    layoutMs: round1((d.LayoutDuration ?? 0) * 1000),
    styleMs: round1((d.RecalcStyleDuration ?? 0) * 1000),
    taskPercent: round1(((d.TaskDuration ?? 0) * 1000 / ms) * 100),
    layoutCount: d.LayoutCount ?? 0,
    recalcStyleCount: d.RecalcStyleCount ?? 0,
  }
}

function stats(values) {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  return {
    n: sorted.length,
    min: round1(sorted[0]),
    p50: round1(sorted[Math.floor(sorted.length * 0.5)]),
    p95: round1(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]),
    max: round1(sorted[sorted.length - 1]),
    avg: round1(sorted.reduce((a, b) => a + b, 0) / sorted.length),
  }
}

async function inputProbe(cdp) {
  const before = await cdp.evaluate(`(() => {
    const e = document.querySelector('[data-composer-input]')
    if (!e) return { exists: false }
    const text = (e.innerText || '').replace(/\\u200b/g, '').trim()
    return { exists: true, textLength: text.length, active: document.activeElement === e }
  })()`)
  if (!before.exists) return { skipped: 'no [data-composer-input]' }
  if (before.textLength > 0) return { skipped: 'composer is not empty; left untouched', textLength: before.textLength }

  await cdp.evaluate(`document.querySelector('[data-composer-input]').focus(); true`)
  const p0 = await performanceMetrics(cdp)
  const since = await cdp.evaluate('performance.now()')
  const updates = []
  for (const text of ['n', 'ni', 'nih', 'niha', 'nihao']) {
    const start = await cdp.evaluate('performance.now()')
    await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length })
    const end = await cdp.evaluate('new Promise(resolve => requestAnimationFrame(t => resolve(t)))')
    updates.push({ text, toNextFrameMs: round1(end - start) })
  }
  const commitStart = await cdp.evaluate('performance.now()')
  await cdp.send('Input.insertText', { text: '你好' })
  const commitEnd = await cdp.evaluate('new Promise(resolve => requestAnimationFrame(t => resolve(t)))')
  const p1 = await performanceMetrics(cdp)
  const textAfterCommit = await cdp.evaluate(`(document.querySelector('[data-composer-input]').innerText || '').replace(/\\u200b/g, '').trim()`)
  const d = deltaMetrics(p0, p1)

  // Select all and Backspace. The macOS Meta modifier is 4 in CDP Input.dispatchKeyEvent.
  const modifier = process.platform === 'darwin' ? 4 : 2
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 0, modifiers: modifier })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 0, modifiers: modifier })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 })
  await sleep(300)
  const textAfterClear = await cdp.evaluate(`(document.querySelector('[data-composer-input]').innerText || '').replace(/\\u200b/g, '').trim()`)
  return {
    status: 'ok',
    updates,
    updateLatency: stats(updates.map(u => u.toNextFrameMs)),
    commitToNextFrameMs: round1(commitEnd - commitStart),
    textAfterCommit,
    textAfterClear: textAfterClear.length === 0 ? '' : textAfterClear.slice(0, 80),
    cleared: textAfterClear.length === 0,
    compositionCount: updates.length,
    deltas: {
      taskMs: round1((d.TaskDuration ?? 0) * 1000),
      scriptMs: round1((d.ScriptDuration ?? 0) * 1000),
      layoutMs: round1((d.LayoutDuration ?? 0) * 1000),
      styleMs: round1((d.RecalcStyleDuration ?? 0) * 1000),
      layoutCount: d.LayoutCount ?? 0,
      recalcStyleCount: d.RecalcStyleCount ?? 0,
      updates: updates.length + 1,
    },
    longTasks: JSON.parse(await longTasksSince(cdp, since)),
  }
}

async function scrollProbe(cdp) {
  const p0 = await performanceMetrics(cdp)
  const since = await cdp.evaluate('performance.now()')
  const result = await cdp.evaluate(`(async () => {
    const s = document.querySelector('[data-conversation-scroll]')
    if (!s) return null
    const scrollHeightBefore = s.scrollHeight
    const anchorsBefore = document.querySelectorAll('[data-chat-anchor-key]').length
    const nodesBefore = document.querySelectorAll('*').length
    // Set the middle without waiting: the ChatReading layer restores its own
    // anchor within ~100 ms of a bare programmatic scroll. Moving on every
    // animation frame is the viewport's genuine scroll path (scroll events).
    const center = Math.round((s.scrollHeight - s.clientHeight) * 0.5)
    s.scrollTop = center
    const max = s.scrollHeight - s.clientHeight
    const N = 90
    const gaps = []
    let last = performance.now()
    let i = 0
    await new Promise(resolve => {
      const step = t => {
        gaps.push(t - last); last = t
        const pos = Math.max(0, Math.min(max, Math.round(center + Math.sin(i * Math.PI / 30) * 1200)))
        s.scrollTop = pos
        i++
        if (i < N) requestAnimationFrame(step)
        else resolve()
      }
      requestAnimationFrame(step)
    })
    await new Promise(resolve => setTimeout(resolve, 800))
    const sorted = [...gaps].sort((a, b) => a - b)
    const sum = gaps.reduce((a, b) => a + b, 0)
    return {
      frames: gaps.length,
      avgGapMs: sum / gaps.length,
      p50GapMs: sorted[Math.floor(sorted.length * 0.5)],
      p95GapMs: sorted[Math.floor(sorted.length * 0.95)],
      maxGapMs: Math.max(...gaps),
      over20: gaps.filter(g => g > 20).length,
      over33: gaps.filter(g => g > 33).length,
      spikes: gaps.map((g, idx) => g > 20 ? [idx, Math.round(g)] : null).filter(Boolean),
      scrollTopSet: center,
      scrollTopAfter: s.scrollTop,
      scrollHeightBefore,
      scrollHeightAfter: s.scrollHeight,
      anchorsBefore,
      anchorsAfter: document.querySelectorAll('[data-chat-anchor-key]').length,
      nodesBefore,
      nodesAfter: document.querySelectorAll('*').length,
    }
  })()`)
  if (!result) return { skipped: 'no [data-conversation-scroll]' }
  const p1 = await performanceMetrics(cdp)
  const d = deltaMetrics(p0, p1)
  return {
    status: 'ok',
    result,
    taskMs: round1((d.TaskDuration ?? 0) * 1000),
    scriptMs: round1((d.ScriptDuration ?? 0) * 1000),
    layoutMs: round1((d.LayoutDuration ?? 0) * 1000),
    styleMs: round1((d.RecalcStyleDuration ?? 0) * 1000),
    layoutCount: d.LayoutCount ?? 0,
    recalcStyleCount: d.RecalcStyleCount ?? 0,
    longTasks: JSON.parse(await longTasksSince(cdp, since)),
  }
}

async function contextMenuProbe(cdp, rounds) {
  const roundResults = []
  for (let i = 0; i < rounds; i++) {
    const r = await cdp.evaluate(`(async () => {
      const row = [...document.querySelectorAll('[data-row-key^="workspace:"]')].find(e => e.getBoundingClientRect().width > 0)
        ?? document.querySelector('[data-row-key^="workspace:"]')
      if (!row) return { error: 'no workspace row' }
      if (document.querySelector('[data-menu-material]')) return { error: 'menu already open' }
      const before = document.querySelectorAll('*').length
      const rect = row.getBoundingClientRect()
      const t0 = performance.now()
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.x + 30, clientY: rect.y + 10, button: 2, view: window }))
      const found = await new Promise(resolve => {
        if (document.querySelector('[data-menu-material]')) return resolve(true)
        const observer = new MutationObserver(() => {
          if (document.querySelector('[data-menu-material]')) { observer.disconnect(); resolve(true) }
        })
        observer.observe(document.body, { childList: true, subtree: true })
        setTimeout(() => { observer.disconnect(); resolve(false) }, 1500)
      })
      const tMount = performance.now()
      if (found) await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      const tPaint = performance.now()
      const menu = document.querySelector('[data-menu-material]')
      const material = menu ? [...menu.children].find(e => { const f = getComputedStyle(e).backdropFilter; return f && f !== 'none' }) : null
      const info = {
        found,
        toMenuDomMs: Math.round((tMount - t0) * 10) / 10,
        toPaintedMs: Math.round((tPaint - t0) * 10) / 10,
        itemCount: document.querySelectorAll('[role="menuitem"]').length,
        backdropFilter: material ? getComputedStyle(material).backdropFilter : null,
        backingCount: document.querySelectorAll('[data-menu-backing]').length,
        menuMaterialCount: document.querySelectorAll('[data-menu-material]').length,
        beforeNodes: before,
        duringNodes: document.querySelectorAll('*').length,
        rowText: (row.innerText || '').trim().slice(0, 60),
      }
      if (found) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
        await new Promise(resolve => {
          const started = performance.now()
          const observer = new MutationObserver(() => {
            if (!document.querySelector('[data-menu-material]')) { observer.disconnect(); resolve(true) }
          })
          observer.observe(document.body, { childList: true, subtree: true })
          setTimeout(() => { observer.disconnect(); resolve(false) }, 1200)
        })
      }
      await new Promise(resolve => setTimeout(resolve, 150))
      info.closed = !document.querySelector('[data-menu-material]')
      info.afterNodes = document.querySelectorAll('*').length
      info.backingAfter = document.querySelectorAll('[data-menu-backing]').length
      return info
    })()`)
    roundResults.push(r)
    await sleep(150)
  }
  const good = roundResults.filter(r => r && !r.error && r.found)
  return {
    rounds: roundResults,
    okRounds: good.length,
    toPaintedMs: stats(good.map(r => r.toPaintedMs)),
    toMenuDomMs: stats(good.map(r => r.toMenuDomMs)),
    backdropFilter: good[0]?.backdropFilter ?? null,
    backingCount: good[0]?.backingCount ?? null,
    itemCount: good[0]?.itemCount ?? null,
    nodeDelta: good.length ? good[good.length - 1].afterNodes - good[good.length - 1].beforeNodes : null,
  }
}

function roundNumbersDeep(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? Math.round(value * 1000) / 1000 : value
  if (Array.isArray(value)) return value.map(roundNumbersDeep)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, roundNumbersDeep(v)]))
  return value
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const page = await discoverPage(args.port, args.target)
  const cdp = await CDP.connect(page.webSocketDebuggerUrl)
  await cdp.send('Runtime.enable')
  await cdp.send('Page.enable')
  await cdp.send('Performance.enable')
  await installLongTaskObserver(cdp).catch(() => {})
  for (let i = 0; i < 50; i++) {
    if (await cdp.evaluate(`!!document.querySelector('[data-conversation-scroll], [data-conversation-content]')`)) break
    await sleep(200)
  }
  await sleep(1200)

  const initialState = await collectState(cdp)
  const gc = await collectGcMemory(cdp)
  const idle = await idleWindow(cdp, 3000)
  let input = null
  let scroll = null
  let menu = null
  if (args.mode === 'full') {
    input = await inputProbe(cdp)
    await sleep(200)
    scroll = await scrollProbe(cdp)
    await sleep(200)
    menu = await contextMenuProbe(cdp, args.rounds)
    await sleep(200)
  }
  const finalState = await collectState(cdp)
  const out = {
    probe: 'dsh-cdp-probe',
    version: VERSION,
    capturedAt: new Date().toISOString(),
    note: args.note,
    cdp: { port: args.port, targetId: page.id, url: page.url, title: page.title, pageHref: initialState?.href },
    initialState,
    memoryAfterGC: gc,
    idle,
    input,
    scroll,
    contextMenu: menu,
    finalState,
  }
  const clean = roundNumbersDeep(out)
  const text = JSON.stringify(clean, null, 2)
  if (args.out) {
    await mkdir(dirname(args.out), { recursive: true })
    await writeFile(args.out, `${text}\n`)
  }
  console.log(text)
  cdp.close()
}

main().catch(error => { console.error(error.stack || String(error)); process.exit(1) })
