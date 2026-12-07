<p align="center">
  <img src="https://raw.githubusercontent.com/baobao1994/dsh-perf-freeze/main/icon.png" width="88" height="88" alt="dsh-perf-freeze">
</p>

<h1 align="center">dsh-perf-freeze · 渲染性能</h1>

<p align="center">把界面里最贵的无限循环动画停掉，两条规则，主线程占用实测 <b>34.8% → 2.3%</b>。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/dsh-perf-freeze"><img src="https://img.shields.io/npm/v/dsh-perf-freeze.svg" alt="npm version"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="license MIT"></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-3c873a" alt="node"></a>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/DSH-0.2.x-4f46e5" alt="DSH"></a>
</p>

<p align="center">一个 <a href="https://github.com/deepseek-ai/deepseek-harness">DeepSeek Harness</a> 插件。零依赖、零网络请求：只往 <code>document.head</code> 塞一个 <code>&lt;style&gt;</code>。</p>

<p align="center">
  <a href="#为什么">为什么</a> ·
  <a href="#安装">安装</a> ·
  <a href="#代价与边界">代价与边界</a> ·
  <a href="#english">English</a>
</p>

---

- 只停**这两类无限循环动画** —— 一次性入场/退场动画与 `transition` 全部照旧
- 用 DOM 上写死的属性做锚点，不写死 CSS Modules 哈希类名 —— DSH 升级后不会失效
- 零依赖、零网络请求、不读任何数据 —— 只往 `document.head` 塞一个 `<style>`

## 为什么

DSH 在「有任务在跑」时，会给每个进行中的行挂上加载动效：

| 动画 | 元素 | 规格 |
|---|---|---|
| `state-dot-spin` / `state-dot-dash` | 14×14 SVG 转圈点 | 1.5s linear infinite |
| `row-shimmer-sweep` / `row-shimmer-highlight` | 每行两层扫光（sweep 带 `mask-image`，highlight 只有 `transform`） | 1.5s steps(48) infinite |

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
svg[data-state="ongoing"] * { animation: none !important }
[data-shimmer] > [aria-hidden][inert] { display: none !important }
```

几个刻意的选择：

| 选择 | 原因 |
|---|---|
| `data-state="ongoing"` / `aria-hidden` + `inert` | 都是上游写死在 DOM 上的属性；CSS Modules 的哈希类名每次构建都变，写死等于绑定某个 DSH 版本 |
| `svg[data-state="ongoing"] *` 而不是 `circle` | spin 挂在 `<g>` 上、dash 挂在 `<circle>` 上，只写 `circle` 会漏掉 spin（实测漏 1 个动画） |
| 扫光用 `display: none` 而不是 `animation: none` | mask 图层直接不进合成树，比停动画更省；上游 `prefers-reduced-motion` 也是这么处理的 |
| 不碰 `*` | `*` 会把 toast、弹窗、菜单、tooltip 的一次性动画一起压成 0s，见下方「代价与边界」 |
| `!important` | 动画声明的选择器往往更具体，要压过它们只能用 `!important` |
| 不动 `transition` | hover、抽屉、面板滑入仍然有过渡，交互手感不变 |

样式元素的 id 是 `dsh-perf-freeze`，插件被禁用或卸载时由 effect 的清理函数移除，不留残渣。

## 安装

需要 DSH `>= 0.2.2-rc.1 < 0.3.0`（在 0.2.2-rc.5 上实测）。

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

打开 DevTools Console：

```js
document.getElementById('dsh-perf-freeze') !== null              // 样式已注入
document.querySelectorAll('svg[data-state="ongoing"] *').length    // >0 → 转圈点规则生效
document.querySelectorAll('[data-shimmer]>[aria-hidden][inert]').length  // >0 → 扫光规则生效
```

两个选择器命中数都 **大于 0** 才算真正生效。若为 `0`，说明上游改了属性名，规则静默失效（动画全回来），需要更新锚点。

肉眼判断：转圈点和行扫光停住，但行内的「用时 X 分 Y 秒」仍在递增 —— 加载态从「动」变成「静」，仍然可读。toast、弹窗、菜单的淡入滑入应当**照旧**。

想自己复测主线程占用：让 DSH 以 Chromium 远程调试端口启动，连上后调 CDP 的 `Performance.getMetrics`，取 `TaskDuration`、`Style`、`Layout`：

```bash
curl -s http://127.0.0.1:9222/json/list   # 找到页面 target
```

对比「动画在跑」与「停掉动画」两个状态，各采 30 秒左右即可复现量级差异。

## 代价与边界

这个插件是**全局**的、**无条件**的，但**只作用于那两类元素**。代价要认：

| 项目 | 影响 |
|---|---|
| 加载动画变静态 | 转圈点、行扫光不再动；「用时」文字仍在走，仍能看出在干活 |
| 一次性入场/退场动画不受影响 | toast、弹窗、菜单、tooltip 的淡入滑入全部保留 |
| 其他动画不受影响 | 终端光标闪烁、文件上传进度条、插件详情骨架屏、hero 省略号点等照旧运行（旧版会一并停掉，实测这些成本在噪声以内） |
| `animationstart` 空转 | 转圈点组件用它重置 `getAnimations()` 的 `startTime` 做多 spinner 相位同步；动画停掉后该机制不再产生效果，无害 |
| 伪元素动画不受影响 | 选择器不匹配 `::before` / `::after`；当前 DSH 的加载动画都在元素自身 |
| Shadow DOM 内部不受影响 | 样式不穿透 shadow root |
| 不处理 WAAPI / JS 驱动的动画 | `requestAnimationFrame`、`element.animate()` 照旧跑 |
| 不处理模糊与透明窗口合成 | 那是另一个方向（见下节） |
| 上游改属性名会静默失效 | 两条规则都靠 DOM 属性锚定；若某版 DSH 改了 `data-state` 值或不再给扫光层传 `inert`，动画会全部回来（性能退回原样，界面功能不受损），不报错。见下方自检 |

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

浏览器半边是 `client.js`，通过 `window.__ModuleLoader__.load` 注册；宿主半边 `index.js` 是空实现，存在的唯一原因是客户端模块扫描的是**已挂载的 Loader 条目**——没有 `cordis.patch.yml` 里那一行，`client.js` 不会被下发。

```bash
node --check client.js   # 语法检查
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

## 贡献者

- **[@hetongxue232](https://github.com/hetongxue232)** —— [#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)：把 `*` 全量压制改成只停两类循环动画，修掉 toast 被 0s 时长 + `forwards` 终态压成不可见的问题；顺带删掉两条死规则（不存在的 `.Spinner`、`animation-iteration-count`）并修正文档里的规格错误。

## 许可

[MIT](./LICENSE) © 2026 gww

---

## English

**dsh-perf-freeze** is a tiny DeepSeek Harness (DSH) plugin that stops the expensive infinite keyframe animations in the UI: the 14×14 spinner dot and the per-row shimmer (whose sweep layer carries `mask-image`). Measured on a MacBook Pro (macOS 27.2.1, DSH 0.2.2-rc.5): main-thread `TaskDuration` dropped from **34.8% to 2.3%** while 8 animations were running — that number was taken with the earlier blanket `*` rule. After narrowing to two selectors, a live re-measurement in the running 0.2.2-rc.5 window (3 rounds × 10 s per arm, same session) gives a median **22.2% → 1.64%** for the targeted rules versus **1.76%** for the blanket rule: the narrowing costs nothing, and `display: none` on the shimmer layer is marginally cheaper than merely pausing it.

It injects one rule pair — `svg[data-state="ongoing"] * { animation: none !important }` plus `[data-shimmer] > [aria-hidden][inert] { display: none !important }` — anchored on DOM attributes the upstream JSX writes unconditionally, so CSS Modules hashes never bind it to a DSH version. Only those two looping animations stop; one-shot entrance/exit animations (toast, modal, menu, tooltip), transitions, and every other animation in the app keep running.

Install: **Plugins → Add plugin → `dsh-perf-freeze`**. On a CLI-launched profile, `dsh plugin --profile <name> add dsh-perf-freeze` plus a `dsh.profile.bundles` entry (the Electron-managed `desktop` profile only accepts the panel).

Trade-offs: loaders become static while the elapsed-time text keeps counting. Nothing else is silenced. If an upstream release renames `data-state` or stops passing `inert` to the shimmer layer, both rules go silently inert and the animations return (performance reverts, functionality unaffected) — the verification snippet in the Chinese section catches this. It does not touch WAAPI/`requestAnimationFrame` animations, pseudo-elements, shadow DOM, vibrancy, or backdrop blur.

Requires DSH `>= 0.2.2-rc.1 < 0.3.0` and Node `>= 20`. MIT licensed.

Contributors: [@hetongxue232](https://github.com/hetongxue232) narrowed the rule set from `*` to the two targeted selectors and fixed the toast that the blanket rule left invisible ([#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)).
