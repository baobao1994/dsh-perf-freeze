# 滚动卡顿修复：拆掉三处全局 CSS 失效放大器（2026-12-17）

DSH 0.3.0-rc.3，长会话、120Hz 显示器上的真实窗口。症状是**靠近底部来回滚动**时周期性掉帧；停在某个固定高度（例如 5,000 px）不动反而流畅。

## 前 / 后

同一份 120 帧脚本（从底边开始，在底边 −0…1,000 px 间做正弦滚动；该窗口 rAF 基线 p50 = 16.7 ms）：

| | p50 gap | p95 gap | max gap | >20 ms 帧 |
|---|---:|---:|---:|---:|
| 修复前 | 16.7 ms | 100.0 ms | 100.1 ms | 16 / 120 |
| 修复后 | 16.7 ms | **16.8 ms** | **17.5 ms** | **0 / 120** |

修复后是在 `Page.reload`（缓存绕过）后复测的。修复前、后 `markActive` class 切换的强制 layout 耗时：**56–60 ms → 1.6 ms**。

## 为什么是“碰底”而不是“5,000px 那块内容”

最初的怀疑是一个绝对 scrollTop 位置；用三组 trace 排除了：

| trace 范围 | p95 | >20ms 帧 |
|---|---:|---:|
| scrollTop 4,600–5,300（不碰底） | 17.6 ms | 0 / 120 |
| scrollTop 6,650–7,550（不碰底） | 17.6 ms | 0 / 120 |
| 底边 −0…1,000 px（碰底循环） | 100.8 ms | 15 / 120 |

前一组“5,000”的卡点其实就是 `max−743/588`：max=5711 时是 4968/5123，max=7829 时同一动作变成 7086/7241。

## 因果链（trace）

3.20 s trace，主线程 `RunTask` 31 个 >20ms：

- `UpdateLayoutTree`：**9,605 元素，68–77 ms**，重复 8 次；另一组 **4,512 元素，31–36 ms**，4 次；
- 合计 `UpdateLayoutTree` 807.6 ms、`FunctionCall` 557.1 ms、`Layout` 288.2 ms；Performance 计数 `RecalcStyle` 1.087 s；
- 360 次 `pseudo=has` invalidation；`StyleRecalcInvalidationTracking` 原因：`Affected by :has()` 1,388、`Animation` 618、`Related style rule` 375；
- 滚动碰底/离底时，TurnNavigator 活跃点 18 ↔ 17：`_4if9eW_markActive` class 与 `aria-current` 切换；`data-chat-following-tail` 也一起变；
- 直接受控改 DOM：`markActive` class 单独切换 56.4 / 55.8 ms；`aria-current` 0.1 / 0 ms；`data-chat-following-tail` 0.5 / 0.1 ms；加一个**完全没用到的 class** 也要 62.8 / 60.8 ms，root / scrollBody / 普通 span 上都 ~62–66 ms（body 43 ms）。

结论：不是 listener、不是 GC、也不是特定 class 的样式本身，而是这份页面里**任何 class 变化都会触发短时间内的大范围样式重算**。

## 三处 CSS 失效来源

`StyleInvalidatorInvalidationTracking` 的 `allDescendantsMightBeInvalid:true` 主要来自：

| 来源 | selector | 说明 |
|---|---|---|
| `@deepseek-ai/dsh-client-ui-theme` `FontSettingsGroup.module.css` | `.YC1hpq_group > :nth-child(2) > :last-child` | 字体设置组件 |
| `@deepseek-ai/dsh-client-ui-settings-general` `GeneralSection.module.css` | `.YSv5hq_card > … > :where(:not(:has(~ [data-slot-error], ~ [data-slot-item] > *))) > :last-child` | 设置页最后一项去底边 |
| `ds-harness-remote` | `.dshRemoteServiceAddress:has(form) > span` | 编辑服务地址时 label 占满一行 |

单独删前两处仍不够：第二份 trace（先禁掉那两张表）里还有 **15 × 43 ms** 的 `UpdateLayoutTree`，`elementCount=2,942` 个 span，来自第三处的 `:has(form) > span`（43,170 次 invalidator 命中）。三处一起处理后，class 切换才真正降到 1.6–2.5 ms。

### 样式表隔离实验

临时 disable stylesheet（之后恢复）后，再次测“markActive class 切换 → 强制 layout”：

| 状态 | apply | revert |
|---|---:|---:|
| baseline | 61.8 | 58.6 ms |
| 只关 settings-general `GeneralSection.module.css` | 66.6 | 59.2 ms |
| 只关 theme `FontSettingsGroup.module.css` | 41.6 | 37.4 ms |
| 两张都关 | 16.6 | 14.7 ms |
| 再禁用 ds-harness-remote 的 `:has(form) > span` | **2.4** | — |

## 修复实现

`client.js` 新增 `defuseInvalidatingSelectors()`：

- 插件 mount 时遍历 `document.styleSheets`，按 `data-path` / selector 结构匹配三处规则并改 `rule.selectorText`；
- 用 `MutationObserver` 盯 `document.head`，之后插进来的样式会再扫描；
- 插件卸载时把改过的 selector 恢复；
- 匹配不到（例如 DSH 升级改了 selector 形状）就什么都不做：性能退回原样，界面不受损，不报错。

| 原 selector | 改成 |
|---|---|
| `.YC1hpq_group > :only-child, .YC1hpq_group > :nth-child(2) > :last-child` | `.YC1hpq_group > :only-child, .YC1hpq_group > :last-child > :last-child` |
| `… [data-slot-item]:where(:not(:has(~ [data-slot-error], ~ [data-slot-item] > *))) > :last-child, … [data-slot-error]:where(…)` | 该 rule 改为 `:not(*)` |
| `.dshRemoteServiceAddress:has(form) > span` | 改为 `:not(*)` |

已知的轻微视觉代价（都在设置页，不影响聊天区）：

- GeneralSection 的“最后一项去底边”被禁用，最后一项多一条发丝底边；
- ds-harness-remote 处于编辑服务地址状态时，label 不再独占一行。

## 验证

- 改完 `client.js` 后用 `Page.reload({ignoreCache:true})` 载入；CSSOM 确认 theme 的 `:nth-child(2)` 已被替换，settings-general 与 `ds-harness-remote` 的 `:has()` 规则已是 `:not(*)`；
- 120 帧近底部滚动：p95 16.8 ms、max 17.5 ms、**0/120 帧 >20 ms**（修复前 p95 100.0、16/120）；
- `node --check client.js` 通过；`npm test` 13/13；
- `jsEventListeners` 在 reload 后 2,568，未受该修补影响。

复测工具：`tools/cdp-probe.mjs`（通用采集：GC 后 counters / idle / IME / scroll / context menu）。本次专题的 129 MB 原始 Chrome trace 未提交；上面的表与 trace 汇总已足够复核结论。
