# ops-console UI/UX 评审（2026-12-01）

> 范围：`src/layouts/ConsoleLayout.astro`、`src/styles/tokens.css`、`src/styles/islands.css`、`src/islands/ApprovalList.tsx` 及 `src/pages/app/*` 页面。
> 方法：`ui-ux-pro-max`（键盘/触控/状态）、`redesign-existing-projects`（现有产品审计）、`design-system`（令牌与组件状态）。
> 边界：静态源码审计；审批操作涉及真实 zeus 决策，未在本地跑起完整链路。

## 结论

ops-console 是 14 个产品中**移动端与异步状态处理最成熟的管理台**：`ConsoleLayout.astro` 有 768px 断点，侧栏折叠为顶部横向导航，`min-width:0` 和 `max-width:none` 解决网格溢出；`islands.css` 有全局 `:focus-visible`；`ApprovalList.tsx` 有 blocking error / stale error / empty / loading 四态，`aria-live="polite"` 播报刷新，空态解释 D1/D2/D3 来源并给出跳转。主要遗留是 **100vh 的 iOS 视口风险、11–12px 小字、40px 触控目标、缺少 reduced-motion 与 skip link**。

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| OC-01 | P1 | 使用 `100vh` 而非动态视口单位 | `ConsoleLayout.astro` `.shell { min-height:100vh }`；`html,body` 也依赖 100vh | iOS Safari 地址栏/工具栏伸缩时内容跳动，底部操作可能被遮 | 改为 `min-height:100dvh`，保留 `100vh` 作为回退 | iOS 真机滚动无跳动；底部按钮不被浏览器 chrome 遮挡 |
| OC-02 | P1 | 移动端触控目标仍偏小 | `.btn--sm { padding:3px 9px; font-size:12px }`；`.btn { padding:7px 14px }`；移动端仅 `.btn { min-height:40px }` | 审批/拒绝等高频操作在移动端易误触；40px 低于 44 推荐 | 移动端 `.btn` 最小 44；`.btn--sm` 提升到 40–44 或扩大透明命中区；相邻按钮间距 ≥8 | 768px 以下所有审批/筛选控件 ≥44 高 |
| OC-03 | P1 | 缺少 `prefers-reduced-motion` | `tokens.css` 与 `islands.css` 中未命中 reduced-motion；页面有 hover/transition/自动刷新条 | 前庭敏感用户无法关闭动效；自动刷新动画可能干扰 | 加全局 `@media (prefers-reduced-motion: reduce) { *,*::before,*::after { animation-duration:.01ms!important; transition-duration:.01ms!important } }` | 开启系统减少动态后无动画 |
| OC-04 | P2 | 大量 11–12px 字号 | `.grade` 11、`.status` 11、`.domain` 11、`.rule-reason` 11、`.keyboard-hint` 11.5、`.list-meta` 12 | 长时间审批阅读疲劳；低视力用户难读 | 正文/规则原因提升到 12–13；仅徽标保留 11；避免关键信息用 `--ink-faint` | 关键决策信息 ≥12px 且对比度 ≥4.5:1 |
| OC-05 | P2 | 缺少 skip link | 布局无“跳到主内容”；导航 8+ 项在 Tab 序列前部 | 键盘用户每次需 Tab 过导航才能到审批表 | 在 `<body>` 顶部加 skip link，指向 `.content`；获得焦点时可见 | 第一次 Tab 出现“跳到主内容”，Enter 后焦点到主区 |
| OC-06 | P2 | 表格移动端依赖 `overflow-x`，列优先级未治理 | `.table-wrap` 存在；审批表列较多；移动端仅靠横向滚动 | 关键列（等级/状态/时限）可能滚出视野；横向滚动与页面滚动竞争 | 移动端固定首列（决策/等级），隐藏低优先级列或改为卡片；`overflow-x:auto` 加 `-webkit-overflow-scrolling:touch` | 320px 视口首列与操作可见；无页面级横向滚动 |
| OC-07 | P2 | 自动刷新没有“暂停/频率”控制 | `ApprovalList` 每 20s 自动刷新，`aria-live` 只播报条数；无暂停按钮 | 用户正在阅读/填写评论时列表刷新打断；无法临时冻结 | 增加“暂停自动刷新”开关；刷新前若焦点在表内则暂缓；用 `aria-live` 只播报摘要 | 用户可暂停；填写评论时不被刷新打断 |

## 正面证据

- `ConsoleLayout.astro` 的 768px 断点完整：`.sidebar` 横向滚动、`.content max-width:none`、`.sidebar,.content min-width:0`。
- `islands.css` 第 9 行附近全局 `:where(...):focus-visible`，2px `--data` 焦点环。
- `ApprovalList.tsx` 明确区分 `blockingError`（无数据 + 错误）与 `staleError`（有旧数据 + 刷新失败），stale 用 `role="status"` 提示“数据可能过期”，不把旧数据伪装成新数据。
- 空态 `role="status"`，解释 D1/D2/D3 来源并给出跳转；`aria-live="polite"` 播报“每 20s 自动刷新 · 共 N 条”。

## 建议实施顺序

1. **OC-01 + OC-02 + OC-03**：视口、触控、动效三项一次性收口。
2. **OC-04 + OC-05**：可读性与键盘入口。
3. **OC-06 + OC-07**：移动端表格与自动刷新控制。

## 待确认

- 审批表的“自动刷新”是否必须实时？若操作延迟可接受，默认关闭自动刷新、改为手动/事件驱动更稳。
- `--ink-faint` 在深色背景上的对比度需用实际色值计算；本次未做逐色对，建议在浏览器 DevTools 中复核。

## 本轮修复状态（2026-12-02）

| 编号 | 状态 | 落地内容 |
|---|---|---|
| OC-01 | 已修复 | `html/body` 与 `.shell` 使用 `min-height:100vh` 回退后接 `100dvh`；内容区补 `min-width:0` 与 `width:100%`。 |
| OC-02 | 已修复 | ≤768 断点 `.btn`、`.btn--sm`、`.filter select`、`.nav-item`、退出按钮统一最小高度 44px；相邻操作间距保持 8–10px。 |
| OC-03 | 已修复 | `tokens.css` 增加全局 `prefers-reduced-motion` 降级，`.async-state__ring` 停止旋转。 |
| OC-04 | 已修复 | `.grade`、`.status`、`.domain`、`.rule-reason`、`.late-tag`、`.timedout-tag`、`.keyboard-hint`、`.span-meta` 提升到 12px；徽标类 11px 保留。 |
| OC-05 | 已修复 | 布局顶部增加“跳到主内容”链接，`main` 加 `id` 与 `tabindex="-1"`；首次 Tab 聚焦跳转链接，Enter 后焦点落到主区。 |
| OC-06 | 已修复 | ≤768 隐藏金额、命中规则、创建时间三列，保留级别/快照/状态/超时/证据；首列 sticky，表格最小宽度 560px，`.table-wrap` 横向滚动并启用触摸惯性滚动。 |
| OC-07 | 已修复 | `ApprovalList` 增加“暂停自动刷新/继续自动刷新”按钮与 `aria-pressed`，暂停时清除定时器；轮询触发前若焦点位于表格内则跳过本轮；播报文案同步显示暂停状态。 |

补充修复：导航当前项输出 `aria-current="page"`；D1 等级徽标与主按钮底色改为 `color-mix` 加深，前景 `--data` 对比度从 4.36 提升到 AA 通过。

验收证据：`check:tokens` 通过；使用 Node 26 运行 `npm run typecheck` 0 error（仓库要求 Astro 7 的 Node ≥22.23.4，本机默认 22.23.2 不满足）、`npm run build` 通过；`npm test` 38 文件 273 测试通过。Playwright 以 `/api/approvals` 样例数据验证 1280×900、768×900、375×812、320×720：页面 `scrollWidth` 等于视口，审批控件最小 44px，关键字号 12px；375 下仅隐藏三列且首列 sticky；首次 Tab 命中跳转链接，Enter 后焦点为 `main#main-content`；点击暂停后等待 21 秒，`/api/approvals` 请求数保持不变。axe WCAG 2A/AA 在 13 个 `/app/*` 页面均为 0 violations。
