/**
 * dsh-perf-freeze — browser half.
 *
 * ## 两个能力
 *
 * 1. **停掉最贵的无限循环动画**（主功能，零依赖，只注入一条样式）；
 * 2. **版本更新页**：在「设置 → 插件 → 本插件详情页」里多一节，显示当前版本、
 *    安装来源、可更新目标与版本历史，并可以直接更新。数据来自宿主半边的
 *    `/perf-freeze/update`（内部走 DSH 自己的 PluginManager）。
 *
 * ## 为什么需要停动画
 *
 * DSH 在「有任务在跑」时会给每个进行中的行挂上两个无限循环动画：
 *
 *   1. 14×14 的转圈点 —— `StateDot` 的 `ongoing` 态；
 *   2. 每行的扫光 —— `TextShimmer` 的 decoration 层（内含 sweep 与 highlight）。
 *
 * 两类都只占不到 1% 的面积，但实测（React 主线程 TaskDuration，2026-12-04，
 * DSH 0.2.2-rc.5）：
 *
 *   有动画   34.8%   ← 屏幕上只有 2 个转圈点 + 4 个扫光 span
 *   无动画    2.3%
 *
 * 原因是 `mask-image` 让该图层每帧重新栅格化，而 DSH 桌面窗口是透明 + 系统
 * vibrancy，每帧还要与桌面重新合成 —— 两个系数叠加，小元素也能吃掉三分之一核。
 *
 * ## DSH 0.3.0 把转圈点重写了（v0.2.0 的兼容点）
 *
 * 0.2.x 的转圈点是一个 SVG：`<svg data-state="ongoing">` 里面挂
 * `_dsh-state-dot-spin`（在 `<g>` 上）和 `_dsh-state-dot-dash`（在 `<circle>` 上）。
 *
 * 0.3.0 起换成纯 HTML/CSS：根节点变成
 * `<span data-state="ongoing" aria-hidden="true">`，下面三层子元素（track / rotor /
 * arc）只动 `transform`，由合成器推进，不再逐帧重绘。DOM 换了，只认 `svg` 的旧选择器
 * 就匹配不到任何元素 —— **不报错，静默失效**，动画全部回来。所以本版补了一条规则。
 *
 * 注意 `data-state="ongoing"` 这个值不是转圈点专用的：tool / command 行的根节点也写
 * `data-state={state}`。新规则因此额外要求同一元素带 `aria-hidden="true"` 收窄作用域，
 * 免得把整行（含终端光标、进度条）的动画一起压掉。
 *
 * ## 做了什么
 *
 *   svg[data-state="ongoing"] *                      0.2.x 的转圈点
 *   [data-state="ongoing"][aria-hidden="true"] *     0.3.0+ 的转圈点
 *   [data-shimmer] > [aria-hidden][inert]            行扫光（display: none）
 *
 * 锚点全用上游写死在 DOM 上的属性，而不是 CSS Modules 的哈希类名。一次性入场/退场
 * 动画（toast、弹窗、菜单、tooltip）和 transition 全部不动。
 *
 * ## 版本页落在哪个插槽
 *
 * DSH 0.3.0 移除了 `settings.plugins.tab`，插件自己的页面改由 `plugins.detail.section`
 * 承载（bundle 详情页正文之下的一节）。这一节只认 `subject.kind === 'bundle'` 且
 * 包名匹配的页面，其它 subject 一律返回 null。
 *
 * ## 想关掉
 *
 * 在「插件」里禁用 dsh-perf-freeze，或从 profile 的 `dsh.profile.bundles` 里移除，
 * 重启即可。样式元素与插槽条目都随 effect 的清理函数一起消失。
 */
window.__ModuleLoader__.load({
  id: 'dsh-perf-freeze',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement

    /** 样式元素 id，方便定位 / 排查 / 手动移除。 */
    const STYLE_ID = 'dsh-perf-freeze'
    /** 版本页在 bundle 详情页里的这一节。 */
    const SECTION_ID = 'perf-freeze-versions'
    /** 本包名：既是模块 id，也是宿主路由与版本查询用的名字。 */
    const PACKAGE_NAME = 'dsh-perf-freeze'
    /** 宿主半边注册的版本接口：GET 读状态，POST 开始更新。 */
    const UPDATE_API = '/perf-freeze/update'

    /**
     * 只停这两类无限循环动画，一次性入场/退场动画全部保持原样。
     *
     * 锚点用上游写死在 DOM 上的属性，不用 CSS Modules 哈希类名，DSH 升级后仍有效。
     */
    const FREEZE_CSS = [
      // 0.2.x：spin 挂在 <g> 上、dash 挂在 <circle> 上，所以用后代通配 `*`，
      // 只写 circle 会漏掉 spin。
      'svg[data-state="ongoing"] *{animation:none !important;will-change:auto !important}',

      // 0.3.0+：根节点是 <span data-state="ongoing" aria-hidden="true">，三层子元素
      // 只做 transform。加 aria-hidden 收窄作用域 —— 行根节点同样带 data-state="ongoing"。
      // 动画停掉后 will-change:transform 只是白占合成层，一并收回。
      '[data-state="ongoing"][aria-hidden="true"] *{animation:none !important;will-change:auto !important}',

      // 行扫光：decoration 层是 [data-shimmer] 的直接子元素，固定带 aria-hidden + inert。
      // 用 display:none 而非 animation:none —— mask 图层直接不进合成树，比停动画更省，
      // 与上游 prefers-reduced-motion 的处理一致。
      '[data-shimmer]>[aria-hidden][inert]{display:none !important}',
    ].join('')

    /**
     * 版本页样式。每条规则都挂在 `[data-pf-section]` 下，类名带 `pf-` 前缀：
     * 这是全局样式表，作用域只能靠选择器收窄，不能靠 CSS Modules。
     * 颜色全部用主题 token，跟随深浅色与插件页的既有观感。
     */
    const UI_CSS = [
      '[data-pf-section]{display:flex;flex-direction:column;gap:12px;padding:14px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;font-size:13px;line-height:1.6;color:var(--dsw-alias-label-primary)}',
      '[data-pf-section] .pf-head{display:flex;align-items:center;justify-content:space-between;gap:12px}',
      '[data-pf-section] .pf-title{margin:0;font-size:14px;font-weight:600}',
      '[data-pf-section] .pf-facts{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0}',
      '[data-pf-section] .pf-key{color:var(--dsw-alias-label-tertiary)}',
      '[data-pf-section] .pf-value{margin:0;overflow-wrap:anywhere}',
      '[data-pf-section] .pf-btn{font:inherit;font-size:12px;padding:4px 10px;border-radius:8px;border:1px solid var(--dsw-alias-border-l2);background:transparent;color:var(--dsw-alias-label-primary);cursor:pointer}',
      '[data-pf-section] .pf-btn:hover:not(:disabled){border-color:var(--dsw-alias-label-tertiary)}',
      '[data-pf-section] .pf-btn:disabled{opacity:.5;cursor:default}',
      '[data-pf-section] .pf-btn[data-primary]{border-color:transparent;background:var(--dsw-alias-label-primary);color:var(--dsw-alias-label-primary-foreground)}',
      '[data-pf-section] .pf-note{margin:0;color:var(--dsw-alias-label-tertiary)}',
      '[data-pf-section] .pf-error{margin:0;color:var(--dsw-alias-label-error)}',
      '[data-pf-section] .pf-ok{margin:0;color:var(--dsw-alias-state-success-primary)}',
      '[data-pf-section] .pf-history{display:flex;flex-direction:column;gap:6px;border-top:1px solid var(--dsw-alias-border-l2);padding-top:10px}',
      '[data-pf-section] .pf-subtitle{color:var(--dsw-alias-label-tertiary);font-size:12px}',
      '[data-pf-section] .pf-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:6px}',
      '[data-pf-section] .pf-item{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px}',
      '[data-pf-section] .pf-ver{font-weight:600;font-variant-numeric:tabular-nums}',
      '[data-pf-section] .pf-date{color:var(--dsw-alias-label-tertiary);font-size:12px;font-variant-numeric:tabular-nums}',
      '[data-pf-section] .pf-tag{font-size:11px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}',
      '[data-pf-section] .pf-notes{flex-basis:100%;margin:0;padding-left:16px;color:var(--dsw-alias-label-tertiary);font-size:12px}',
    ].join('')

    function mountStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = FREEZE_CSS + UI_CSS
      ;(document.head || document.documentElement).appendChild(el)
    }

    /**
     * 拆掉三条会把 class 失效放大到整棵聊天树的 CSS 规则。
     *
     * 2026-12-17 trace：滚动返回底部时 TurnNavigator 切换 `_4if9eW_markActive`，
     * 只是改了一个 class，却被下面三处样式 rule 的 invalidation set 放大成
     * 9,605 元素的 UpdateLayoutTree（68–77ms/次）。单独删除任一组不够，要一起修：
     *
     *   - theme FontSettingsGroup：`.group > :nth-child(2) > :last-child`
     *   - settings GeneralSection：`:where(:not(:has(~ [data-slot-error], …)))`
     *   - ds-harness-remote：`.dshRemoteServiceAddress:has(form) > span`
     *
     * 实测改完 class 切换的强制 layout 从 ~60–80ms 降到 ~2.5ms。
     * 用属性/路径识别而不是写死哈希类名；DSH 升级后匹配不到就自动 no-op。
     * 样式只在匹配时用 CSSOM 改 selectorText，不改 DOM，也不碰规则顺序。
     */
    function defuseInvalidatingSelectors() {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => {}
      const changed = new Map()
      const apply = () => {
        for (const sheet of Array.from(document.styleSheets)) {
          let rules
          try {
            rules = sheet.cssRules
          } catch {
            continue
          }
          const owner = sheet.ownerNode
          const path = typeof owner?.getAttribute === 'function' ? owner.getAttribute('data-path') || '' : ''
          for (const rule of Array.from(rules)) {
            const selector = rule.selectorText
            if (typeof selector !== 'string') continue
            let next = null
            if (path.endsWith('FontSettingsGroup.module.css') && selector.includes(':nth-child(2) > :last-child')) {
              // 语义等价：展开区是最后一个直接子元素，它的最后一个子行不要底边。
              next = selector.replace(/:nth-child\(2\) > :last-child/g, ':last-child > :last-child')
            } else if (path.endsWith('GeneralSection.module.css') && selector.includes(':where(:not(:has(~ [data-slot-error], ~ [data-slot-item] > *)))')) {
              // 最后一项去底边只是美化；规则本身是全局 :has() 的放大器，删掉。
              next = ':not(*)'
            } else if (selector.includes('dshRemoteServiceAddress') && selector.includes(':has(form)') && selector.includes('> span')) {
              // 只在“编辑服务地址”时生效的排版规则；删掉它只影响那一处的换行。
              next = ':not(*)'
            }
            if (next === null || next === selector) continue
            try {
              if (!changed.has(rule)) changed.set(rule, selector)
              rule.selectorText = next
            } catch {
              // 某一版 Chrome/CSSOM 不接受改 selector：跳过，不能中断其它规则。
            }
          }
        }
      }
      apply()
      const observer = new MutationObserver(apply)
      observer.observe(document.head || document.documentElement, { childList: true, subtree: true })
      return () => {
        observer.disconnect()
        for (const [rule, selector] of changed) {
          try {
            rule.selectorText = selector
          } catch {}
        }
        changed.clear()
      }
    }

    // ---------------------------------------------------------------------
    // 文案：只跟随 DSH 的界面语言，不建立自己的文案注册表。
    // ---------------------------------------------------------------------

    const TEXT = {
      zh: {
        title: '版本更新',
        check: '检查更新',
        checking: '检查中…',
        updateTo: '更新到',
        installing: '正在更新，完成后重启 DSH 生效…',
        installed: '已更新，重启 DSH 生效',
        failed: '更新失败',
        loadFailed: '读取版本信息失败',
        current: '当前版本',
        latest: '最新版本',
        source: '安装来源',
        history: '版本历史',
        upToDate: '已是最新版本',
        local: '本地目录安装：改完插件目录后重新加载插件即可生效。',
        git: 'Git 安装：在该仓库里更新版本。',
        unknownSource: '安装来源未知，无法判断新版本。',
        notInstalled: '这个 profile 里没有该 bundle。',
        noManager: '这个 profile 没有插件管理器，读不到版本。',
        blocked: '有更新的版本，但被版本要求或发布状态挡住：',
        tagCurrent: '当前',
        tagLatest: '最新',
        empty: '还没有版本记录。',
      },
      en: {
        title: 'Versions & updates',
        check: 'Check for updates',
        checking: 'Checking…',
        updateTo: 'Update to',
        installing: 'Updating; restart DSH to load it…',
        installed: 'Updated; restart DSH to load it',
        failed: 'Update failed',
        loadFailed: 'Could not read version information',
        current: 'Current version',
        latest: 'Latest version',
        source: 'Install source',
        history: 'Version history',
        upToDate: 'Up to date',
        local: 'Installed from a local directory: edit it there and reload the plugin.',
        git: 'Installed from Git: update the repository instead.',
        unknownSource: 'Install source unknown, so no newer version can be compared.',
        notInstalled: 'This profile has no such bundle.',
        noManager: 'This profile has no plugin manager, so versions are unavailable.',
        blocked: 'Newer versions exist but are blocked by the version requirement or their release state: ',
        tagCurrent: 'current',
        tagLatest: 'latest',
        empty: 'No versions recorded yet.',
      },
    }

    /** 当前界面语言；`zh` / `en` 两种字典，未知语言回落到 `en`。 */
    let lang = 'zh'
    const langListeners = new Set()

    function normalizeLang(value) {
      const text = typeof value === 'string' ? value.toLowerCase() : ''
      if (text.startsWith('zh')) return 'zh'
      return 'en'
    }

    function setLang(next) {
      if (next === lang) return
      lang = next
      for (const listener of langListeners) {
        try {
          listener()
        } catch {
          // 一个订阅者出错不影响其它订阅者。
        }
      }
    }

    function tr(key) {
      return (TEXT[lang] ?? TEXT.zh)[key] ?? (TEXT.zh[key] ?? key)
    }

    function messageOf(error) {
      const text = error instanceof Error ? error.message : String(error ?? '')
      return text.trim() === '' ? tr('loadFailed') : text.trim()
    }

    // ---------------------------------------------------------------------
    // 版本数据：只经由宿主路由读写，浏览器不直接访问 registry。
    // ---------------------------------------------------------------------

    async function requestView(query, init) {
      const response = await fetch(UPDATE_API + (query ?? ''), {
        ...init,
        headers: { accept: 'application/json', ...(init?.headers ?? {}) },
        cache: 'no-store',
        credentials: 'same-origin',
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
      if (body === null || typeof body !== 'object' || body.ok === false) {
        const detail = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : ''
        throw new Error(detail === '' ? tr('loadFailed') : detail)
      }
      return body
    }

    /** 一行「键 / 值」。 */
    function fact(key, value) {
      return [
        h('div', { className: 'pf-key', key: `${key}:k` }, tr(key)),
        h('div', { className: 'pf-value', key: `${key}:v` }, value),
      ]
    }

    function formatDate(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const at = new Date(iso)
      if (Number.isNaN(at.getTime())) return iso
      return at.toISOString().slice(0, 10)
    }

    /** 说明「安装来源」这一行显示什么。 */
    function sourceText(view) {
      if (view.mode === 'local') return tr('local')
      if (view.mode === 'git') return tr('git')
      if (view.mode === 'registry') {
        return typeof view.registry === 'string' && view.registry !== '' ? view.registry : 'registry'
      }
      if (view.problem !== null && view.problem.code === 'not-installed') return tr('notInstalled')
      if (view.problem !== null && view.problem.code === 'no-manager') return tr('noManager')
      return tr('unknownSource')
    }

    /** 版本列表里的一条。数组子元素都带 key，避免 React 的列表告警。 */
    function versionItem(entry, target) {
      const tags = []
      if (entry.state === 'current') tags.push(tr('tagCurrent'))
      if (entry.version === target) tags.push(tr('tagLatest'))
      return h(
        'li',
        { className: 'pf-item', key: entry.version },
        h('span', { className: 'pf-ver', key: 'ver' }, `v${entry.version}`),
        entry.date === '' ? null : h('span', { className: 'pf-date', key: 'date' }, entry.date),
        tags.map((tag) => h('span', { className: 'pf-tag', key: `tag:${tag}` }, tag)),
        entry.notes.length === 0
          ? null
          : h('ul', { className: 'pf-notes', key: 'notes' },
            entry.notes.slice(0, 4).map((line, index) => h('li', { key: index }, line))),
      )
    }

    function UpdateSectionBody() {
      const [view, setView] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [, refresh] = React.useState(0)
      const timer = React.useRef(0)

      // 跟随界面语言重绘。
      React.useEffect(() => {
        const listener = () => refresh((tick) => tick + 1)
        langListeners.add(listener)
        return () => langListeners.delete(listener)
      }, [])

      const load = React.useCallback(async (fresh) => {
        const next = await requestView(fresh === true ? '?fresh=1' : '')
        setView(next)
        setError('')
        return next
      }, [])

      React.useEffect(() => {
        let alive = true
        load(false).catch((cause) => {
          if (alive) setError(messageOf(cause))
        })
        return () => {
          alive = false
          clearInterval(timer.current)
          timer.current = 0
        }
      }, [load])

      const check = React.useCallback(async () => {
        if (busy) return
        setBusy(true)
        try {
          await load(true)
        } catch (cause) {
          setError(messageOf(cause))
        } finally {
          setBusy(false)
        }
      }, [busy, load])

      const install = React.useCallback(async () => {
        if (busy) return
        setBusy(true)
        setError('')
        try {
          const next = await requestView('', { method: 'POST', headers: { 'x-perf-freeze': '1' } })
          setView(next)
          if (next.phase !== 'installing') {
            setBusy(false)
            return
          }
          // 宿主把更新跑在后台，这里轮询到终态；超过约 90 秒就放手，不再占着按钮。
          clearInterval(timer.current)
          let ticks = 0
          timer.current = setInterval(async () => {
            ticks += 1
            if (ticks > 60) {
              clearInterval(timer.current)
              timer.current = 0
              setBusy(false)
              return
            }
            try {
              const seen = await requestView('?fresh=1')
              setView(seen)
              if (seen.phase !== 'installing') {
                clearInterval(timer.current)
                timer.current = 0
                setBusy(false)
              }
            } catch {
              // 单次轮询失败保留上一次结果。
            }
          }, 1500)
        } catch (cause) {
          setError(messageOf(cause))
          setBusy(false)
        }
      }, [busy])

      const available = view !== null && view.available === true && typeof view.latest === 'string'
      const installing = view !== null && view.phase === 'installing'
      const stageNote = view === null
        ? ''
        : installing
          ? tr('installing')
          : view.phase === 'installed'
            ? tr('installed')
            : view.phase === 'failed'
              ? `${tr('failed')}${view.error === null || view.error === undefined ? '' : `：${String(view.error)}`}`
              : ''
      const blocked = view !== null && Array.isArray(view.skipped) && view.skipped.length > 0 && !available
        ? `${tr('blocked')}${view.skipped.map((item) => `v${item.version}(${item.reason})`).join('、')}`
        : ''
      const versions = view !== null && Array.isArray(view.versions) ? view.versions : []

      return h(
        'section',
        { 'data-pf-section': '' },
        h(
          'div',
          { className: 'pf-head' },
          h('h3', { className: 'pf-title' }, tr('title')),
          h(
            'button',
            { className: 'pf-btn', type: 'button', onClick: check, disabled: busy },
            busy && !installing ? tr('checking') : tr('check'),
          ),
        ),
        h(
          'div',
          { className: 'pf-facts' },
          fact('current', view === null ? '—' : `v${view.current}`),
          available
            ? fact('latest', h('span', null, `v${view.latest}`, ' ',
              h('button', { className: 'pf-btn', type: 'button', 'data-primary': '', onClick: install, disabled: busy },
                `${tr('updateTo')} v${view.latest}`)))
            : fact('latest', view === null ? '—' : tr('upToDate')),
          fact('source', view === null ? '—' : sourceText(view)),
        ),
        stageNote === '' ? null : h('p', { className: view !== null && view.phase === 'failed' ? 'pf-error' : 'pf-ok' }, stageNote),
        error === '' ? null : h('p', { className: 'pf-error' }, error),
        blocked === '' ? null : h('p', { className: 'pf-note' }, blocked),
        h(
          'div',
          { className: 'pf-history' },
          h('div', { className: 'pf-subtitle' }, tr('history')),
          versions.length === 0
            ? h('p', { className: 'pf-note' }, tr('empty'))
            : h('ul', { className: 'pf-list' }, versions.map((entry) => versionItem(entry, available ? view.latest : null))),
        ),
      )    }

    /**
     * `plugins.detail.section` 的一节。只认本包的详情页（bundle 页与它的 row 页），
     * 其它 subject 返回 null —— 这是插槽契约要求的「没有内容就不画」。
     */
    function UpdateSection(props) {
      const subject = props?.subject
      if (subject === null || typeof subject !== 'object') return null
      if (subject.kind !== 'bundle' && subject.kind !== 'row') return null
      const pkg = subject.pkg
      if (pkg === null || typeof pkg !== 'object' || pkg.name !== PACKAGE_NAME) return null
      return h(UpdateSectionBody, null)
    }

    // ---------------------------------------------------------------------
    // 插件入口
    // ---------------------------------------------------------------------

    function apply(ctx) {
      ctx.effect(() => {
        mountStyle()
        return () => {
          document.getElementById(STYLE_ID)?.remove()
        }
      }, 'dsh-perf-freeze: stop infinite keyframe animations')

      ctx.effect(() => defuseInvalidatingSelectors(), 'dsh-perf-freeze: defuse global :has() invalidations')

      // 跟随 DSH 的界面语言；`locale` 是可选服务，缺失时保持中文默认。
      ctx.effect(() => {
        let locale
        try {
          locale = typeof ctx.get === 'function' ? ctx.get('locale') : undefined
        } catch {
          locale = undefined
        }
        if (locale === undefined || locale === null) return () => {}
        const remember = (snapshot) => {
          const id = typeof snapshot === 'string' ? snapshot : snapshot?.active
          if (typeof id === 'string' && id !== '') setLang(normalizeLang(id))
        }
        try {
          remember(locale.getSnapshot?.() ?? locale.getLocale?.())
        } catch {
          // 保持默认语言。
        }
        try {
          const unsubscribe = locale.subscribe?.((snapshot) => remember(snapshot))
          return typeof unsubscribe === 'function' ? unsubscribe : () => {}
        } catch {
          return () => {}
        }
      }, 'dsh-perf-freeze: follow the interface language')

      // 版本页：`slots` 缺失的界面（无插件页）就整块不注册。
      ctx.inject(['slots'], (slotsCtx) => {
        slotsCtx.effect(() => slotsCtx.slots.inject('plugins.detail.section', () => slotsCtx.slots.register(
          {
            name: 'plugins.detail.section',
            id: SECTION_ID,
            order: 20,
            label: () => tr('title'),
          },
          UpdateSection,
        )), 'dsh-perf-freeze: versions section')
      })
    }

    exports.name = 'dsh-perf-freeze'
    exports.apply = apply
    return module.exports
  },
})
