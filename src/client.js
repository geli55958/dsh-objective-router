window.__ModuleLoader__.load({
  id: 'dsh-objective-router',
  factory: (require) => {
    const React = require('react');
    const h = React.createElement;
    const NS = 'dsh-objective-router';
    const RUNTIME_PATH = '/plugins/dsh-objective-router/runtime';
    const ACTION_PATH = '/plugins/dsh-objective-router/action';

    const PRESET_DEFAULTS = {
      conservative: {
        jaccardThreshold: 0.48,
        readOnlyStreakThreshold: 4,
        guiSpinThreshold: 5,
        maxTurnDurationSec: 180,
        escalateToL2Score: 85,
        escalateToL3Score: 165,
      },
      balanced: {
        jaccardThreshold: 0.42,
        readOnlyStreakThreshold: 3,
        guiSpinThreshold: 4,
        maxTurnDurationSec: 120,
        escalateToL2Score: 65,
        escalateToL3Score: 135,
      },
      sensitive: {
        jaccardThreshold: 0.36,
        readOnlyStreakThreshold: 2,
        guiSpinThreshold: 3,
        maxTurnDurationSec: 90,
        escalateToL2Score: 45,
        escalateToL3Score: 100,
      },
    };

    function apiUrl(path) {
      try {
        if (typeof document !== 'undefined' && document.baseURI) {
          const resolved = new URL(path.replace(/^\/+/, ''), document.baseURI);
          return resolved.pathname + resolved.search;
        }
      } catch {}
      return path;
    }

    function formatTime(ms) {
      if (!ms) return '-';
      try {
        const d = new Date(ms);
        return d.toLocaleTimeString('zh-CN', { hour12: false });
      } catch {
        return String(ms);
      }
    }

    function formatNum(v) {
      if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
      return String(Number(Number(v).toFixed(2)));
    }

    const styles = {
      root: {
        display: 'flex',
        flexDirection: 'column',
        gap: '14px',
        padding: '8px 0 24px',
        fontSize: '13px',
        lineHeight: 1.5,
        boxSizing: 'border-box',
        maxWidth: '100%',
      },
      card: {
        border: '1px solid var(--dsh-border, rgba(128, 128, 128, 0.25))',
        borderRadius: '10px',
        padding: '14px 16px',
        background: 'var(--dsh-surface-2, rgba(128, 128, 128, 0.06))',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        boxSizing: 'border-box',
        maxWidth: '100%',
        minWidth: 0,
      },
      cardTitleRow: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '8px',
        flexWrap: 'wrap',
      },
      cardTitle: {
        fontSize: '14px',
        fontWeight: 600,
        margin: 0,
      },
      muted: {
        opacity: 0.72,
        fontSize: '12px',
      },
      row: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: '10px',
        flexWrap: 'wrap',
      },
      grid2: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
        gap: '10px',
        minWidth: 0,
        maxWidth: '100%',
        boxSizing: 'border-box',
      },
      btn: {
        padding: '5px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(128, 128, 128, 0.35))',
        background: 'var(--dsh-surface-3, rgba(128, 128, 128, 0.14))',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: '12px',
      },
      btnPrimary: {
        padding: '5px 10px',
        borderRadius: '6px',
        border: '1px solid #3b82f6',
        background: 'rgba(59, 130, 246, 0.2)',
        color: 'inherit',
        cursor: 'pointer',
        fontSize: '12px',
        fontWeight: 600,
      },
      input: {
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(128, 128, 128, 0.35))',
        background: 'var(--dsh-surface-1, rgba(0, 0, 0, 0.18))',
        color: 'inherit',
        fontSize: '12px',
        boxSizing: 'border-box',
        minWidth: 0,
        maxWidth: '100%',
      },
      badge: (tone) => {
        const colors = {
          green: { bg: 'rgba(34, 197, 94, 0.18)', bd: 'rgba(34, 197, 94, 0.45)' },
          amber: { bg: 'rgba(245, 158, 11, 0.18)', bd: 'rgba(245, 158, 11, 0.45)' },
          red: { bg: 'rgba(239, 68, 68, 0.18)', bd: 'rgba(239, 68, 68, 0.45)' },
          gray: { bg: 'rgba(148, 163, 184, 0.16)', bd: 'rgba(148, 163, 184, 0.35)' },
          blue: { bg: 'rgba(59, 130, 246, 0.18)', bd: 'rgba(59, 130, 246, 0.45)' },
        }[tone || 'gray'];
        return {
          display: 'inline-block',
          padding: '1px 7px',
          borderRadius: '999px',
          fontSize: '11px',
          background: colors.bg,
          border: '1px solid ' + colors.bd,
        };
      },
      progressTrack: {
        width: '100%',
        height: '6px',
        borderRadius: '999px',
        background: 'rgba(128, 128, 128, 0.2)',
        overflow: 'hidden',
      },
      progressBar: (pct, danger) => ({
        width: Math.min(100, Math.max(0, pct)) + '%',
        height: '100%',
        background: danger ? '#ef4444' : pct >= 80 ? '#f59e0b' : '#22c55e',
      }),
    };

    function ModelSelector({ label, selection, groups, multipliers, onChange }) {
      const current = selection || { provider: 'workbuddy', model: '' };
      const allOptions = [];
      for (const g of groups || []) {
        for (const m of g.models || []) {
          const mult = multipliers && multipliers[g.id] ? multipliers[g.id][m.id] : undefined;
          allOptions.push({
            key: g.id + '::' + m.id,
            provider: g.id,
            model: m.id,
            label:
              g.name +
              ' / ' +
              (m.name || m.id) +
              (typeof mult === 'number' ? ' [x' + mult.toFixed(2) + ']' : ''),
            efforts: (m.reasoning && m.reasoning.efforts) || [],
            creditMultiplier: mult,
          });
        }
      }

      const selectedKey = current.provider + '::' + current.model;
      const matched = allOptions.find((o) => o.key === selectedKey);
      const efforts = matched ? matched.efforts : [];

      return h(
        'div',
        {
          style: {
            display: 'flex',
            flexDirection: 'column',
            gap: '4px',
            minWidth: 0,
            maxWidth: '100%',
            boxSizing: 'border-box',
          },
        },
        h('span', { style: styles.muted }, label),
        h(
          'div',
          {
            style: {
              display: 'flex',
              gap: '6px',
              flexWrap: 'wrap',
              minWidth: 0,
              maxWidth: '100%',
              boxSizing: 'border-box',
            },
          },
          h(
            'select',
            {
              style: {
                ...styles.input,
                flex: '1 1 160px',
                minWidth: 0,
                maxWidth: '100%',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              },
              value: matched ? selectedKey : '__custom__',
              onChange: (e) => {
                const val = e.target.value;
                if (val === '__custom__') return;
                const opt = allOptions.find((o) => o.key === val);
                if (!opt) return;
                onChange({
                  provider: opt.provider,
                  model: opt.model,
                  reasoningEffort:
                    opt.efforts.some((ef) => ef.id === current.reasoningEffort)
                      ? current.reasoningEffort
                      : opt.efforts[0]
                        ? opt.efforts[0].id
                        : undefined,
                  ...(typeof opt.creditMultiplier === 'number'
                    ? { creditMultiplier: opt.creditMultiplier }
                    : {}),
                });
              },
            },
            !matched &&
              h(
                'option',
                { value: '__custom__' },
                current.provider + ' / ' + (current.model || '(未配置)'),
              ),
            allOptions.map((opt) => h('option', { key: opt.key, value: opt.key }, opt.label)),
          ),
          efforts.length > 0 &&
            h(
              'select',
              {
                style: {
                  ...styles.input,
                  width: '104px',
                  flex: '0 1 auto',
                  minWidth: 0,
                  maxWidth: '100%',
                },
                value: current.reasoningEffort || '',
                onChange: (e) =>
                  onChange({
                    ...current,
                    reasoningEffort: e.target.value || undefined,
                  }),
              },
              h('option', { value: '' }, '默认思考'),
              efforts.map((ef) => h('option', { key: ef.id, value: ef.id }, ef.name || ef.id)),
            ),
        ),
      );
    }

    function RegionAccountsCard({ title, subtitle, regionKey, regionData, limitsMap, onLimitSave, onAction, busy }) {
      const accounts = (regionData && regionData.accounts) || [];
      return h(
        'div',
        { style: styles.card },
        h(
          'div',
          { style: styles.cardTitleRow },
          h(
            'div',
            null,
            h('h4', { style: styles.cardTitle }, title),
            h('div', { style: styles.muted }, subtitle),
          ),
          h(
            'span',
            { style: styles.muted },
            '最近校准：' + formatTime(regionData && regionData.lastCreditsFetchedAtMs),
          ),
        ),
        accounts.length === 0
          ? h('div', { style: styles.muted }, '暂无可用账号或 WorkBuddy 未启用')
          : accounts.map((acc) => {
              const limitVal =
                limitsMap && limitsMap[acc.accountId] !== undefined
                  ? limitsMap[acc.accountId]
                  : acc.dailyLimit || 0;
              const pct =
                limitVal > 0 ? Math.round(((acc.effectiveSpent || 0) / limitVal) * 100) : 0;

              return h(
                'div',
                {
                  key: acc.accountId,
                  style: {
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid var(--dsh-border, rgba(128, 128, 128, 0.2))',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '8px',
                  },
                },
                h(
                  'div',
                  { style: styles.row },
                  h(
                    'div',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
                    h('strong', null, acc.accountName || acc.accountId),
                    acc.isActive && h('span', { style: styles.badge('green') }, '当前使用'),
                    acc.suspendedByRouter && h('span', { style: styles.badge('amber') }, '插件临时退池'),
                    acc.inCooldown &&
                      h('span', { style: styles.badge('red') }, '冷却: ' + (acc.cooldownReason || '受限')),
                    !acc.inPool &&
                      !acc.suspendedByRouter &&
                      h('span', { style: styles.badge('gray') }, '未入池'),
                    limitVal < 0 && h('span', { style: styles.badge('red') }, '今日禁用'),
                  ),
                  h(
                    'span',
                    { style: styles.muted },
                    '实时余额: ' +
                      formatNum(acc.balance) +
                      ' | 今日已用: ' +
                      formatNum(acc.effectiveSpent || 0) +
                      (limitVal > 0 ? ' / ' + formatNum(limitVal) : limitVal < 0 ? ' / 已禁用' : ' / 不限'),
                  ),
                ),
                limitVal > 0 &&
                  h(
                    'div',
                    { style: styles.progressTrack },
                    h('div', { style: styles.progressBar(pct, acc.capped) }),
                  ),
                h(
                  'div',
                  { style: styles.row },
                  h(
                    'label',
                    { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px' } },
                    '每日积分上限:',
                    h('input', {
                      type: 'number',
                      style: { ...styles.input, width: '90px' },
                      defaultValue: String(limitVal),
                      key: acc.accountId + ':' + String(limitVal),
                      onBlur: (e) => {
                        const nextNum = Number(e.target.value);
                        if (!Number.isFinite(nextNum) || nextNum === limitVal) return;
                        onLimitSave(regionKey, acc.accountId, nextNum);
                      },
                    }),
                    h('span', { style: styles.muted }, '(0=不限, -1=今日禁用)'),
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '6px' } },
                    (!acc.inPool || acc.suspendedByRouter) &&
                      h(
                        'button',
                        {
                          style: styles.btnPrimary,
                          disabled: busy,
                          onClick: () =>
                            onAction({
                              action: 'restore_account',
                              region: regionKey,
                              accountId: acc.accountId,
                            }),
                        },
                        acc.suspendedByRouter ? '恢复入池' : '重新入池',
                      ),
                    h(
                      'button',
                      {
                        style: styles.btn,
                        disabled: busy,
                        onClick: () =>
                          onAction({
                            action: 'reset_account_usage',
                            region: regionKey,
                            accountId: acc.accountId,
                          }),
                      },
                      '清零今日',
                    ),
                  ),
                ),
              );
            }),
      );
    }

    function SettingsPage({ remote }) {
      const [rev, setRev] = React.useState(undefined);
      const [val, setVal] = React.useState(null);
      const [catalog, setCatalog] = React.useState({ groups: [], failures: [] });
      const [runtime, setRuntime] = React.useState(null);
      const [busy, setBusy] = React.useState(false);
      const [statusMsg, setStatusMsg] = React.useState('');

      const loadSettings = React.useCallback(async () => {
        try {
          const res = await remote.settings.describe();
          if (!res || !res.ok) return;
          const row = (res.value.namespaces || []).find((n) => n.ns === NS);
          if (row) {
            setRev(row.revision);
            setVal(row.value);
          }
        } catch {}
      }, [remote]);

      const loadCatalog = React.useCallback(async () => {
        try {
          const res = await remote.session.modelCatalog();
          if (res && res.ok && res.value) setCatalog(res.value);
        } catch {}
      }, [remote]);

      const loadRuntime = React.useCallback(async () => {
        try {
          const res = await fetch(apiUrl(RUNTIME_PATH), { headers: { accept: 'application/json' } });
          if (!res.ok) return;
          const data = await res.json();
          if (data && data.ok) setRuntime(data);
        } catch {}
      }, []);

      React.useEffect(() => {
        void loadSettings();
        void loadCatalog();
        void loadRuntime();
        const unsub = remote.$on('settings/document-updated', () => {
          void loadSettings();
          void loadRuntime();
        });
        const timer = setInterval(() => {
          void loadRuntime();
        }, 5000);
        return () => {
          if (typeof unsub === 'function') unsub();
          clearInterval(timer);
        };
      }, [remote, loadSettings, loadCatalog, loadRuntime]);

      const savePatch = async (patch, note) => {
        setBusy(true);
        setStatusMsg('');
        try {
          const res = await remote.settings.update(NS, patch, rev);
          if (res && res.ok && res.value) {
            setRev(res.value.revision);
            setVal(res.value.value);
            if (note) setStatusMsg(note);
            await loadRuntime();
          } else if (res && !res.ok) {
            setStatusMsg('保存失败: ' + (res.error ? res.error.message : '未知错误'));
            await loadSettings();
          }
        } catch (err) {
          setStatusMsg('保存异常: ' + (err && err.message ? err.message : String(err)));
        } finally {
          setBusy(false);
        }
      };

      const runAction = async (payload, note) => {
        setBusy(true);
        setStatusMsg('');
        try {
          const res = await fetch(apiUrl(ACTION_PATH), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          });
          const data = await res.json();
          if (data && data.runtime) setRuntime(data.runtime);
          else await loadRuntime();
          setStatusMsg(note || (data && data.ok ? '操作已执行' : '操作失败'));
        } catch (err) {
          setStatusMsg('操作异常: ' + (err && err.message ? err.message : String(err)));
        } finally {
          setBusy(false);
        }
      };

      if (!val) {
        return h('div', { style: styles.root }, '正在加载客观智能路由配置...');
      }

      const tiers = val.tiers || {};
      const detector = val.detector || {};
      const accountLimits = val.accountLimits || { cn: {}, global: {} };
      const multipliers = (runtime && runtime.catalogMultipliers) || {};

      const updateTierSelection = (tierKey, field, nextSel) => {
        const curTier = tiers[tierKey] || { tier: tierKey, primary: {}, fallbacks: [] };
        if (field === 'primary') {
          void savePatch(
            { tiers: { ...tiers, [tierKey]: { ...curTier, primary: nextSel } } },
            tierKey + ' 主选模型已更新',
          );
        } else {
          const nextFallbacks = [...(curTier.fallbacks || [])];
          nextFallbacks[0] = nextSel;
          void savePatch(
            { tiers: { ...tiers, [tierKey]: { ...curTier, fallbacks: nextFallbacks } } },
            tierKey + ' 备用模型已更新',
          );
        }
      };

      const swapTierRegion = (tierKey) => {
        const curTier = tiers[tierKey];
        if (!curTier || !curTier.primary || !(curTier.fallbacks && curTier.fallbacks[0])) return;
        const nextPrimary = curTier.fallbacks[0];
        const nextFallbacks = [curTier.primary, ...curTier.fallbacks.slice(1)];
        void savePatch(
          { tiers: { ...tiers, [tierKey]: { ...curTier, primary: nextPrimary, fallbacks: nextFallbacks } } },
          tierKey + ' 主/备区域已对调',
        );
      };

      const saveAccountLimit = (regionKey, accountId, limitValue) => {
        const nextLimits = {
          cn: { ...(accountLimits.cn || {}) },
          global: { ...(accountLimits.global || {}) },
        };
        nextLimits[regionKey][accountId] = limitValue;
        void savePatch(
          { accountLimits: nextLimits },
          '已热更新 ' + regionKey + '/' + accountId + ' 上限为 ' + limitValue,
        );
      };

      const applyPreset = (presetName) => {
        const p = PRESET_DEFAULTS[presetName] || PRESET_DEFAULTS.balanced;
        void savePatch(
          {
            detector: {
              ...detector,
              preset: presetName,
              ...p,
            },
          },
          '已切换探针预设：' + presetName,
        );
      };

      return h(
        'div',
        { style: styles.root },
        // 1. 总控与运行状态
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitleRow },
            h('h3', { style: styles.cardTitle }, '1. 总控与运行状态'),
            h(
              'div',
              { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
              statusMsg && h('span', { style: styles.badge('blue') }, statusMsg),
              h(
                'button',
                {
                  style: styles.btnPrimary,
                  disabled: busy,
                  onClick: () =>
                    void runAction({ action: 'refresh_credits' }, '已刷新 WorkBuddy 双区余额'),
                },
                '立即刷新 WorkBuddy 余额',
              ),
            ),
          ),
          h(
            'div',
            { style: styles.row },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h('input', {
                type: 'checkbox',
                checked: val.enabled !== false,
                onChange: (e) => void savePatch({ enabled: e.target.checked }),
              }),
              '启用客观智能路由',
            ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h('input', {
                type: 'checkbox',
                checked: val.autoRotatePool !== false,
                onChange: (e) => void savePatch({ autoRotatePool: e.target.checked }),
              }),
              '自动临时退池换号',
            ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h('input', {
                type: 'checkbox',
                checked: val.routeSubagents === true,
                onChange: (e) => void savePatch({ routeSubagents: e.target.checked }),
              }),
              '作用于本地子代理',
            ),
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '6px' } },
              h('input', {
                type: 'checkbox',
                checked: val.hardBudgetStopEnabled === true,
                onChange: (e) => void savePatch({ hardBudgetStopEnabled: e.target.checked }),
              }),
              '全满时硬熔断拦截',
            ),
          ),
          h(
            'div',
            { style: styles.row },
            h(
              'label',
              { style: { display: 'flex', alignItems: 'center', gap: '6px', flex: 1 } },
              '跳过的预设黑名单 (逗号分隔):',
              h('input', {
                type: 'text',
                style: { ...styles.input, flex: 1, minWidth: '160px' },
                defaultValue: (val.excludedPresets || ['tiered']).join(', '),
                key: (val.excludedPresets || ['tiered']).join(','),
                onBlur: (e) => {
                  const arr = e.target.value
                    .split(',')
                    .map((s) => s.trim())
                    .filter(Boolean);
                  void savePatch({ excludedPresets: arr }, '已更新跳过预设列表');
                },
              }),
            ),
            runtime &&
              h(
                'span',
                { style: styles.muted },
                '账本日期: ' + runtime.dayKey + ' | 活跃监控会话: ' + (runtime.activeSessions || []).length,
              ),
          ),
        ),

        // 2. 三档模型与跨区备用链
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitleRow },
            h('h3', { style: styles.cardTitle }, '2. 三档模型与跨区备用链'),
            h('span', { style: styles.muted }, 'L2/L3 默认国内版优先，满额自动跨区切往国际版'),
          ),
          ['L1', 'L2', 'L3'].map((tierKey) => {
            const tierObj = tiers[tierKey] || { primary: {}, fallbacks: [] };
            const titleMap = {
              L1: 'L1 日常免费档 (默认 x0.00 零消耗)',
              L2: 'L2 强力接管档 (默认国内版优先 -> 国际版备用)',
              L3: 'L3 顶级攻坚档 (默认国内版优先 -> 国际版备用)',
            };
            return h(
              'div',
              {
                key: tierKey,
                style: {
                  padding: '10px',
                  borderRadius: '8px',
                  border: '1px solid var(--dsh-border, rgba(128, 128, 128, 0.2))',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px',
                  minWidth: 0,
                  maxWidth: '100%',
                  boxSizing: 'border-box',
                },
              },
              h(
                'div',
                { style: styles.row },
                h('strong', null, titleMap[tierKey]),
                h(
                  'button',
                  {
                    style: styles.btn,
                    disabled: busy,
                    onClick: () => swapTierRegion(tierKey),
                  },
                  '对调主/备模型',
                ),
              ),
              h(
                'div',
                { style: styles.grid2 },
                h(ModelSelector, {
                  label: '主选模型',
                  selection: tierObj.primary,
                  groups: catalog.groups,
                  multipliers,
                  onChange: (sel) => updateTierSelection(tierKey, 'primary', sel),
                }),
                h(ModelSelector, {
                  label: '跨区 / 兜底备用模型',
                  selection: (tierObj.fallbacks && tierObj.fallbacks[0]) || null,
                  groups: catalog.groups,
                  multipliers,
                  onChange: (sel) => updateTierSelection(tierKey, 'fallback', sel),
                }),
              ),
            );
          }),
        ),

        // 3. WorkBuddy 分区分账号每日积分上限 (CN 在上，Global 在下)
        h(
          'div',
          { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
          h(RegionAccountsCard, {
            title: '3A. WorkBuddy 国内版 (WB CN) · 优先使用',
            subtitle: 'L2/L3 升档默认优先消耗国内版账号池，单号触顶自动移出并切同区下一号',
            regionKey: 'cn',
            regionData: runtime && runtime.regions && runtime.regions.cn,
            limitsMap: accountLimits.cn,
            onLimitSave: saveAccountLimit,
            onAction: (payload) => void runAction(payload),
            busy,
          }),
          h(RegionAccountsCard, {
            title: '3B. WorkBuddy 国际版 (WB AI) · 满额接替',
            subtitle: '国内版双号均触顶或冷却后自动跨区切至国际版；全部触顶强制回落免费 L1',
            regionKey: 'global',
            regionData: runtime && runtime.regions && runtime.regions.global,
            limitsMap: accountLimits.global,
            onLimitSave: saveAccountLimit,
            onAction: (payload) => void runAction(payload),
            busy,
          }),
        ),

        // 4. 客观反蠢探针与决策审计
        h(
          'div',
          { style: styles.card },
          h(
            'div',
            { style: styles.cardTitleRow },
            h('h3', { style: styles.cardTitle }, '4. 客观反蠢探针与决策审计'),
            h(
              'div',
              { style: { display: 'flex', gap: '6px' } },
              [
                ['conservative', '保守'],
                ['balanced', '均衡'],
                ['sensitive', '灵敏'],
              ].map(([key, label]) =>
                h(
                  'button',
                  {
                    key,
                    style: detector.preset === key ? styles.btnPrimary : styles.btn,
                    disabled: busy,
                    onClick: () => applyPreset(key),
                  },
                  label,
                ),
              ),
            ),
          ),
          h(
            'div',
            { style: styles.grid2 },
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: styles.muted }, '2-gram Jaccard 复读阈值 (0.1~0.95)'),
              h('input', {
                type: 'number',
                step: '0.02',
                style: styles.input,
                defaultValue: String(detector.jaccardThreshold ?? 0.42),
                key: 'jac:' + String(detector.jaccardThreshold),
                onBlur: (e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    void savePatch({ detector: { ...detector, jaccardThreshold: n } });
                  }
                },
              }),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: styles.muted }, '连续只读空转步数阈值'),
              h('input', {
                type: 'number',
                step: '1',
                style: styles.input,
                defaultValue: String(detector.readOnlyStreakThreshold ?? 3),
                key: 'ro:' + String(detector.readOnlyStreakThreshold),
                onBlur: (e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    void savePatch({ detector: { ...detector, readOnlyStreakThreshold: n } });
                  }
                },
              }),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: styles.muted }, '连续 GUI 空转步数阈值'),
              h('input', {
                type: 'number',
                step: '1',
                style: styles.input,
                defaultValue: String(detector.guiSpinThreshold ?? 4),
                key: 'gui:' + String(detector.guiSpinThreshold),
                onBlur: (e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    void savePatch({ detector: { ...detector, guiSpinThreshold: n } });
                  }
                },
              }),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: styles.muted }, '单轮超时兜底 (秒)'),
              h('input', {
                type: 'number',
                step: '5',
                style: styles.input,
                defaultValue: String(detector.maxTurnDurationSec ?? 120),
                key: 'dur:' + String(detector.maxTurnDurationSec),
                onBlur: (e) => {
                  const n = Number(e.target.value);
                  if (Number.isFinite(n)) {
                    void savePatch({ detector: { ...detector, maxTurnDurationSec: n } });
                  }
                },
              }),
            ),
            h(
              'label',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('span', { style: styles.muted }, 'L2 触发分 / L3 触发分'),
              h(
                'div',
                { style: { display: 'flex', gap: '6px' } },
                h('input', {
                  type: 'number',
                  style: { ...styles.input, width: '75px' },
                  defaultValue: String(detector.escalateToL2Score ?? 65),
                  key: 'l2:' + String(detector.escalateToL2Score),
                  onBlur: (e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      void savePatch({ detector: { ...detector, escalateToL2Score: n } });
                    }
                  },
                }),
                h('input', {
                  type: 'number',
                  style: { ...styles.input, width: '75px' },
                  defaultValue: String(detector.escalateToL3Score ?? 135),
                  key: 'l3:' + String(detector.escalateToL3Score),
                  onBlur: (e) => {
                    const n = Number(e.target.value);
                    if (Number.isFinite(n)) {
                      void savePatch({ detector: { ...detector, escalateToL3Score: n } });
                    }
                  },
                }),
                h(
                  'label',
                  { style: { display: 'flex', alignItems: 'center', gap: '4px', fontSize: '12px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: detector.enableL3 !== false,
                    onChange: (e) =>
                      void savePatch({ detector: { ...detector, enableL3: e.target.checked } }),
                  }),
                  'L3',
                ),
              ),
            ),
          ),
          // Active sessions
          runtime &&
            runtime.activeSessions &&
            runtime.activeSessions.length > 0 &&
            h(
              'div',
              { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
              h('strong', { style: { fontSize: '12px' } }, '活跃会话监控'),
              runtime.activeSessions.map((s) =>
                h(
                  'div',
                  { key: s.sessionId, style: styles.row },
                  h(
                    'span',
                    { style: styles.muted },
                    s.sessionId.slice(0, 14) +
                      ' | ' +
                      (s.lockedTier ? s.lockedTier + '(锁)' : s.currentTier) +
                      ' | score=' +
                      s.thrashScore +
                      ' | steps=' +
                      s.topLevelSteps,
                  ),
                  h(
                    'div',
                    { style: { display: 'flex', gap: '4px' } },
                    ['L1', 'L2', 'L3'].map((t) =>
                      h(
                        'button',
                        {
                          key: t,
                          style: styles.btn,
                          onClick: () =>
                            void runAction({
                              action: 'lock_session_tier',
                              sessionId: s.sessionId,
                              tier: t,
                            }),
                        },
                        '锁' + t,
                      ),
                    ),
                    s.lockedTier &&
                      h(
                        'button',
                        {
                          style: styles.btn,
                          onClick: () =>
                            void runAction({
                              action: 'unlock_session_tier',
                              sessionId: s.sessionId,
                            }),
                        },
                        '解锁',
                      ),
                  ),
                ),
              ),
            ),
          // Recent 10 audit logs
          h(
            'div',
            { style: { display: 'flex', flexDirection: 'column', gap: '4px' } },
            h('strong', { style: { fontSize: '12px' } }, '最近决策审计日志 (Top 10)'),
            !(runtime && runtime.auditLogs && runtime.auditLogs.length > 0)
              ? h('div', { style: styles.muted }, '暂无路由/升档记录')
              : runtime.auditLogs.slice(0, 10).map((item, idx) =>
                  h(
                    'div',
                    {
                      key: idx,
                      style: {
                        padding: '6px 8px',
                        borderRadius: '6px',
                        background: 'rgba(128, 128, 128, 0.08)',
                        fontSize: '12px',
                      },
                    },
                    h(
                      'div',
                      { style: styles.row },
                      h('strong', null, '[' + formatTime(item.atMs) + '] ' + item.message),
                      item.score !== undefined && h('span', { style: styles.badge('amber') }, 'score=' + item.score),
                    ),
                    item.reasons &&
                      item.reasons.length > 0 &&
                      h('div', { style: styles.muted }, '依据: ' + item.reasons.join(' ; ')),
                  ),
                ),
          ),
        ),
      );
    }

    return {
      name: NS,
      inject: ['slots', 'locale', 'remote', 'remote.settings', 'remote.session'],
      apply(ctx) {
        const remote = ctx.get('remote');
        ctx.effect(() =>
          ctx.slots.inject('settings.section', () =>
            ctx.slots.register(
              {
                name: 'settings.section',
                id: 'objective-router',
                order: 35,
                label: () => '客观智能路由',
                inject: () => ({ remote }),
              },
              SettingsPage,
            ),
          ),
        );
      },
    };
  },
});
