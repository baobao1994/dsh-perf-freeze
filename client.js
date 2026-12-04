/**
 * dsh-perf-freeze — browser half.
 *
 * ## 为什么需要它
 *
 * DSH 在「有任务在跑」时会给每个进行中的行挂上两个加载动画：
 *
 *   1. `_dsh-state-dot-spin` / `_dsh-state-dot-dash` —— 一个 13×13 的 SVG 转圈点，
 *      1.5s linear infinite；
 *   2. `_dsh-row-shimmer-sweep` / `_dsh-row-shimmer-highlight` —— 每行两层扫光，
 *      用 `mask-image` + `transform`，1.5s steps(48) infinite。
 *
 * 这两类动画只占极小面积，但实测（React 主线程 TaskDuration，2026-12-04）：
 *
 *   有动画   34.8%   ← 屏幕上只有 2 个转圈点 + 4 个扫光 span
 *   无动画    2.3%
 *
 * 原因是 `mask-image` 让该图层每帧重新栅格化，而 DSH 桌面窗口是透明 + 系统
 * vibrancy，每帧还要与桌面重新合成 —— 两个系数叠加，小元素也能吃掉三分之一核。
 *
 * ## 做了什么
 *
 * 注一条样式，把「关键帧动画」停掉，但**保留 transition**（hover、面板滑入等
 * 过渡仍然顺滑）。用 `*` 而不是写死 CSS Modules 的哈希类名，所以升级 DSH 后
 * 依然有效：
 *
 *   * { animation-duration: 0s !important; animation-iteration-count: 1 !important }
 *
 * 代价：转圈点和扫光不再动，加载态变成静态（「用时 X 分 Y 秒」仍在走，仍然
 * 能看出它在工作）。
 *
 * ## 想关掉
 *
 * 在「插件」里禁用 dsh-perf-freeze，或从 profile 的 `dsh.profile.bundles` 里移除，
 * 重启即可。移除后样式元素会随 effect 的清理函数一起消失，无需手动清理。
 */
window.__ModuleLoader__.load({
  id: 'dsh-perf-freeze',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    /** 样式元素的 id，方便定位 / 排查 / 手动移除。 */
    const STYLE_ID = 'dsh-perf-freeze'

    /**
     * 只停关键帧动画，不动 transition。
     * `animation-fill-mode` 默认不生效于 0s 时长，但一次性入场动画会**立即**跳到
     * 终态 —— 这正是我们要的（入场看起来像直接出现，而不是闪一下）。
     */
    const CSS = [
      '*{',
      'animation-duration:0s !important;',
      'animation-iteration-count:1 !important;',
      '}',
      /* 转圈点的弧形描边在 0s 时长下会停在首帧；给一个能看懂的静态形态 */
      '.Spinner{animation:none !important}',
    ].join('')

    function mountStyle() {
      if (typeof document === 'undefined') return
      if (document.getElementById(STYLE_ID)) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = CSS
      ;(document.head || document.documentElement).appendChild(el)
    }

    function apply(ctx) {
      ctx.effect(() => {
        mountStyle()
        return () => {
          document.getElementById(STYLE_ID)?.remove()
        }
      }, 'dsh-perf-freeze: stop infinite keyframe animations')
    }

    exports.name = 'dsh-perf-freeze'
    exports.apply = apply
    return module.exports
  },
})
