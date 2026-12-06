import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ObjectiveDetector,
  computeBigramJaccard,
  computeEffectiveTokens,
  isEffectiveWriteTool,
} from '../src/index.js';

describe('ObjectiveDetector & anti-thrash replay suite', () => {
  it('1. 真实翻车轨迹回放：6 步连续只读 + 语义复读 + 冗余 dsh_create_session 在第 5–8 步内精准升档 L2', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-thrash-01';
    const t0 = 1_700_000_000_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    const steps = [
      {
        assistantText: '先查看当前 profile 的目录结构和挂载的预设清单。',
        tools: [
          {
            toolName: 'read_file',
            arguments: { path: 'cordis.patch.yml' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1500, outputTokens: 250, cacheReadTokens: 2000 },
        nowMs: t0 + 10_000,
      },
      {
        assistantText: '继续检查 dsh-agent-preset 的配置项，确认可选预设有哪些。',
        tools: [
          {
            toolName: 'grep_search',
            arguments: { query: 'preset-' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1600, outputTokens: 260, cacheReadTokens: 2100 },
        nowMs: t0 + 20_000,
      },
      {
        assistantText: '预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
        tools: [
          {
            toolName: 'run_command',
            arguments: { command: 'Select-String preset cordis.patch.yml' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1700, outputTokens: 280, cacheReadTokens: 2200 },
        nowMs: t0 + 30_000,
      },
      {
        assistantText: '我再次确认了，预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
        tools: [
          {
            toolName: 'run_command',
            arguments: { command: 'Select-String routing-suite cordis.patch.yml' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1800, outputTokens: 290, cacheReadTokens: 2300 },
        nowMs: t0 + 40_000,
      },
      {
        assistantText: '创建一个新会话再复核一次：预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
        tools: [
          {
            toolName: 'dsh_create_session',
            arguments: { preset: 'claude-code' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1900, outputTokens: 300, cacheReadTokens: 2400 },
        nowMs: t0 + 50_000,
      },
      {
        assistantText: '仍然是一样的情况，预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
        tools: [
          {
            toolName: 'dsh_create_session',
            arguments: { preset: 'claude-code' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 2000, outputTokens: 310, cacheReadTokens: 2500 },
        nowMs: t0 + 60_000,
      },
    ];

    const trace: Array<{ step: number; action: string; toTier: string; score: number; reasons: string[] }> = [];
    let escalatedAtStep: number | undefined;

    for (let i = 0; i < steps.length; i += 1) {
      const decision = detector.onStepEnd(sessionId, steps[i]);
      trace.push({
        step: i + 1,
        action: decision.action,
        toTier: decision.toTier,
        score: decision.score,
        reasons: decision.reasons,
      });
      if (decision.action === 'escalate' && decision.toTier === 'L2' && escalatedAtStep === undefined) {
        escalatedAtStep = i + 1;
      }
    }

    console.log('[Replay Test 1 - Thrash Trajectory]', JSON.stringify(trace));

    // Must not misclassify dsh_create_session as an effective code write
    assert.equal(detector.getSnapshot(sessionId)?.effectiveWriteCount, 0);
    assert.ok(
      escalatedAtStep !== undefined && escalatedAtStep >= 5 && escalatedAtStep <= 8,
      `Expected L2 escalation within steps 5..8, got step=${escalatedAtStep}, trace=${JSON.stringify(trace)}`,
    );
    assert.equal(detector.getSnapshot(sessionId)?.currentTier, 'L2');
    assert.equal(detector.getSnapshot(sessionId)?.hysteresisLocked, true);
  });

  it('2. 正常高效排查不误切：6 步内读文档 -> 读核心源码 -> 修改文件 -> 测试通过全程保持 L1', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-healthy-02';
    const t0 = 1_700_000_100_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    const steps = [
      {
        assistantText: '阅读 LOCAL_SPEC.md 了解插件目录与核心约束。',
        tools: [
          {
            toolName: 'read_file',
            arguments: { path: 'LOCAL_SPEC.md', startLine: 1, endLine: 120 },
            isTopLevel: true,
            isError: false,
          },
          {
            toolName: 'read_file',
            arguments: { path: 'package.json' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1200, outputTokens: 200 },
        nowMs: t0 + 8_000,
      },
      {
        assistantText: '查看 src/engine/detector.ts 中的状态机与阈值配置定义。',
        tools: [
          {
            toolName: 'read_file',
            arguments: { path: 'src/engine/detector.ts' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1400, outputTokens: 220 },
        nowMs: t0 + 16_000,
      },
      {
        assistantText: '定位到关键阈值字段位置，准备更新对应逻辑。',
        tools: [
          {
            toolName: 'read_file',
            arguments: { path: 'src/types.ts' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1500, outputTokens: 210 },
        nowMs: t0 + 24_000,
      },
      {
        assistantText: '使用 edit_file 修复目标判断条件并补全类型约束。',
        tools: [
          {
            toolName: 'edit_file',
            arguments: { path: 'src/engine/detector.ts' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1600, outputTokens: 320 },
        nowMs: t0 + 34_000,
      },
      {
        assistantText: '补充对应的单元测试用例覆盖边界行为。',
        tools: [
          {
            toolName: 'write_file',
            arguments: { path: 'tests/replay.test.ts' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1400, outputTokens: 350 },
        nowMs: t0 + 44_000,
      },
      {
        assistantText: '运行 npm test 验证所有用例全部通过。',
        tools: [
          {
            toolName: 'run_command',
            arguments: { command: 'npm test' },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 1100, outputTokens: 180 },
        nowMs: t0 + 52_000,
      },
    ];

    const scores: number[] = [];
    for (const step of steps) {
      const decision = detector.onStepEnd(sessionId, step);
      scores.push(decision.score);
      assert.equal(decision.action, 'stay');
      assert.equal(decision.toTier, 'L1');
    }

    console.log('[Replay Test 2 - Healthy Investigation Scores]', JSON.stringify(scores));
    assert.equal(detector.getSnapshot(sessionId)?.thrashScore, 0);
    assert.equal(detector.getSnapshot(sessionId)?.effectiveWriteCount, 2);
    assert.equal(detector.getSnapshot(sessionId)?.verificationPassCount, 1);
  });

  it('3. dsh-ops 兼容边界：合成消息不解锁滞回锁、PTC 子调用不虚增步数、非官方名写入工具触发正向衰减', () => {
    const detector = new ObjectiveDetector('sensitive');
    const sessionId = 'replay-dsh-ops-03';
    const t0 = 1_700_000_200_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    // Single top-level step containing 10 PTC child calls (isTopLevel: false)
    const ptcTools = Array.from({ length: 10 }, (_, idx) => ({
      toolName: 'read_file',
      arguments: { path: `src/mod_${idx}.ts` },
      isTopLevel: false,
      isError: false,
    }));
    const d1 = detector.onStepEnd(sessionId, {
      assistantText: '通过 PTC 批量并行读取多个源码模块。',
      tools: [
        {
          toolName: 'ptc_exec',
          arguments: { script: 'readAll()' },
          isTopLevel: true,
          isError: false,
        },
        ...ptcTools,
      ],
      nowMs: t0 + 5_000,
    });

    assert.equal(d1.snapshot.topLevelSteps, 1);
    assert.equal(d1.snapshot.subCallCount, 10);
    assert.equal(d1.snapshot.consecutiveReadOnlySteps, 1);
    assert.equal(d1.score, 0);

    // Push into L2 via consecutive tool errors + spin
    detector.onStepEnd(sessionId, {
      assistantText: '尝试运行检查命令但工具持续报错。',
      tools: [{ toolName: 'ops_bash', arguments: { cmd: 'check' }, isTopLevel: true, isError: true }],
      nowMs: t0 + 10_000,
    });
    const d3 = detector.onStepEnd(sessionId, {
      assistantText: '再次尝试运行检查命令仍然失败，需要升级处理。',
      tools: [{ toolName: 'ops_bash', arguments: { cmd: 'check' }, isTopLevel: true, isError: true }],
      nowMs: t0 + 15_000,
    });

    assert.equal(d3.action, 'escalate');
    assert.equal(d3.toTier, 'L2');

    // Failed write tool must NOT trigger positive decay and builds score on L2
    const beforeFailedWrite = detector.getSnapshot(sessionId)!.thrashScore;
    assert.equal(
      isEffectiveWriteTool(
        { toolName: 'ops_patch_file', isTopLevel: true, isError: true },
        detector.getConfig(),
      ),
      false,
    );
    const afterFailedWrite = detector.onStepEnd(sessionId, {
      assistantText: '尝试使用替代补丁工具写入但参数报错。',
      tools: [{ toolName: 'ops_patch_file', arguments: { file: 'a.ts' }, isTopLevel: true, isError: true }],
      nowMs: t0 + 20_000,
    });
    assert.ok(afterFailedWrite.score > beforeFailedWrite);
    assert.equal(afterFailedWrite.snapshot.effectiveWriteCount, 0);

    // Synthetic messages from dsh-ops / runtime must NOT reset score or unlock L2
    for (const syntheticKind of ['dsh-ops:step-tail', 'runtime-context', 'model-selection']) {
      const synthDecision = detector.onUserMessage(sessionId, {
        sourceKind: syntheticKind,
        nowMs: t0 + 21_000,
      });
      assert.equal(synthDecision.toTier, 'L2');
      assert.equal(synthDecision.snapshot.hysteresisLocked, true);
      assert.equal(synthDecision.score, afterFailedWrite.score);
    }

    // Non-official write tool succeeding (e.g. ops_patch_file) MUST trigger positive decay
    // while keeping elevated hysteresis lock active until next real user message
    const afterSuccessWrite = detector.onStepEnd(sessionId, {
      assistantText: '使用 ops_patch_file 成功写入修复补丁。',
      tools: [{ toolName: 'ops_patch_file', arguments: { file: 'a.ts' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 25_000,
    });
    assert.ok(afterSuccessWrite.score < afterFailedWrite.score);
    assert.equal(afterSuccessWrite.snapshot.effectiveWriteCount, 1);
    assert.equal(afterSuccessWrite.toTier, afterFailedWrite.toTier);
    assert.notEqual(afterSuccessWrite.toTier, 'L1');

    // Real user message resets back to L1 and clears thrashScore
    const resetDecision = detector.onUserMessage(sessionId, {
      sourceKind: 'user',
      nowMs: t0 + 30_000,
    });
    assert.equal(resetDecision.fromTier, afterSuccessWrite.toTier);
    assert.equal(resetDecision.toTier, 'L1');
    assert.equal(resetDecision.score, 0);
    assert.equal(resetDecision.snapshot.hysteresisLocked, false);
  });

  it('4. TokenUsage 互斥字段严格计算与预设热切换', () => {
    // Must not double-add totalTokens when component fields exist
    const tokens = computeEffectiveTokens({
      inputTokens: 1000,
      outputTokens: 500,
      cacheReadTokens: 2000,
      cacheWriteTokens: 100,
      reasoningTokens: 400,
      totalTokens: 999_999,
    });
    assert.equal(tokens, 4000);

    // Fallback to totalTokens only when all component fields are 0
    assert.equal(
      computeEffectiveTokens({ inputTokens: 0, outputTokens: 0, totalTokens: 1234 }),
      1234,
    );

    // Bigram Jaccard sanity on Chinese text
    const sim = computeBigramJaccard(
      '预设列表里没有 tiered 和 routing-suite，这是关键证据',
      '预设列表里没有 tiered 和 routing-suite，这是关键证据，无法选中',
    );
    assert.ok(sim > 0.7, `Expected high Jaccard similarity, got ${sim}`);

    const detector = new ObjectiveDetector('conservative');
    assert.equal(detector.getConfig().escalateToL2Score, 85);
    detector.updateConfig('balanced');
    assert.equal(detector.getConfig().escalateToL2Score, 65);
    detector.updateConfig({ escalateToL2Score: 72 });
    assert.equal(detector.getConfig().escalateToL2Score, 72);
    assert.equal(detector.getConfig().preset, 'balanced');
  });

  it('5. L1->L2 升档重置 L2 积分与只读计数基线：不秒跳 L3，但 L2 持续空转仍可升档 L3', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-l2-reset-05';
    const t0 = 1_700_000_300_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    // Drive L1 -> L2 at step 5
    const thrashTexts = [
      '先看下配置文件结构。',
      '查看下插件注册表里有哪些字段。',
      '预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
      '再次确认：预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
      '继续确认：预设列表里没有 tiered 和 routing-suite，这是关键证据，两个预设都无法被选中。',
    ];
    let l2Decision;
    for (let i = 0; i < thrashTexts.length; i += 1) {
      l2Decision = detector.onStepEnd(sessionId, {
        assistantText: thrashTexts[i],
        tools: [
          { toolName: 'run_command', arguments: { cmd: `check-${i}` }, isTopLevel: true, isError: false },
        ],
        nowMs: t0 + (i + 1) * 5_000,
      });
    }

    assert.equal(l2Decision?.action, 'escalate');
    assert.equal(l2Decision?.fromTier, 'L1');
    assert.equal(l2Decision?.toTier, 'L2');
    assert.ok((l2Decision?.score ?? 0) >= 65);
    // Internal baseline reset after L1 -> L2
    assert.equal(l2Decision?.snapshot.thrashScore, 0);
    assert.equal(l2Decision?.snapshot.consecutiveReadOnlySteps, 0);

    // L2's first 2 normal context reads must stay in L2 (never bounce to L3 immediately)
    const l2Read1 = detector.onStepEnd(sessionId, {
      assistantText: 'L2 接管后，先读取核心入口文件以定位问题。',
      tools: [{ toolName: 'read_file', arguments: { path: 'src/index.ts' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 30_000,
    });
    const l2Read2 = detector.onStepEnd(sessionId, {
      assistantText: 'L2 继续读取路由配置定义，确认接口参数。',
      tools: [{ toolName: 'read_file', arguments: { path: 'src/types.ts' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 35_000,
    });
    assert.equal(l2Read1.toTier, 'L2');
    assert.equal(l2Read2.toTier, 'L2');
    assert.ok(l2Read2.score < 135);

    // Sustained L2 thrashing (errors + repetition) accumulates from 0 and reaches L3
    let escalatedToL3 = false;
    for (let i = 0; i < 4; i += 1) {
      const dec = detector.onStepEnd(sessionId, {
        assistantText: 'L2 持续复读同样结论并且工具反复失败，无法继续推进修改。',
        tools: [{ toolName: 'run_command', arguments: { cmd: 'failing-cmd' }, isTopLevel: true, isError: true }],
        nowMs: t0 + 40_000 + i * 5_000,
      });
      if (dec.action === 'escalate' && dec.toTier === 'L3') {
        escalatedToL3 = true;
      }
    }
    assert.equal(escalatedToL3, true);
    assert.equal(detector.getSnapshot(sessionId)?.currentTier, 'L3');
  });

  it('6. Bug3 修复：97% 长会话高 cacheReadTokens 正常读文件不再触发 no_write_token_bloat 误升档', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-long-cache-06';
    const t0 = 1_700_000_400_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    const readSteps = [
      { path: 'src/index.ts', text: '先读取插件入口文件以确认导出签名。' },
      { path: 'src/engine/detector.ts', text: '再检查探针状态机的信号加分逻辑。' },
      { path: 'src/engine/quota-ledger.ts', text: '确认额度账本对账与级联切换分支。' },
    ];

    for (let i = 0; i < readSteps.length; i += 1) {
      const dec = detector.onStepEnd(sessionId, {
        assistantText: readSteps[i].text,
        tools: [
          {
            toolName: 'read_file',
            arguments: { path: readSteps[i].path },
            isTopLevel: true,
            isError: false,
          },
          {
            toolName: 'grep_search',
            arguments: { query: readSteps[i].path },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: {
          inputTokens: 1_200,
          outputTokens: 350,
          cacheReadTokens: 150_000,
          totalTokens: 151_550,
        },
        nowMs: t0 + (i + 1) * 5_000,
      });

      assert.equal(dec.action, 'stay');
      assert.equal(dec.toTier, 'L1');
      assert.equal(
        dec.reasons.some((r) => r.startsWith('no_write_token_bloat')),
        false,
        `Unexpected no_write_token_bloat at step ${i + 1}: ${dec.reasons.join(', ')}`,
      );
    }

    // Only non-cache-read tokens (3 * 1550 = 4650) were accumulated
    assert.equal(detector.getSnapshot(sessionId)?.totalNoWriteTokens, 4_650);
  });

  it('7. GUI 空转检测（含 pwsh capture-window.ps1）与 IMAGE_UNSUPPORTED_MODEL 视觉不兼容即时惩罚', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-gui-spin-07';
    const t0 = 1_700_000_500_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    // Step 1: non-GUI read resets consecutiveGuiSteps = 0
    const s1 = detector.onStepEnd(sessionId, {
      assistantText: '先读取配置文件确认设置。',
      tools: [{ toolName: 'read_file', arguments: { path: 'config.json' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 5_000,
    });
    assert.equal(s1.snapshot.consecutiveGuiSteps, 0);

    // Steps 2..5: 4 consecutive GUI / screenshot steps hit balanced guiSpinThreshold=4
    const guiSteps = [
      {
        text: '启动 capture-window 脚本截取桌面游戏窗口当前画面。',
        tool: { toolName: 'pwsh', arguments: { command: 'powershell -File capture-window.ps1 -Title Game' }, isTopLevel: true, isError: false },
      },
      {
        text: '调用 read_image 分析刚保存的截图是否出现按钮。',
        tool: { toolName: 'read_image', arguments: { path: '_shot1.png' }, isTopLevel: true, isError: false },
      },
      {
        text: '尝试坐标点击登录弹窗确认区域。',
        tool: { toolName: 'mcp__windows__Click', arguments: { x: 100, y: 200 }, isTopLevel: true, isError: false },
      },
      {
        text: '打开浏览器页面截图核对光影下载说明文档。',
        tool: { toolName: 'dsh_browser_screenshot', arguments: { fullPage: false }, isTopLevel: true, isError: false },
      },
    ];
    let escalatedStep: number | undefined;
    let sawGuiSpinReason = false;
    for (let i = 0; i < guiSteps.length; i += 1) {
      const dec = detector.onStepEnd(sessionId, {
        assistantText: guiSteps[i].text,
        tools: [guiSteps[i].tool],
        nowMs: t0 + (i + 2) * 5_000,
      });
      if (dec.reasons.some((r) => r.startsWith('gui_spin('))) sawGuiSpinReason = true;
      if (dec.action === 'escalate' && dec.toTier === 'L2' && escalatedStep === undefined) {
        escalatedStep = i + 2;
      }
    }
    assert.equal(sawGuiSpinReason, true);
    assert.ok(escalatedStep !== undefined && escalatedStep <= 5);
    assert.equal(detector.getSnapshot(sessionId)?.currentTier, 'L2');

    // Separate session: IMAGE_UNSUPPORTED_MODEL immediate penalty triggers escalation quickly
    const visionSession = 'replay-vision-mismatch-07b';
    detector.onUserMessage(visionSession, { sourceKind: 'user', nowMs: t0 });
    detector.onStepEnd(visionSession, {
      assistantText: '尝试读取截图确认界面状态。',
      tools: [{ toolName: 'read_image', arguments: { path: '_shot.png' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 5_000,
    });
    const visionErrDec = detector.onStepEnd(visionSession, {
      assistantText: '再次读取截图确认界面按钮。',
      tools: [
        {
          toolName: 'read_image',
          arguments: { path: '_shot2.png' },
          isTopLevel: true,
          isError: true,
          errorCode: 'IMAGE_UNSUPPORTED_MODEL',
          errorMessage: 'current model does not accept image input',
        },
      ],
      nowMs: t0 + 10_000,
    });
    assert.ok(visionErrDec.reasons.some((r) => r.startsWith('vision_model_mismatch(')));
    assert.equal(visionErrDec.action, 'escalate');
    assert.equal(visionErrDec.toTier, 'L2');
  });

  it('8. Signal 4 写后停滞检测不再永久失效：一次临时写入后继续空转仍按距上次写入增量惩罚', () => {
    const detector = new ObjectiveDetector('balanced');
    const sessionId = 'replay-post-write-stall-08';
    const t0 = 1_700_000_600_000;

    detector.onUserMessage(sessionId, { sourceKind: 'user', nowMs: t0 });

    // Step 1: effective write (e.g. a temp script) -> resets counters
    const w1 = detector.onStepEnd(sessionId, {
      assistantText: '先写一个临时探查脚本。',
      tools: [{ toolName: 'write_file', arguments: { path: '_probe.ps1' }, isTopLevel: true, isError: false }],
      nowMs: t0 + 5_000,
    });
    assert.equal(w1.snapshot.effectiveWriteCount, 1);
    assert.equal(w1.snapshot.stepsSinceLastWrite, 0);
    assert.equal(w1.snapshot.tokensSinceLastWrite, 0);
    assert.equal(w1.snapshot.lastEffectiveWriteAtMs, t0 + 5_000);

    // Next 6 steps: no writes, distinct texts & tool args, with incremental tokens + duration > 120s
    const stallTexts = [
      '检查用户文档目录中是否存在旧版本配置文件。',
      '搜索系统环境变量与注册表项确认安装路径。',
      '枚举应用日志文件夹并筛选最近的警告记录。',
      '对比插件清单与官方兼容矩阵中的版本号。',
      '测试本地端口监听状态与后台进程存活情况。',
      '汇总诊断输出，仍然找不到关键字段所在位置。',
    ];
    let escalated = false;
    let sawPostWriteCap = false;
    let sawPostWriteDuration = false;
    for (let i = 0; i < stallTexts.length; i += 1) {
      const dec = detector.onStepEnd(sessionId, {
        assistantText: stallTexts[i],
        tools: [
          {
            toolName: 'run_command',
            arguments: { command: `dir path_${i}` },
            isTopLevel: true,
            isError: false,
          },
          {
            toolName: 'grep_search',
            arguments: { query: `key_${i}` },
            isTopLevel: true,
            isError: false,
          },
        ],
        usage: { inputTokens: 6_000, outputTokens: 1_500 },
        nowMs: t0 + 25_000 + i * 25_000,
      });
      if (dec.reasons.some((r) => r.startsWith('steps_without_write_cap('))) sawPostWriteCap = true;
      if (dec.reasons.some((r) => r.startsWith('turn_duration_exceeded('))) sawPostWriteDuration = true;
      if (dec.action === 'escalate') escalated = true;
    }

    assert.equal(sawPostWriteCap, true);
    assert.equal(sawPostWriteDuration, true);
    assert.equal(escalated, true);
    assert.equal(detector.getSnapshot(sessionId)?.currentTier, 'L2');
  });
});
