# commerce-os 店铺前台 UI/UX 评审（2026-12-01）

> 范围：`front/src` 的 Astro SSR 店铺前台，重点为 `pages/index.astro`、`pages/catalog.astro`、`pages/catalog/[id].astro`、`components/CartIsland.tsx`、`components/OrderIsland.tsx`、`lib/api.ts`。
> 方法：`ui-ux-pro-max`（错误/空态、可访问性、表单反馈）、`redesign-existing-projects`（现有产品视觉审计）、`design-system`（令牌与状态）。
> 边界：静态源码审计；未连接 commerce-os 后端做真实下单/结算走查。

## 结论

这是 14 个产品中**用户信任风险最高**的前台：`lib/api.ts` 把“服务不可达/非 2xx”和“没有商品”都折叠成空数组/`null`，页面因此把故障显示成“暂无在售商品”或“商品不存在”。结算状态只用普通 `div/span`，没有 `role="status"`/`aria-live`。视觉上是可用的极简 SSR 骨架，但无令牌、样式三页内联重复、无焦点态与当前导航态。**P0 先修“故障伪装成空态”，再谈美化。**

## 发现

| 编号 | 优先级 | 问题 | 证据 | 影响 | 建议 | 验收 |
|---|---|---|---|---|---|---|
| CO-01 | P0 | API 故障被伪装成“无商品/商品不存在” | `lib/api.ts` `fetchCatalog` 对非 2xx 和异常一律 `return []`；`fetchCatalogItem` 返回 `null`；`index.astro` 在空数组时显示“暂无在售商品（commerce-os 服务未连接或无 listed 商品）”；详情页把 `null` 显示为“商品不存在或已下架” | 后端宕机/超时/鉴权失败时，用户以为商品真的没有或已下架；商家丢失订单机会；无法区分“空目录”与“故障” | API client 返回判别联合 `{ ok: true, data } | { ok: false, error }`；页面分别渲染“暂无商品”与“服务暂时不可用，请重试”；详情页 404 与 5xx 分开 | 停掉后端后首页显示“服务不可用 + 重试”，不是“暂无商品”；详情页 500 显示故障而非“已下架” |
| CO-02 | P1 | 购物车/结算状态对读屏不可见 | `CartIsland.tsx` 的 `notice` 是普通 `<span>`；`checkout.kind === 'pending'/'paid'/'failed'` 用普通 `div`；按钮 `disabled={busy}` 无 `aria-busy` | 加入购物车、结算审批中、支付成功/失败都不会被读屏播报；用户不知道操作是否生效 | `notice` 加 `role="status"`/`aria-live="polite"`；失败加 `role="alert"`；按钮加 `aria-busy={busy}`；结算容器用 `aria-live` 播报状态变化 | 读屏完成“加入购物车→结算→成功/失败”全流程有播报 |
| CO-03 | P1 | 没有 `:focus-visible`，按钮无 hover/active/focus 态 | 三个页面 CSS 均无 `:focus-visible`；按钮为 inline style `padding:10px 18px; background:#111827/#b45309`；仅 `.card:hover` 有阴影 | 键盘用户看不到焦点；按钮状态不可区分；触控反馈弱 | 抽公共 `storefront.css`：`:focus-visible` 2px ring；按钮 hover/active/disabled/focus 四态；最小高度 44 | Tab 遍历所有按钮/链接有可见焦点；按钮四态可辨 |
| CO-04 | P1 | 无设计令牌，三页样式重复 | `index.astro`、`catalog.astro`、`catalog/[id].astro` 各自内联 `:root color-scheme`、header/grid/card/empty/footer，硬编码 `#1f2937`、`#e5e7eb`、`#b45309`、`#9ca3af` | 改一处颜色需三处同步；暗色模式无法落地；品牌一致性差 | 抽 `styles/storefront.css` + CSS 变量（text/surface/border/accent/status）；三页引用同一文件 | 三页无重复色值；改令牌三页同步；可加 `prefers-color-scheme` |
| CO-05 | P2 | 导航无当前页态/面包屑 | `header nav` 只有“首页/全部商品”，无 active；详情页只有“← 返回全部商品” | 用户不知道当前在哪个栏目；深层商品页只能回列表 | 导航加 `aria-current="page"`；详情页加“首页 / 全部商品 / 商品名”面包屑 | 当前导航项有视觉 + `aria-current`；详情页有面包屑 |
| CO-06 | P2 | 空态无下一步、错误无重试 | 首页空态只显示一句说明；catalog 空态只有“暂无在售商品”；无“重新加载” | 用户无法自助恢复；运营无法判断是筛选问题还是故障 | 空态给“查看全部商品/联系客服”；错误态给“重试”按钮；区分“无商品”与“无搜索结果” | 空态/错误态均有明确动作；重试可用 |
| CO-07 | P2 | 商品卡无图片/alt，纯文字卡片 | 三个页面 `.card` 只有标题、价格、SKU 数 | 商品缺乏视觉吸引力；后续加图若不留 alt 位会返工 | 若上商品图，卡片预留 `aspect-ratio` 图片位 + `alt`；无图时用品牌占位，不用空白 | 商品图有 `alt`；无图不塌陷 |
| CO-08 | P2 | 文案与整体风格不一致 | 结算成功提示含 `🎉`（`CartIsland.tsx`） | 与极简店铺风格割裂；emoji 作状态图标不稳 | 改纯文本“下单成功，订单号 …”；用图标时用 SVG | 成功提示无 emoji，信息完整 |

## 正面证据

- 三个页面有 `viewport`，商品网格 `repeat(auto-fill, minmax(220px, 1fr))` 在窄屏可自然降列；header 仅两个链接，移动端不崩。
- 价格用 `Intl.NumberFormat('zh-CN', { style:'currency' })`，币种正确。
- `CartIsland` 有 `busy` 状态禁用按钮，避免重复提交。
- `OrderIsland` 独立处理订单查询，职责清晰。

## 建议实施顺序

1. **CO-01 P0 错误/空态分离**：先改 API client 返回类型，再改三个页面渲染；这是业务可信度问题。
2. **CO-02 结算可访问性**：读屏播报是下单闭环的一部分。
3. **CO-03/CO-04 公共样式与令牌**：为后续视觉改造打底。
4. **CO-05–CO-08 导航、空态、商品图、文案**。

## 待确认

- commerce-os 前台的品牌方向是什么？当前是“无品牌极简骨架”，若要做独立站，需要先定视觉方向再改令牌，避免只换颜色。
- 商品图是否已有资产管线？若无，CO-07 放到商品资产上线时一起做。

## 修复记录（2026-12-01）

首轮修复已完成 CO-01～CO-08，并启动真实 commerce-os 后端与独立故障实例做运行时复核。

| 编号 | 状态 | 实现要点 |
|---|---|---|
| CO-01 | 已修复 | `front/src/lib/api.ts` 改为成功/失败判别联合 `{ok:true,data}` 或 `{ok:false,error}`；目录/详情页分别渲染空目录、404 与服务故障，故障不再伪装成“暂无商品/已下架” |
| CO-02 | 已修复 | 购物车 notice 使用 `role="status"/"alert"` + `aria-live`；结算结果用持久 live 容器；按钮补 `aria-busy` |
| CO-03 | 已修复 | 新增公共 `storefront.css`，统一 `:focus-visible`、按钮 hover/active/disabled/focus 四态与 44px 最小高度 |
| CO-04 | 已修复 | 抽 `front/src/styles/storefront.css` 与颜色/间距/圆角令牌；四个页面与两个 island 共用 |
| CO-05 | 已修复 | 导航补 `aria-current="page"`；详情页增加“首页 / 全部商品 / 商品名”面包屑 |
| CO-06 | 已修复 | 空态与错误态都给出刷新/返回动作；订单加载失败提供“重新加载”；区分“无商品”和“服务不可用” |
| CO-07 | 已修复 | 商品卡增加 `aspect-ratio` 占位封面与首字品牌占位，无图不塌陷；真实图片接入时保留 `alt` 位 |
| CO-08 | 已修复 | 移除成功提示中的 emoji，保留订单号与实付信息 |

验证口径：`npm run typecheck`、`npm test`（37 个文件 / 197 个测试）、`cd front && npm run build` 全部通过；Playwright 访问正常后台与不可用后台两个实例，验证首页/列表/详情故障态、购物车 notice 与支付成功状态、移动端 375px 无横向溢出；axe WCAG 2A/2AA 扫描 0 violations。
