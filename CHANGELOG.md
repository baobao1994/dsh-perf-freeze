# 更新记录

## [0.2.0] - 2026-12-13

- 支持 DSH 0.3.x：`engines.dsh` 放开到 `< 0.4.0`，旧范围会被运行时判定为 `incompatible-version` 而整包拒绝加载
- 补上 0.3.0 把转圈点从 `<svg>` 换成 `<span>` 后的锚点 `[data-state="ongoing"][aria-hidden="true"] *`，旧 SVG 规则保留以兼容 0.2.x
- 冻结动画后一并回收 `will-change`，不再空占合成层
- 新增「版本更新」页：读 PluginManager 的安装来源与版本列表，可一键更新，并按包内更新记录展示版本历史

## [0.1.1] - 2026-12-07

- 只停两类循环动画，修掉 `*` 方案把 toast 压成不可见的问题（[#1](https://github.com/baobao1994/dsh-perf-freeze/pull/1)）

## [0.1.0] - 2026-12-04

- 首发：`*` 全量压制界面里所有循环动画
