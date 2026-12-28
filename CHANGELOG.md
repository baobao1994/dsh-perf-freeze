# 更新记录

## [0.3.1] - 2026-12-28

- 适配 DSH 0.4.0-rc.1：`engines.dsh` 上限放开到 `< 0.5.0-0`（原 `<0.4.0-0` 范围会被新版本拒载），继续兼容 0.2.x / 0.3.x
- 按 0.4.0-rc.1 源码核对：转圈点仍是 `[data-state="ongoing"][aria-hidden="true"]`、扫光仍是 `[data-shimmer]`，`plugins.detail.section` 插槽与 PluginManager 的 `listBundles/listVersions/updateBundle` 均未变；本版无运行时逻辑改动

## [0.3.0] - 2026-12-17

- 修 DSH 0.3.0 滚动到底部时的 68–100ms 卡顿：在 mount 时用 CSSOM 拆掉三处会把任意 class 变化放大成全局 `:has()` 样式失效的规则（theme `FontSettingsGroup`、settings-general `GeneralSection`、ds-harness-remote 的服务地址编辑规则）；reload 后 class 切换 56–60ms → 1.6ms，近底部滚动 p95 100ms → 16.8ms、0/120 帧 >20ms。三条规则匹配不到时自动 no-op；卸载时恢复原 selector。

## [0.2.0] - 2026-12-13

- 支持 DSH 0.3.x：`engines.dsh` 放开到 `< 0.4.0`，旧范围会被运行时判定为 `incompatible-version` 而整包拒绝加载
- 补上 0.3.0 把转圈点从 `<svg>` 换成 `<span>` 后的锚点 `[data-state="ongoing"][aria-hidden="true"] *`，旧 SVG 规则保留以兼容 0.2.x
- 冻结动画后一并回收 `will-change`，不再空占合成层
- 新增「版本更新」页：读 PluginManager 的安装来源与版本列表，可一键更新，并按包内更新记录展示版本历史

## [0.1.1] - 2026-12-07

- 只停两类循环动画，修掉 `*` 方案把 toast 压成不可见的问题（[#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)）

## [0.1.0] - 2026-12-04

- 首发：`*` 全量压制界面里所有循环动画
