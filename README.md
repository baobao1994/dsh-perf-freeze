<p align="center">
  <img src="https://raw.githubusercontent.com/baobao1994/dsh-perf-freeze/main/icon.png" width="88" height="88" alt="dsh-perf-freeze">
</p>

<h1 align="center">dsh-perf-freeze · 渲染性能</h1>

<p align="center">把界面里最贵的无限循环动画停掉，主线程占用实测 <b>34.8% → 2.3%</b>；并拆掉 3 条会把 class 变化放大成全局样式重算的 CSS 规则，近底部滚动 p95 <b>100 → 16.8 ms</b>。DSH 0.2.x–0.4.x 都兼容。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-perf-freeze"><img src="https://img.shields.io/npm/v/dsh-perf-freeze.svg" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="license MIT"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-3c873a" alt="node"></a>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/DSH-0.2.x%20to%200.4.x-4f46e5" alt="DSH"></a>
</p>

<p align="center">一个 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> 插件。停动画只用一条 CSS，样式失效修复只用 CSSOM，零依赖；版本页走 DSH 自己的插件管理器。</p>

<p align="center">
  <a href="#为什么">为什么</a> ·
  <a href="#安装">安装</a> ·
  <a href="#代价与边界">代价与边界</a> ·
  <a href="#english">English</a>
</p>

---

- 只停**这两类无限循环动画** —— 一次性入场/退场动画与 `transition` 全部照旧
- 拆掉 3 处把 class 变化放大成整棵聊天树样式重算的 `:has()` / 结构伪类规则 —— 修掉滚动到底部的 68–100ms 卡顿（p95 100 → 16.8ms，0/120 帧 >20ms）
- 用 DOM 上写死的属性做锚点，不写死 CSS Modules 哈希类名 —— DSH 升级后不会失效
- 同时覆盖 0.2.x 的 SVG 转圈点和 0.3.0 起的 `<span>` 版（DSH 0.3.0 重写了这个组件，只认 `svg` 的旧选择器会静默失效）
- 零依赖、不读任何业务数据 —— 停动画只往 `document.head` 塞一个 `<style>`；版本页只在打开或点「检查更新」时才通过 DSH 的插件管理器问一次 registry
- 插件详情页带一节「版本更新」：当前版本、安装来源、版本历史、一键更新

## 为什么

DSH 在「有任务在跑」时，会给每个进行中的行挂上加载动效：

| 版本 | 动画 | 元素 | 规格 |
|---|---|---|---|
| 0.2.x | `state-dot-spin` / `state-dot-dash` | 14×14 SVG 转圈点 | 1.5s linear infinite |
| 0.3.0+ | `dsh-state-dot-rotate` / `-breathe-left` / `-breathe-right` | `<span>` 转圈点（track + rotor + arc） | 1.5s linear / ease-in-out infinite |
| 两代 | `row-shimmer-sweep` / `row-shimmer-highlight` | 每行两层扫光（sweep 带 `mask-image`，highlight 只有 `transform`） | 1.5s steps(48) infinite |

屏幕面积占比不到 1%，代价却极大。2026-12-04 在本机（MacBook Pro，macOS 27.2.1，DSH 0.2.2-rc.5）用 CDP 取 React 主线程 `TaskDuration`（当时用的是把全部动画压成 0 时长的 `*` 方案）：

| 状态 | 主线程 Task | Style | Layout |
|---|---|---|---|
| 有动画（8 个） | **34.8%** | 2.8% | 6.5% |
| 停掉动画 | **2.3%** | 0.1% | 0.1% |

![主线程 TaskDuration：34.8% → 2.3%](https://raw.githubusercontent.com/baobao1994/dsh-perf-freeze/main/docs/benchmark.svg)

原因是两件事叠加：

1. `mask-image` 让该图层**每帧重新栅格化**；
2. DSH 桌面窗口是透明 + 系统 vibrancy，每帧还要与桌面**重新合成**。

同一次测量中，GPU 侧另有约 20–25% 的开销。小元素之所以贵，是因为它在持续制造合成工作，而不是因为它大。

### DSH 0.3.0 把转圈点重写了

上面两组数字都来自 0.2.x。DSH 0.3.0 把这个组件从 SVG 换成纯 HTML/CSS，等于直接把成本根因修掉了一半：

| | 0.2.x | 0.3.0+ |
|---|---|---|
| 根节点 | `<svg data-state="ongoing">` | `<span data-state="ongoing" aria-hidden="true">` |
| 动画 | `_dsh-state-dot-spin`（挂 `<g>`）、`_dsh-state-dot-dash`（挂 `<circle>`），改 `stroke-dasharray` 与 `transform` | track / rotor / arc 三层只动 `transform`，由合成器推进，不再逐帧重绘 |
| 命中选择器 | `svg[data-state="ongoing"] *` | `[data-state="ongoing"][aria-hidden="true"] *` |

后果是 0.1.x 在 0.3.0 上**不报错，静默失效**：`svg[data-state="ongoing"]` 命中 0 个元素，转圈点照转，只剩扫光那条规则在起作用。0.2.0 补上 `<span>` 版的规则，两条并存，新旧 DSH 都能命中。

两点要说清楚：

1. `data-state="ongoing"` 这个值不是转圈点专用的 —— tool / command 行的根节点也写 `data-state={state}`。所以新规则用同一元素上的 `aria-hidden="true"` 收窄作用域，不去动整行的终端光标、进度条等动画。
2. **0.2.0 没有在 0.3.0 上重跑 12-07 那组主线程对照**（需要在带 `--remote-debugging-port` 的窗口里采样，不能拿旧数字冒充新结论）。按上游源码，转圈点现在只做合成器变换，逐帧重绘已经消失，剩下的主要矛盾是仍带 `mask-image` 的扫光层 —— 也就是说，本插件在 0.3.0 上的收益以扫光为主，量级应当小于 0.2.x 那组数字。要复核请按下方「生效验证」自测。

顺带一提：0.3.0 的上游自己也尊重 `prefers-reduced-motion`（转圈点停转、扫光层 `display: none`），本插件的做法相当于把这两处**无条件**按 reduced-motion 呈现。

### 收紧后复测

上表的 34.8% → 2.3% 是在「全量压制」下测的。改成两条精确规则后，2026-12-07 在**真实 DSH 0.2.2-rc.5 窗口**里做了轮转对照：同一会话、同一批进行中的行（3 个转圈点 + 2 行扫光 = 8 个动画），每档 3 轮 × 10 秒，用 `--remote-debugging-port` 读 `Performance.getMetrics`：

| 方案 | TaskDuration 中位 | 均值 | Style | Layout |
|---|---|---|---|---|
| 无插件 | 22.2%（2220 ms） | 23.5% | 188 ms | 472 ms |
| 旧 `*` 方案 | 1.76%（176 ms） | 2.60% | 4.3 ms | 11.6 ms |
| 现在两条规则 | **1.64%（164 ms）** | **1.91%** | 5.1 ms | 11.1 ms |

本轮「无插件」基准比 12-04 那次低，是进行中的行构成不同，不影响三档之间的相对关系。

新规则与旧方案持平、略优 —— 「只停两类」没有换来性能损失。同一窗口里两条选择器命中 9 个 `svg[data-state="ongoing"]` 后代、3 个扫光层，扫光层 `display` 从 `block` 变 `none`。这是运行中界面的真实数据，不是还原出来的 DOM。

补充一组可扩展性对照（headless Chrome 158 + 同样的真实 CSS + 按 `zd()` / `V2()` 还原的 DOM，扫光拉到 12 行）：旧方案 8.4 ms、新方案 2.4 ms（5 秒窗口）。`display: none` 把静态的 mask 层也拿掉了，扫光越多差距越大；对照组显示被放回来的那些循环动画（骨架屏 `opacity`、hero 点 `step-end`、上传进度 `transform`）成本在噪声以内。

## 做的是什么

注入一条样式，只停这两类无限循环动画：

```css
/* 0.2.x：SVG 转圈点 */
svg[data-state="ongoing"] * { animation: none !important; will-change: auto !important }
/* 0.3.0+：<span> 转圈点 */
[data-state="ongoing"][aria-hidden="true"] * { animation: none !important; will-change: auto !important }
/* 两代通用：行扫光 */
[data-shimmer] > [aria-hidden][inert] { display: none !important }
```

几个刻意的选择：

| 选择 | 原因 |
|---|---|
| `data-state="ongoing"` / `aria-hidden` + `inert` | 都是上游写死在 DOM 上的属性；CSS Modules 的哈希类名每次构建都变，写死等于绑定某个 DSH 版本 |
| `svg[data-state="ongoing"] *` 而不是 `circle` | 0.2.x 的 spin 挂在 `<g>` 上、dash 挂在 `<circle>` 上，只写 `circle` 会漏掉 spin（实测漏 1 个动画） |
| 新规则再加 `[aria-hidden="true"]` | 0.3.0 里 `data-state="ongoing"` 也出现在行根节点上；不加这一层会把整行的动画一起压掉 |
| 扫光用 `display: none` 而不是 `animation: none` | mask 图层直接不进合成树，比停动画更省；上游 `prefers-reduced-motion` 也是这么处理的 |
| 顺手 `will-change: auto` | 动画停了还留着 `will-change: transform` 只是白占合成层；每个 loader 三层，8 个就是 24 层 |
| 不碰 `*` | `*` 会把 toast、弹窗、菜单、tooltip 的一次性动画一起压成 0s，见下方「代价与边界」 |
| `!important` | 动画声明的选择器往往更具体，要压过它们只能用 `!important` |
| 不动 `transition` | hover、抽屉、面板滑入仍然有过渡，交互手感不变 |

样式元素的 id 是 `dsh-perf-freeze`，插件被禁用或卸载时由 effect 的清理函数移除，不留残渣。

## 滚动卡顿：拆掉三处全局 CSS 失效放大器

0.3.0 新增，和冻结动画是两条独立的能力。2026-12-17 在 DSH 0.3.0-rc.3 的长会话里：**靠近底部来回滚动**会出现周期性 60–100 ms 卡顿；停在任意固定高度（例如 5,000 px）反而不一定复现——它跟着“碰到底 / 离开底”走。

CDP trace（120 帧，底边 −0…1,000 px；该窗口 rAF 基线 p50 = 16.7 ms）：

| | p50 | p95 | max | >20 ms 帧 |
|---|---:|---:|---:|---:|
| 修复前 | 16.7 ms | 100.0 ms | 100.1 ms | 16 / 120 |
| 修复后 | 16.7 ms | **16.8 ms** | **17.5 ms** | **0 / 120** |

根因不在监听器或内存：滚动碰底/离底时 TurnNavigator 的活跃点会在 18 ↔ 17 之间切，只改了一个 `_4if9eW_markActive` class；但页面里另有三处组件的 CSS，把它放大成 `UpdateLayoutTree`：

- `UpdateLayoutTree(elementCount≈9,605)` 68–77 ms + 4,512 元素 31–36 ms，每个 sine 周期反复出现；3.2s trace 内有 31 个 >20 ms 的 `RunTask`、360 次 `pseudo=has` invalidation、`Affected by :has()` 1,388 次；
- 受控实验：给同一元素加一个完全没用到的 class 也要 62.8 ms；改 `aria-current` 只要 0.1 ms——这是 CSS 失效范围，不是 JavaScript/监听器；
- 三处必须一起改：只停前两张样式表后，trace 里仍有 15 × 43 ms 的 `UpdateLayoutTree`（2,942 个 span），来自 ds-harness-remote 的 `:has(form)`。

修复在 `client.js` 的 `defuseInvalidatingSelectors()`：插件 mount 时扫描 CSSOM，改写这三条 selector；用 MutationObserver 看 `document.head` 后来插入的样式；卸载时恢复原文。

| 来源 | 原 selector | 改成 |
|---|---|---|
| theme `FontSettingsGroup.module.css` | `.YC1hpq_group > :nth-child(2) > :last-child` | `.YC1hpq_group > :last-child > :last-child`（展开时等价） |
| settings-general `GeneralSection.module.css` | `:where(:not(:has(~ [data-slot-error], …)))` 规则 | 该规则改为 `:not(*)` |
| ds-harness-remote | `.dshRemoteServiceAddress:has(form) > span` | 该规则改为 `:not(*)` |

三处都改后，`markActive` class 切换的强制 layout 从 56–60 ms 降到 **1.6 ms**。已 reload 验证。代价只有设置页两处轻微外观退化：GeneralSection 最后一项多一条发丝底边；ds-harness-remote 编辑服务地址时 label 不再独占一行。DSH 升级后 selector 形状变化则自动 no-op（性能退回原样、不报错）。

完整的 trace 数据、逐项删除实验和验证步骤见 [docs/css-invalidation-fix.md](./docs/css-invalidation-fix.md)。

## 安装

需要 DSH `>= 0.2.2-rc.1 < 0.5.0-0`、Node `>= 20`。0.4.0-rc.1 的 DOM 锚点与插件管理器接口已按源码重新核对；早先的性能数字来自 0.2.2-rc.5 / 0.3.0-rc.3，0.4 上没有重跑主线程对照（见上）。

> **0.1.x 用户在 0.3.0 上会遇到 `incompatible-version`**：旧版声明 `dsh: ">=0.2.2-rc.1 <0.3.0-0"`，bundle 会被 DSH 直接拒绝，插件行都不会挂上。0.2.0 把范围放开到 `< 0.4.0`，并补上 0.3.0 的 DOM 锚点。

### 方式一：插件面板（推荐）

**Plugins → Add plugin**，填包名 `dsh-perf-freeze`，安装后确认它在 bundle 列表里已启用，重启 DSH。

### 方式二：命令行（自建 profile）

桌面版的 `desktop` profile 由 Electron 应用独占管理，`dsh plugin --profile desktop ...` 会直接报 `managed exclusively by the Electron application`，请走方式一。自己用 `dsh` 启动的 profile 可以用：

```bash
dsh plugin --profile web add dsh-perf-freeze
```

再把包名加进该 profile 的 `package.json` 里的 `dsh.profile.bundles`：

```jsonc
"dsh": { "profile": { "bundles": [ /* ... */ "dsh-perf-freeze" ] } }
```

重启 DSH 生效。

### 方式三：本地开发（link）

```bash
cd ~/.dsh/profiles/desktop
ln -s /path/to/dsh-perf-freeze node_modules/dsh-perf-freeze
```

```jsonc
"dependencies": { "dsh-perf-freeze": "link:/path/to/dsh-perf-freeze" }
```

同样要把它加进 `dsh.profile.bundles`，然后重启。

## 生效验证

打开 DevTools Console，**在有任务在跑的时候**看（转圈点和扫光只在运行中的行里存在，空闲时命中数天然为 0）：

```js
document.getElementById('dsh-perf-freeze') !== null                               // 样式已注入
document.querySelectorAll('svg[data-state="ongoing"] *').length                   // 0.2.x：>0 → 转圈点规则生效
document.querySelectorAll('[data-state="ongoing"][aria-hidden="true"] *').length  // 0.3.0+：>0 → 转圈点规则生效
document.querySelectorAll('[data-shimmer]>[aria-hidden][inert]').length           // 两代通用：>0 → 扫光规则生效
```

按自己的 DSH 版本看**对应那一条**：0.2.x 只看第 2 行，0.3.0 起只看第 3 行，另一条为 `0` 是正常的 —— 两条规则各管一代 DOM，不要求同时命中。扫光那条两代都应当大于 0。

若该代的选择器也是 `0`，说明上游又改了属性名，规则静默失效（动画全回来），需要更新锚点。

肉眼判断：转圈点和行扫光停住，但行内的「用时 X 分 Y 秒」仍在递增 —— 加载态从「动」变成「静」，仍然可读。toast、弹窗、菜单的淡入滑入应当**照旧**。

想自己复测主线程占用：让 DSH 以 Chromium 远程调试端口启动，连上后调 CDP 的 `Performance.getMetrics`，取 `TaskDuration`、`Style`、`Layout`：

```bash
curl -s http://127.0.0.1:9222/json/list   # 找到页面 target
```

对比「动画在跑」与「停掉动画」两个状态，各采 30 秒左右即可复现量级差异。

检查 0.3.0 的 CSS 失效修补（刚 mount 完的会话）：

```js
[...document.styleSheets].flatMap(s => { try { return [...s.cssRules] } catch { return [] } })
  .filter(r => r.selectorText === ':not(*)').length   // 2 → 两条 :has() 规则已停用
```

## 版本更新

「设置 → 插件 → dsh-perf-freeze 详情页」里多一节 **版本更新**：当前版本、最新版本、安装来源、版本历史，以及一个更新按钮。

判断和安装都交给 DSH 自己的 `PluginManager`（`listBundles` / `listVersions` / `updateBundle`）：插件不直接访问 registry，也不自己比版本号，因此行为与「插件」页里官方的那套一致。

- **可更新目标的筛选**：跳过预发布、已弃用、不声明 `dsh.bundle`、以及 `engines.dsh` 拒绝当前运行版本的版本；被跳过的版本连同原因一起显示（例如 `v0.3.0-rc.1(prerelease)`）。
- **版本历史的说明来自包内 `CHANGELOG.md`**，所以离线、还没发布、本地 link 安装时也读得到；registry 提供了发布日期的，会一并显示。
- **本地 link 安装没有更新按钮**：这种装法改完插件目录、重新加载插件即可，registry 上没有可比的版本；页面只显示来源与版本历史。这正是本仓库自己的开发装法。
- 更新完成后需要重启 DSH 生效；页面会把 `restart-required` 也当成成功并提示重启。

浏览器半边走宿主的 `GET /perf-freeze/update`（读状态）、`POST /perf-freeze/update`（开始更新）。路由沿用 DSH 的默认鉴权（需要已登录的页面），POST 还要求 `x-perf-freeze: 1` 头 —— 带自定义头的跨站请求必须先过 CORS 预检，别的网页无法触发更新。

## 代价与边界

这个插件是**全局**的、**无条件**的，但**只作用于那两类元素**。代价要认：

| 项目 | 影响 |
|---|---|
| 加载动画变静态 | 转圈点、行扫光不再动；「用时」文字仍在走，仍能看出在干活 |
| 一次性入场/退场动画不受影响 | toast、弹窗、菜单、tooltip 的淡入滑入全部保留 |
| 其他动画不受影响 | 终端光标闪烁、文件上传进度条、插件详情骨架屏、hero 省略号点等照旧运行（旧版会一并停掉，实测这些成本在噪声以内） |
| `animationstart` 空转 | 0.3.0 的转圈点用 `OngoingLoaderClock` 监听 `animationstart` 给多个 loader 对齐相位；动画被停掉后该事件不再触发，时钟停在 `anchored` 状态，不轮询、不报错 |
| 0.3.0 上收益变小 | 转圈点已改成合成器动画，冻结它省下的是合成而不是重绘；剩下的主要收益在仍带 `mask-image` 的扫光层 |
| 伪元素动画不受影响 | 选择器不匹配 `::before` / `::after`；当前 DSH 的加载动画都在元素自身 |
| Shadow DOM 内部不受影响 | 样式不穿透 shadow root |
| 不处理 WAAPI / JS 驱动的动画 | `requestAnimationFrame`、`element.animate()` 照旧跑 |
| 不处理模糊与透明窗口合成 | 那是另一个方向（见下节） |
| 上游改属性名会静默失效 | 三条规则都靠 DOM 属性锚定；若某版 DSH 改了 `data-state` 的值、不再给转圈点加 `aria-hidden`、或不再给扫光层传 `inert`，对应规则静默失效（性能退回原样，界面功能不受损），不报错。见上方自检 |
| CSS 失效修补有轻微外观代价 | GeneralSection 最后一项多一条发丝底边；ds-harness-remote 只在编辑服务地址时 label 不再独占一行；不影响聊天区 |
| 上游改 selector 后 CSS 修补会 no-op | `defuseInvalidatingSelectors()` 按 `data-path` 和 selector 结构匹配，不写死哈希类名；匹配不到就不改动，性能退回原样，界面不受损 |

如果只想要「窗口隐藏时才暂停」，或者想按开关分项治理，本插件不是那个工具。

## 与同类插件的关系

DSH 生态里已经有一批性能向插件，职责不同，可以叠加：

| 包 | 做什么 | 与本插件的关系 |
|---|---|---|
| [`@huakirax/dsh-perf-css`](https://www.npmjs.com/package/@huakirax/dsh-perf-css) | 命名相近、实现不同：只在页面隐藏时暂停动画 | 与本插件功能重叠，装一个即可；它不解决窗口在前台时的开销 |
| [`dsh-perf-boost`](https://www.npmjs.com/package/dsh-perf-boost) | 关背景模糊、减动画、空闲降帧，带设置页与节省统计 | 功能更宽；若已用它并开了「减少动画」，本插件收益会变小 |
| [`dsh-perf-hud`](https://www.npmjs.com/package/dsh-perf-hud) | 卡顿记录与归因，回答「刚才那一下卡在哪」 | 观测工具，与本插件互补 |
| [`dsh-chat-perf-css`](https://github.com/Light-EI/dsh-chat-perf-css) | 用 `content-visibility` 跳过视口外聊天行的布局与绘制 | 长对话方向，与本插件互补 |
| [`dsh-math-perf`](https://www.npmjs.com/package/dsh-math-perf) | 只为视口附近的数学/代码块渲染 | 长文档方向，与本插件互补 |

一句话定位：**最小、无条件、升级不失效的一条 CSS**。它不试图做成设置面板，也不替代观测工具。

## 开发

宿主半边有两件事：挂载 Loader 行（客户端模块扫描的是**已挂载的 Loader 条目**，没有 `cordis.patch.yml` 里那一行，`client.js` 不会被下发），以及 `update.js` + `index.js` 里给版本页用的 `/perf-freeze/update` 路由。路由注册在可选的 `webServer` 注入里，没有 Web 层的组合照常挂载，只是没有版本页。

浏览器半边是 `client.js`，通过 `window.__ModuleLoader__.load` 注册：往 `document.head` 注入动画冻结样式；调用 `defuseInvalidatingSelectors()`（挂载时用 CSSOM 改写三条 selector，MutationObserver 盯住 head 的新样式，清理时恢复）；往 `plugins.detail.section` 插槽注册版本页（DSH 0.3.0 已移除旧的 `settings.plugins.tab`）。

```bash
node --check client.js   # 语法检查（index.js / update.js 同理）
npm test                 # 版本/路由的单元测试，13 个用例
npm pack --dry-run       # 看会发布哪些文件
```

改完 `client.js` 后重启 DSH 最稳妥：客户端模块在启动时下发，热更新的行为不要依赖。

发布统一走 `dsh-plugins/publish.sh`（每次强制核对 npm 登录态，换 IP 后不用记手动流程）：

```bash
cd ..
./publish.sh                 # 提示「插件文件夹」，填 dsh-perf-freeze 即可
./publish.sh --dry-run       # 只做登录核对 + 版本查重 + 打包预检
```

如果 npm 要二次验证，终端会提示按 Enter 打开浏览器授权页，点「Authorize」即可，不需要手抄验证码。

## 卸载

从 `dsh.profile.bundles` 移除该行并重启；样式元素会随清理函数一起消失。也可以只在 **Plugins** 面板里禁用。

## 更新记录

| 版本 | 变更 |
|---|---|
| 0.3.0 | 修掉 DSH 0.3.0 滚动到底部的 68–100 ms 卡顿：用 CSSOM 拆掉 theme / settings-general / ds-harness-remote 三处全局 CSS 失效放大器，class 切换 56–60 ms → 1.6 ms，滚动 p95 100 → 16.8 ms（0/120 帧 >20 ms）；新增 [docs/css-invalidation-fix.md](./docs/css-invalidation-fix.md) 与 `tools/cdp-probe.mjs` |
| 0.2.0 | 支持 DSH 0.3.x：`engines.dsh` 放开到 `< 0.4.0`（旧范围会让 DSH 直接拒绝加载）；补上 0.3.0 把转圈点从 `<svg>` 换成 `<span>` 后的锚点 `[data-state="ongoing"][aria-hidden="true"] *`，旧规则保留以兼容 0.2.x；新增 `will-change: auto` 回收冻结后空占的合成层；新增「版本更新」页（走 DSH 自己的 PluginManager，说明来自包内 `CHANGELOG.md`） |
| 0.1.1 | 只停两类循环动画，修掉 `*` 方案把 toast 压成不可见（[#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)） |
| 0.1.0 | 首发：`*` 全量压制 |

## 贡献者

- **[@hetongxue232](https://github.com/hetongxue232)** —— [#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)：把 `*` 全量压制改成只停两类循环动画，修掉 toast 被 0s 时长 + `forwards` 终态压成不可见的问题；顺带删掉两条死规则（不存在的 `.Spinner`、`animation-iteration-count`）并修正文档里的规格错误。

## 许可

[MIT](./LICENSE) © 2026 gww

---

## English

**dsh-perf-freeze** is a tiny DeepSeek Harness (DSH) plugin that stops the expensive infinite keyframe animations in the UI: the 14×14 spinner dot and the per-row shimmer (whose sweep layer carries `mask-image`). Measured on a MacBook Pro (macOS 27.2.1, DSH 0.2.2-rc.5): main-thread `TaskDuration` dropped from **34.8% to 2.3%** while 8 animations were running — that number was taken with the earlier blanket `*` rule. After narrowing to two selectors, a live re-measurement in the running 0.2.2-rc.5 window (3 rounds × 10 s per arm, same session) gives a median **22.2% → 1.64%** for the targeted rules versus **1.76%** for the blanket rule: the narrowing costs nothing, and `display: none` on the shimmer layer is marginally cheaper than merely pausing it.

It injects three rules — `svg[data-state="ongoing"] *` for the 0.2.x SVG spinner, `[data-state="ongoing"][aria-hidden="true"] *` for the 0.3.0 `<span>` rewrite, and `[data-shimmer] > [aria-hidden][inert] { display: none !important }` for the row shimmer — anchored on DOM attributes the upstream JSX writes unconditionally, so CSS Modules hashes never bind it to a DSH version. The spinner rules also reset `will-change`, which would otherwise keep 24 dead composited layers alive across 8 loaders. Only those two looping animations stop; one-shot entrance/exit animations (toast, modal, menu, tooltip), transitions, and every other animation in the app keep running.

DSH 0.3.0 rewrote the spinner from `<svg data-state="ongoing">` to `<span data-state="ongoing" aria-hidden="true">` with compositor-only transforms, which is exactly why 0.1.x went silently inert there: the old selector matched nothing and only the shimmer rule kept working. The `aria-hidden` test on the new rule matters because tool and command row roots carry `data-state="ongoing"` too — without it the rule would silence a whole row. The 0.2.0 release accepts DSH `< 0.4.0`; the 0.2.x numbers above were not re-measured on 0.3.0, where the remaining win sits in the mask-backed shimmer rather than the spinner.

0.3.0 adds a second, independent fix for scroll stutter. In a long DSH 0.3.0-rc.3 session, scrolling near the bottom produced repeating 68–100 ms hitches: the TurnNavigator flips its `_4if9eW_markActive` class, and three unrelated stylesheet rules amplified that single class change into an `UpdateLayoutTree` over 9,605 elements (68–77 ms per cycle). `defuseInvalidatingSelectors()` rewrites those three selectors through CSSOM on mount (observing new `<style>` nodes; restoring on unload; no-op if the selector shape changes upstream). After the fix, near-bottom scroll p95 went from 100.0 to 16.8 ms with 0/120 frames over 20 ms. Trade-offs are two minor settings-only layout details: the last general-settings row gets a hairline instead of none, and the remote-service-address label no longer takes its own line while editing. Full trace and controls: [docs/css-invalidation-fix.md](./docs/css-invalidation-fix.md).

Install: **Plugins → Add plugin → `dsh-perf-freeze`**. On a CLI-launched profile, `dsh plugin --profile <name> add dsh-perf-freeze` plus a `dsh.profile.bundles` entry (the Electron-managed `desktop` profile only accepts the panel).

Versions & updates: the plugin's page under Settings → Plugins gains a section with the current version, the install source, the release history and an update button. It asks DSH's own `PluginManager` (`listBundles` / `listVersions` / `updateBundle`) through a host route instead of talking to the registry itself, so its behaviour matches the official Plugins page, and it takes release notes from the packaged `CHANGELOG.md` so history is readable offline. Targets skip prereleases, deprecated releases, non-bundles, and versions whose `engines.dsh` rejects the running DSH — each skip is shown with its reason. A linked checkout gets no update button: edit it and reload the plugin.

Trade-offs: loaders become static while the elapsed-time text keeps counting. Nothing else is silenced. If an upstream release renames `data-state`, drops `aria-hidden` from the spinner, or stops passing `inert` to the shimmer layer, the matching rule goes silently inert and its animation returns (performance reverts, functionality unaffected) — the verification snippet in the Chinese section catches this. It does not touch WAAPI/`requestAnimationFrame` animations, pseudo-elements, shadow DOM, vibrancy, or backdrop blur.

Requires DSH `>= 0.2.2-rc.1 < 0.4.0` and Node `>= 20`. MIT licensed.

Contributors: [@hetongxue232](https://github.com/hetongxue232) narrowed the rule set from `*` to the two targeted selectors and fixed the toast that the blanket rule left invisible ([#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)).
