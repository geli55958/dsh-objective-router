# dsh-objective-router（DSH 客观智能路由插件）

面向 **DeepSeek Harness (DSH `>=0.2.2-rc.1 <0.3.0`)** 的客观防空转自动升档与 WorkBuddy 双区多号每日积分级联账本插件。

它完全基于运行时客观行为信号（语义复读、连续只读、重复报错、步骤/时长/增量 Token 膨胀）在 **L1 → L2 → L3** 之间自动升档，**零额外 LLM 裁判调用**；并在升档使用付费模型时，通过 **WorkBuddy 国内版 (`cn` / `workbuddy`) 与国际版 (`global` / `workbuddy-global`)** 双区多账号每日积分级联账本自动轮换与兜底，避免单号超支或卡死在半空转循环中。

---

## 核心特性总览

- **客观反蠢探针 (`ObjectiveDetector`)**：4 维客观信号实时打分 + 有效写入/验证通过正向衰减 + 三档可热切换预设（`conservative` / `balanced` / `sensitive`）+ 滞回防震荡机制。
- **三档模型阶梯路由 (`L1 / L2 / L3`)**：默认从 `x0.00` 免费模型起步，遇到卡壳或空转自动升档至高能力推理模型，并在用户发出下一条真实消息时自动回落 `L1`。
- **WorkBuddy 双区多号每日积分级联账本 (`QuotaLedger` + `WorkBuddyBridge`)**：支持国内版优先、国际版接替、同区多号轮换、触顶自动移出 `memberAccountIds` 并在跨自然日或提额后自动恢复入池，全兜底回落免费 `L1`。
- **防虚高误踢与真实对账**：按缓存读取极低权重（`0.02`）估算在途消耗；预踢号与预熔断前强制触发 15 秒冷却的真实余额校准；真实对账自动清零在途估算，并区分签到/兑换导致的余额增加。
- **全中文实时热调设置页 (`Settings UI`)**：在 DSH 设置面板中直接查看双区账号余额、实时修改日限额、手动恢复入池/清零消耗、切换探针预设、锁定/解锁会话档位、查看最近 10 条决策审计日志。
- **官方斜杠命令 & 本地 Loopback API**：内置 `/objroute` 斜杠命令及仅限本机回环访问的 `/plugins/dsh-objective-router/runtime` 与 `/plugins/dsh-objective-router/action` 接口。
- **生态防冲突设计**：兼容 `dsh-ops`（识别 PTC 子调用与合成消息）、兼容 `tiered` 等独立路由预设（默认跳过）、`llm/stream` 旁路透明透传（默认不改写流式响应）。

---

## 架构概览

```text
  agent/inbox/inserted (严格过滤 sourceKind === 'user')
          │
          ▼
  ┌──────────────────────────┐    tools/result + session/event (step/end)
  │    ObjectiveDetector     │◄───────────────────────────────────────────
  │  4 维客观信号 + 正向衰减  │
  │  L1 ──► L2 ──► L3 升档   │
  └────────────┬─────────────┘
               │ 期望档位 + 备选链
               ▼
  ┌──────────────────────────┐    真实余额对账 & memberAccountIds 维护
  │       QuotaLedger        │◄───────────────────────────────────────────
  │  双区多号每日积分级联账本 │                 WorkBuddyBridge
  │  cn 多号 -> global -> L1 │         (180s TTL / 30s 防抖 / 防移空保护)
  └────────────┬─────────────┘                        ▲
               │ agent.model.select()                 │
               ▼                                      ▼
  ┌──────────────────────────┐         ┌──────────────────────────────────┐
  │    DSH Host Runtime      │         │ AtomicLedgerStore (原子写盘持久化) │
  │  llm/stream · /objroute  │         │  ~/.dsh/objective-router-ledger  │
  │  Loopback HTTP · UI 面板 │         └──────────────────────────────────┘
  └──────────────────────────┘
```

### 核心模块职责

| 模块 | 路径 | 职责说明 |
| --- | --- | --- |
| **类型与 Token 计算** | `src/types.ts` | 区域/Provider 映射、`TokenUsage` 互斥字段求和、`computeNonCacheReadTokens` 与 `computeBillableInFlightTokens`、探针与账本核心类型定义 |
| **客观反蠢探针** | `src/engine/detector.ts` | 4 类空转信号计分、中英通用 2-gram Jaccard 语义复读检测、正向写入/验证衰减、滞回锁与三档预设 |
| **每日积分级联账本** | `src/engine/quota-ledger.ts` | 跨区/同区多号级联决策、在途估算与真实余额对账、单日限额判定、跨天自动清零与仅恢复路由器移出账号 |
| **WorkBuddy 桥接器** | `src/adapters/workbuddy-bridge.ts` | 读写 `dsh-connect-workbuddy` 易失配置与探针文件、带缓存/防抖的余额查询、`memberAccountIds` 并发冲突重试与防移空保护 |
| **账本持久化** | `src/adapters/ledger-store.ts` | 基于 `DSH_HOME` 或 `~/.dsh/objective-router-ledger.json` 的防抖原子写盘（临时文件 + `rename`）与卸载 flush |
| **DSH 运行时宿主** | `src/runtime/plugin.ts` | 声明 `Config` Schemastery、挂载事件钩子、Loopback API、`/objroute` 斜杠命令、热更新监听与审计日志 |
| **中文设置界面** | `src/client.js` | 注入 DSH `settings.section` 插槽（`客观智能路由`），提供零构建依赖的浏览器 React UI 面板 |

---

## 全功能详解

### 1. 客观反蠢探针（`ObjectiveDetector`）

#### 四类客观空转信号

1. **滑动窗口语义复读（`semantic_repetition`）**：
   - 使用中英通用字符 2-gram Jaccard 相似度（不依赖外部 tokenizer 或模型调用），在最近 `jaccardWindowSize`（默认 `3`）步的助手输出之间比对。
   - 当文本长度达到 `minTextLengthForJaccard` 且相似度 `>= jaccardThreshold` 时加分。
2. **连续只读空转与单工具微步（`read_only_spin` / `single_tool_micro_step`）**：
   - 统计连续未触发有效写入的只读步骤数（`consecutiveReadOnlySteps`），达到 `readOnlyStreakThreshold` 后每步累加只读空转分；仅调用 1 个非写入/非验证的顶层工具时叠加单工具微步分。
3. **连续工具报错与重复调用签名（`consecutive_tool_errors` / `duplicate_tool_signature`）**：
   - 连续顶层工具报错次数达到 `toolErrorStreakThreshold` 时加分。
   - 在最近 `toolSignatureWindowSize`（默认 `8`）次顶层工具调用中，规范化序列化参数后若命中重复 `toolName + args` 签名即加分。
4. **轮次超时、无写入步数上限与增量 Token 膨胀（`turn_duration_exceeded` / `steps_without_write_cap` / `no_write_token_bloat`）**：
   - 统计自上次真实用户消息或有效进度以来的耗时（`maxTurnDurationMs`）、顶层无写入步数（`maxStepsWithoutWrite`）以及**非缓存增量 Token**（`maxNoWriteTokens`）。
   - 使用 `computeNonCacheReadTokens`（仅统计 `input + output + cacheWrite + reasoning`），彻底排除长会话高命中 `cacheReadTokens`（例如 97% 缓存命中）带来的虚高误判。

#### 正向进度衰减与防误判机制

- **有效写入衰减（`decayOnEffectiveWrite`）**：当顶层工具命中 `writeToolPattern`（默认 `/write|edit|patch|apply|create|replace|save|delete|rename/i`）且未被排除规则拦截（默认排除 `create_session`、`fork_session`、`new_session`、`session_create`），且执行成功时，大幅扣减空转分并重置只读连击与无写入步数/Token 累积。
- **验证通过衰减（`decayOnVerificationPass`）**：当执行构建或测试命令（匹配 `npm test`、`npm run build`、`node --test`、`vitest`、`jest`、`pytest`、`cargo test`、`go test`、`tsc` 等）且未报错时，扣减空转分并刷新进度计时。
- **升档基线重置**：从 `L1` 升档到 `L2` 时，会重置 `thrashScore` 与只读计数基线，防止一步高分直接连跳 `L3`；若在 `L2` 仍持续空转且 `enableL3 = true`，才会继续升档至 `L3`。
- **仅真实用户消息解锁滞回**：监听 `agent/inbox/inserted` 时严格判断 `source.kind === 'user'`；诸如 `dsh-ops:step-tail`、`runtime-context`、`model-selection` 等系统或插件合成消息绝不会导致档位提前跌回 `L1`。
- **PTC 子调用隔离**：`tools/result` 中通过 `exec.parent === undefined` 区分顶层调用与 PTC（Programmatic Tool Calling）子调用，避免批量脚本子调用虚增步数或误算连续报错。

#### 三档预设阈值对比

| 参数 | `conservative`（保守） | `balanced`（均衡，默认） | `sensitive`（灵敏） |
| --- | :---: | :---: | :---: |
| `jaccardThreshold`（语义复读阈值） | `0.48` | `0.42` | `0.36` |
| `readOnlyStreakThreshold`（连续只读阈值） | `4` | `3` | `2` |
| `toolErrorStreakThreshold`（连续报错阈值） | `3` | `2` | `2` |
| `maxTurnDurationSec`（轮次无进展超时） | `180s` | `120s` | `90s` |
| `maxStepsWithoutWrite`（无写入步数上限） | `8` | `6` | `4` |
| `maxNoWriteTokens`（无写入非缓存增量 Token 上限） | `60,000` | `40,000` | `25,000` |
| `escalateToL2Score`（升档 L2 阈值） | `85` | `65` | `45` |
| `escalateToL3Score`（升档 L3 阈值） | `165` | `135` | `100` |
| `decayOnEffectiveWrite` / `decayOnVerificationPass` | `40` / `30` | `35` / `25` | `30` / `20` |

---

### 2. 三档模型路由与跨区备用链（L1 / L2 / L3）

所有档位的主模型、推理强度（`off` / `low` / `medium` / `high` / `xhigh` / `max`）、计费倍率与备用链均可在设置页实时热编辑：

| 档位 | 默认主选模型（优先国内版 `workbuddy`） | 默认跨区备用模型（`workbuddy-global`） |
| --- | --- | --- |
| **L1（日常/免费兜底）** | `workbuddy` / `hy4flash-free`（`off`，`x0`） | `workbuddy-global` / `deepseek-v4.1-flash`（`off`，`x0`） |
| **L2（进阶推理）** | `workbuddy` / `deepseek-v4.1-pro`（`high`，`x2`） | `workbuddy-global` / `deepseek-v4.1-pro`（`high`，`x2`） |
| **L3（高阶攻坚）** | `workbuddy` / `deepseek-v4.1-pro`（`max`，`x2`） | `workbuddy-global` / `deepseek-v4.1-pro`（`max`，`x2`） |

---

### 3. WorkBuddy 双区多号每日积分级联账本（`QuotaLedger` + `WorkBuddyBridge`）

1. **双区多号级联路径**：
   - 按各档 `primary` → `fallbacks` 顺序决策（默认先走国内版 `cn`，再走国际版 `global`）。
   - 若当前分区激活账号尚未触顶，直接放行。
   - 若当前账号已触顶且同区仍有其它未触顶、未冷却且在池账号，执行**同区换号**并将原账号临时移出 `memberAccountIds`。
   - 若当前分区全部可用账号均已触顶或处于冷却状态，自动**跨区切换**至下一备选分区（例如 `cn` → `global`）。
   - 若所有付费分区均已耗尽，强制降级回落至 `x0.00` 免费 `L1` 模型，确保会话永不因积分耗尽而中断。
2. **每日限额规则**：
   - `0`：不限额；
   - `-1`：今日禁用；
   - `> 0`：每日允许消耗的最大积分上限。
3. **精准在途估算与 15 秒校准守卫**：
   - `llm/stream` 观测到 `usage` 块时，按 `computeBillableInFlightTokens(usage, 0.02)` 计算计费 Token（`cacheReadTokens` 权重仅 `0.02`），默认每 `1k` 计费 Token 估算 `0.01` 基础积分并乘以模型倍率，同时对单步估算设置安全上限（`max(0.5, creditMultiplier * 5)`），彻底杜绝高缓存命中长会话的虚高估算。
   - 在任何高风险操作（把账号踢出池、或触发全区降级/硬熔断）之前，若处于估算触顶状态，会强制触发带 **15 秒最小间隔** 的 WorkBuddy 真实余额校准（`refreshAccountCredits`），仅当真实对账后仍确认触顶（`confirmedOnly`）才允许退池或熔断。
4. **真实余额对账与异常保护**：
   - 每次通过本机 `webServer` 拉取 WorkBuddy `/credits` 数据对账时，自动清零 `estimatedInFlight`；若余额因每日签到或兑换不降反增，不计入消耗并更新余额基线；`x0.00` 免费模型恒记消耗 `0`。
   - 若真实对账后发现此前被误踢账号的消耗低于上限，立即生成恢复入池意图。
   - 余额查询自带 **180 秒缓存 TTL** 与 **30 秒强刷防抖**；修改 `dsh-connect-workbuddy` 配置时遇到 revision 冲突自动重试；执行移出 `memberAccountIds` 时自带**防移空保护**（不会把地区最后一个账号清空导致 WorkBuddy 报错）。
5. **跨自然日重置与账本持久化**：
   - 本地日期变更时自动清零所有账号的 `confirmedSpent` 与 `estimatedInFlight`，并**仅自动恢复 `suspendedByRouter` 记录的账号**，绝不误操作用户原本主动取消勾选的账号。
   - 状态经 `AtomicLedgerStore` 防抖后原子写入 `DSH_HOME/objective-router-ledger.json`（默认 `~/.dsh/objective-router-ledger.json`），并在插件卸载时强制落盘。
6. **可选硬预算熔断（`hardBudgetStopEnabled`）**：
   - 默认关闭；开启后，当所有付费区均已确认触顶时，会在 `llm/stream` 中拦截高倍率付费请求并返回 `OBJECTIVE_ROUTER_BUDGET_EXCEEDED` 错误码。

---

### 4. 全中文实时热调设置页（Settings UI）

在 DSH 设置界面左侧导航找到 **「客观智能路由」**，即可直接操作 4 大交互面板（修改后通过 `remote.settings.update` 实时热生效，无需重启）：

1. **总控与运行状态**：一键开启/关闭路由总开关、自动退池/恢复开关、全区触顶硬熔断开关、是否路由本地 subagent、跳过预设列表（如 `tiered`），并可手动点击「刷新双区余额」。
2. **三档模型与跨区备用链**：可视化编辑 `L1 / L2 / L3` 的主选与备用 Provider、模型名、思考档位及参考倍率，并可一键恢复默认推荐配置。
3. **WorkBuddy 双区账号池监控（3A 国内版 / 3B 国际版）**：实时展示每个账号的入池/激活/冷却/路由器移出状态、真实余额、已确认消耗、在途估算消耗、日限额输入框（即时保存），支持一键 **「恢复入池」** 与 **「清零今日消耗」**。
4. **客观反蠢探针与决策审计**：一键切换 `conservative / balanced / sensitive` 预设，微调 Jaccard 阈值、只读连击、超时秒数、L2/L3 升档分值、写入工具正则；实时监控活跃会话分数与档位，支持对任意会话 **手动锁定 L1 / L2 / L3 或解锁**，并展示最近 10 条决策审计日志（含时间戳、分值与触发依据）。

---

### 5. 斜杠命令（`/objroute`）与本机 Loopback API

#### `/objroute` 斜杠命令

| 命令 | 说明 |
| --- | --- |
| `/objroute status` | 查看路由总开关、自动退池状态、当前会话档位/空转分/步数及 CN/Global 各账号用量与余额 |
| `/objroute lock L1\|L2\|L3` | 将当前会话手动锁定到指定档位并立即切换模型 |
| `/objroute unlock` | 解除当前会话的手动档位锁定，交还客观探针自动控制 |
| `/objroute refresh` | 强制刷新 CN 与 Global 双区 WorkBuddy 实时余额并执行对账恢复 |
| `/objroute reset <cn\|global> <accountId>` | 清零指定账号当日统计并在满足条件时自动恢复入池 |

#### 本机 Loopback HTTP API（仅允许 `127.0.0.1` / `::1` 访问）

- `GET /plugins/dsh-objective-router/runtime`：返回当前日期键、开关状态、双区账号池快照、目录倍率表、活跃会话状态及审计日志。
- `POST /plugins/dsh-objective-router/action`：支持以下 `action`：
  - `refresh_credits`（可选 `region`: `'cn' | 'global'`）
  - `restore_account`（`region`, `accountId`）
  - `reset_account_usage`（`region`, `accountId`）
  - `lock_session_tier`（`sessionId`, `tier`: `'L1' | 'L2' | 'L3'`）
  - `unlock_session_tier`（`sessionId`）

---

## 环境要求与安装使用

### 环境要求
- **Node.js**：`>= 22.19.0`
- **DeepSeek Harness (DSH)**：`>= 0.2.2-rc.1 < 0.3.0`
- **可选联动插件**：`dsh-connect-workbuddy`（未安装时 WorkBuddy 池监控与自动退池能力平滑降级，不影响客观探针本身运行）

### 安装方式

#### 方式 A：通过 GitHub 仓库或本地打包文件安装到 DSH
本仓库已预编译 `lib/` 并包含完整的 `cordis.patch.yml`、`locale/*.json` 与 `icon.svg`，可直接通过 DSH 插件管理器从 GitHub 仓库或 Release 中的 `.tgz` 安装，或将其链接/拷贝至 DSH profile 的 `node_modules/dsh-objective-router` 并在 `cordis.patch.yml` 中引入。

#### 方式 B：本地克隆、构建与测试

```bash
git clone https://github.com/geli55958/dsh-objective-router.git
cd dsh-objective-router
npm install
npm test
```

打包生成可分发 `.tgz` 插件包：

```bash
npm run pack:bundle
```

---

## 配置项速查（`Config` Schema）

| 配置键 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `enabled` | `boolean` | `true` | 客观智能路由总开关 |
| `autoRotatePool` | `boolean` | `true` | 账号触顶时自动临时移出 `memberAccountIds` 并在跨天/提额后恢复 |
| `excludedPresets` | `string[]` | `['tiered']` | 跳过的 Agent 预设名称列表，避免与其它路由预设震荡 |
| `routeSubagents` | `boolean` | `false` | 是否对本地 subagent 会话生效（默认仅主会话） |
| `tiers` | `object` | 见上文默认三档表 | `L1 / L2 / L3` 的 `primary` 与 `fallbacks` 模型链 |
| `detector` | `object` | `balanced` 预设 | 客观反蠢探针预设、阈值、L2/L3 升档分及 `writeToolPattern` |
| `accountLimits` | `{ cn, global }` | `{ cn: {}, global: {} }` | WorkBuddy 分区分账号每日积分上限（`0` 不限，`-1` 今日禁用） |
| `hardBudgetStopEnabled` | `boolean` | `false` | 所有付费区均触顶时是否在 `llm/stream` 硬拦截高倍率请求 |

---

## 自动化测试与目录结构

项目内置 3 个自动化测试套件（共 **17 个测试用例**），基于 Node.js 原生 `node:test` 运行：

- `tests/replay.test.ts`：真实翻车轨迹 6 步升档回放、正常高效排查不误切、合成消息/PTC 子调用防误判、`TokenUsage` 互斥计算与预设热切换、L1→L2 防秒跳 L3、97% 长会话高缓存不误触发膨胀。
- `tests/quota-ledger.test.ts`：双区四号完整级联切换、热调高上限自动恢复、跨自然日重置仅恢复路由器移出账号、签到余额增加不误记、97% 长会话防虚高估算与对账自动恢复。
- `tests/bridge-and-host.test.ts`：`WorkBuddyBridge` 缓存/防抖/防移空/冲突重试/无插件降级、DSH 宿主 `apply(ctx, config)` 生命周期与 `/objroute` / Loopback HTTP API、`lib/client.js` 浏览器模块格式冒烟测试、预踢号/预熔断 15s 真实校准守卫。

```text
dsh-objective-router/
├── src/
│   ├── index.ts                      # 插件主入口与 Cordis 导出
│   ├── types.ts                      # 核心类型与 Token 计算辅助函数
│   ├── client.js                     # DSH 设置页客户端模块（中文实时热调 UI）
│   ├── engine/
│   │   ├── detector.ts               # 客观反蠢探针引擎
│   │   └── quota-ledger.ts           # 双区多号每日积分级联账本
│   ├── adapters/
│   │   ├── workbuddy-bridge.ts       # WorkBuddy 配置/探针/余额桥接器
│   │   └── ledger-store.ts           # 原子持久化存储
│   └── runtime/
│       └── plugin.ts                 # DSH Host 运行时接入、HTTP API 与 /objroute
├── tests/                            # 自动化单元测试与回放测试
├── lib/                              # 编译产物与客户端模块
├── locale/                           # 多语言插件元数据 (en.json, zh.json, zh-CN.json)
├── cordis.patch.yml                  # DSH Bundle 自动挂载清单
├── icon.svg                          # 插件图标
├── package.json
├── tsconfig.json
├── tsconfig.test.json
└── LICENSE
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
