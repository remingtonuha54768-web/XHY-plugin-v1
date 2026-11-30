/**
 * XHY Admin Tools — DeepSeek Harness Web Client Half (Task Console & Tool Cards).
 *
 * Hand-written lazy-CJS ModuleLoader bundle (`window.__ModuleLoader__.load`):
 * zero build step, zero dependency beyond the `react` already provided by the DSH web shell.
 *
 * Contributes:
 *   1. `settings.section` (id: `xhy-admin`) — interactive 4-tab Task Console:
 *      - Overview & Sessions (framework health, 11 domains / 202 ops, redacted DPAPI sessions, legacy CLI freeze)
 *      - Domains & Operations Browser (filter by read/write + search + live Input/Output JSON Schema inspector)
 *      - Task Submit (session selector, JSON input editor, readonly lock, explicit write confirmation `--submit`)
 *      - Tasks & Receipts Monitor (SSE live push, `businessWriteAccepted` danger banner, cancel & verification-only reconcile)
 *   2. `tool.call.toolview` (keyed: `xhy_task_submit`, `xhy_task_status`) — structured chat cards
 *      with safe fallback when metadata is absent or malformed.
 */
window.__ModuleLoader__.load({
  id: 'shanghuiyi-admin-tools',
  factory: require => {
    const module = { exports: {} };
    const exports = module.exports;
    const React = require('react');
    const { createElement: h, Fragment, useState, useEffect, useMemo, useCallback } = React;

    const API_BASE = '/api/xhy-admin';
    const inject = ['slots'];

    async function apiGet(route) {
      const res = await fetch(API_BASE + route, { credentials: 'same-origin' });
      const data = await res.json().catch(() => ({ ok: false, error: '非 JSON 响应' }));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      return data;
    }

    async function apiPost(route, body) {
      const res = await fetch(API_BASE + route, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      const data = await res.json().catch(() => ({ ok: false, error: '非 JSON 响应' }));
      if (!res.ok || data?.ok === false) {
        throw new Error(data?.error || `HTTP ${res.status}`);
      }
      return data;
    }

    const STATUS_COLORS = {
      completed: '#16a34a',
      running: '#2563eb',
      accepted: '#2563eb',
      prepared: '#64748b',
      failed: '#dc2626',
      needsReview: '#d97706',
      approvalRequired: '#d97706',
      cancelled: '#6b7280',
      preview: '#7c3aed',
    };

    const STATUS_LABELS = {
      completed: '已完成',
      running: '执行中',
      accepted: '已接受',
      prepared: '已准备',
      failed: '失败',
      needsReview: '待人工核验',
      approvalRequired: '需用户授权',
      cancelled: '已取消',
      cancelling: '等待子任务结束',
      interrupted: '执行中断',
      partial_failed: '部分失败',
      preview: '预览未提交',
    };

    function badgeStyle(color) {
      return {
        display: 'inline-block',
        padding: '2px 8px',
        borderRadius: '999px',
        fontSize: '11px',
        fontWeight: 600,
        color: '#fff',
        background: color || '#64748b',
        lineHeight: '16px',
      };
    }

    const styles = {
      root: {
        fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
        color: 'var(--dsh-fg, var(--fg, #111827))',
        padding: '16px',
        maxWidth: '1120px',
      },
      header: {
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '12px',
        marginBottom: '16px',
        paddingBottom: '12px',
        borderBottom: '1px solid var(--dsh-border, rgba(128,128,128,0.22))',
      },
      tabs: { display: 'flex', gap: '6px', flexWrap: 'wrap' },
      tab: active => ({
        padding: '6px 12px',
        borderRadius: '8px',
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.28))',
        background: active ? 'var(--dsh-accent, #2563eb)' : 'transparent',
        color: active ? '#fff' : 'inherit',
        cursor: 'pointer',
        fontSize: '13px',
        fontWeight: active ? 600 : 400,
      }),
      card: {
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.22))',
        borderRadius: '10px',
        padding: '14px',
        marginBottom: '12px',
        background: 'var(--dsh-surface, rgba(128,128,128,0.04))',
      },
      grid: {
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
        gap: '10px',
        marginBottom: '12px',
      },
      statNum: { fontSize: '22px', fontWeight: 700, marginTop: '4px' },
      muted: { fontSize: '12px', opacity: 0.72 },
      btn: (primary = false, danger = false) => ({
        padding: '6px 12px',
        borderRadius: '6px',
        border: '1px solid ' + (danger ? '#dc2626' : primary ? '#2563eb' : 'rgba(128,128,128,0.35)'),
        background: danger ? '#dc2626' : primary ? '#2563eb' : 'transparent',
        color: primary || danger ? '#fff' : 'inherit',
        cursor: 'pointer',
        fontSize: '12px',
        fontWeight: 500,
      }),
      input: {
        padding: '6px 10px',
        borderRadius: '6px',
        border: '1px solid var(--dsh-border, rgba(128,128,128,0.35))',
        background: 'var(--dsh-input-bg, transparent)',
        color: 'inherit',
        fontSize: '13px',
      },
      pre: {
        margin: '8px 0 0',
        padding: '10px',
        borderRadius: '6px',
        background: 'rgba(0,0,0,0.06)',
        fontSize: '12px',
        overflowX: 'auto',
        maxHeight: '320px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
      },
      warnBanner: {
        padding: '10px 12px',
        borderRadius: '8px',
        background: 'rgba(217, 119, 6, 0.14)',
        border: '1px solid #d97706',
        color: '#b45309',
        fontSize: '13px',
        marginTop: '8px',
      },
    };

    function buildStarterInput(schema, session) {
      const base = {};
      const props = schema?.properties || {};
      if (props.schemaVersion?.const !== undefined) base.schemaVersion = props.schemaVersion.const;
      if (props.target) {
        base.target = {
          shId: session?.shId || '225',
          ...(props.target.properties?.branchId ? { branchId: session?.branchId || '0' } : {}),
        };
      }
      if (props.identity) {
        base.identity = {
          ...(props.identity.properties?.branchId ? { branchId: session?.branchId || '0' } : {}),
          ...(props.identity.properties?.adminId && session?.adminId ? { adminId: session.adminId } : {}),
        };
      }
      if (props.args) base.args = {};
      return base;
    }

    function TaskConsole() {
      const [tab, setTab] = useState('overview');
      const [overview, setOverview] = useState(null);
      const [overviewErr, setOverviewErr] = useState('');
      const [selectedDomain, setSelectedDomain] = useState('article');
      const [opsData, setOpsData] = useState(null);
      const [opFilter, setOpFilter] = useState('all');
      const [opSearch, setOpSearch] = useState('');
      const [schemaDetail, setSchemaDetail] = useState(null);

      // Submit tab state
      const [subDomain, setSubDomain] = useState('article');
      const [subOp, setSubOp] = useState('categories');
      const [subOpMeta, setSubOpMeta] = useState(null);
      const [subSessionIdx, setSubSessionIdx] = useState(0);
      const [subInputText, setSubInputText] = useState('{\n  "target": { "shId": "225", "branchId": "0" },\n  "identity": { "adminId": "" }\n}');
      const [subReadonly, setSubReadonly] = useState(true);
      const [subConfirmWrite, setSubConfirmWrite] = useState(false);
      const [submitting, setSubmitting] = useState(false);
      const [submitResult, setSubmitResult] = useState(null);
      const [submitErr, setSubmitErr] = useState('');

      // Tasks tab state
      const [tasks, setTasks] = useState([]);
      const [selectedTask, setSelectedTask] = useState(null);
      const [tasksErr, setTasksErr] = useState('');
      const [sseStatus, setSseStatus] = useState('connecting');
      const [apiKeyword, setApiKeyword] = useState('');
      const [apiResults, setApiResults] = useState(null);
      const [apiError, setApiError] = useState('');
      const [batchId, setBatchId] = useState('');
      const [batchResult, setBatchResult] = useState(null);
      const [batchError, setBatchError] = useState('');
      const [batchPending, setBatchPending] = useState(false);

      const loadOverview = useCallback(async () => {
        try {
          setOverviewErr('');
          const data = await apiGet('/overview');
          setOverview(data);
        } catch (err) {
          setOverviewErr(String(err?.message ?? err));
        }
      }, []);

      const loadTasks = useCallback(async () => {
        try {
          setTasksErr('');
          const data = await apiGet('/tasks?limit=50&refresh=1');
          setTasks(data.tasks || []);
        } catch (err) {
          setTasksErr(String(err?.message ?? err));
        }
      }, []);

      useEffect(() => {
        void loadOverview();
        void loadTasks();
      }, [loadOverview, loadTasks]);

      // Live SSE push from host `/api/xhy-admin/events`
      useEffect(() => {
        if (typeof EventSource !== 'function') return undefined;
        let es;
        let refresh;
        try {
          es = new EventSource(API_BASE + '/events', { withCredentials: true });
          es.addEventListener('ready', () => setSseStatus('connected'));
          es.addEventListener('update', event => {
            if (JSON.parse(event.data).type === 'batch.updated' || refresh) return;
            refresh = setTimeout(() => { refresh = undefined; void loadTasks(); }, 400);
          });
          es.onerror = () => setSseStatus('reconnecting');
        } catch {
          setSseStatus('offline');
        }
        return () => { clearTimeout(refresh); es?.close(); };
      }, [loadTasks]);

      useEffect(() => {
        if (tab !== 'domains') return;
        const params = new URLSearchParams();
        if (opFilter !== 'all') params.set('effect', opFilter);
        if (opSearch.trim()) params.set('q', opSearch.trim());
        void apiGet(`/domains/${encodeURIComponent(selectedDomain)}/ops?${params.toString()}`)
          .then(setOpsData)
          .catch(() => setOpsData(null));
      }, [tab, selectedDomain, opFilter, opSearch]);

      const openInSubmit = useCallback(async (domain, opId) => {
        setSubDomain(domain);
        setSubOp(opId);
        setSubConfirmWrite(false);
        setSubmitResult(null);
        setSubmitErr('');
        try {
          const detail = await apiGet(`/domains/${encodeURIComponent(domain)}/ops/${encodeURIComponent(opId)}/schema`);
          setSubOpMeta(detail.operation);
          setSubReadonly(detail.operation.mode !== 'write');
          const sessions = overview?.sessions?.sessions || [];
          const active = sessions[subSessionIdx] || sessions.find(s => s.active) || sessions[0];
          setSubInputText(JSON.stringify(buildStarterInput(detail.inputSchema, active), null, 2));
        } catch (err) {
          setSubmitErr(String(err?.message ?? err));
        }
        setTab('submit');
      }, [overview, subSessionIdx]);

      const handleSubmit = async () => {
        setSubmitting(true);
        setSubmitErr('');
        setSubmitResult(null);
        try {
          const parsedInput = JSON.parse(subInputText);
          const res = await apiPost('/tasks/submit', {
            domain: subDomain,
            operation: subOp,
            input: parsedInput,
            readonly: subReadonly,
            submit: subConfirmWrite,
            waitMs: 3000,
          });
          setSubmitResult(res);
          void loadTasks();
        } catch (err) {
          setSubmitErr(String(err?.message ?? err));
        } finally {
          setSubmitting(false);
        }
      };

      const inspectTask = async taskId => {
        try {
          const res = await apiGet(`/tasks/${encodeURIComponent(taskId)}`);
          setSelectedTask(res.task);
        } catch (err) {
          setTasksErr(String(err?.message ?? err));
        }
      };

      const runTaskAction = async (taskId, action) => {
        try {
          await apiPost(`/tasks/${encodeURIComponent(taskId)}/${action}`, {});
          await loadTasks();
          await inspectTask(taskId);
        } catch (err) {
          setTasksErr(String(err?.message ?? err));
        }
      };

      const searchApis = async (offset = 0, keyword = apiKeyword) => {
        setApiError('');
        try {
          const params = new URLSearchParams({ keyword, offset: String(offset), limit: '20' });
          const data = await apiGet('/api-search?' + params);
          setApiResults({ ...data, offset, keyword });
        } catch (error) {
          setApiError(String(error?.message ?? error));
        }
      };

      const inspectBatch = async (action = 'status', offset = 0, id = batchId.trim()) => {
        if (!id || batchPending) return;
        setBatchPending(true);
        setBatchError('');
        const endpoint = '/batches/' + encodeURIComponent(id);
        const page = '?offset=' + offset + '&limit=20';
        try {
          const data = action === 'cancel' ? await apiPost(endpoint + '/cancel' + page, {}) : await apiGet(endpoint + page);
          setBatchResult({ ...data.batch, offset });
        } catch (error) {
          setBatchError(String(error?.message ?? error));
        } finally {
          setBatchPending(false);
        }
      };

      const sessions = overview?.sessions?.sessions || [];

      return h('div', { style: styles.root },
        h('div', { style: styles.header },
          h('div', null,
            h('div', { style: { fontSize: '18px', fontWeight: 700 } }, '协会易（XHY）原生域插件工作台'),
            h('div', { style: styles.muted },
              `DeepSeek Harness 原生适配壳 · SSE: ${sseStatus}` +
              (overview?.framework ? ` · ${overview.framework.name}@${overview.framework.version}` : '')
            )
          ),
          h('div', { style: styles.tabs },
            [
              ['overview', '总览与会话'],
              ['domains', '域与操作'],
              ['api-search', '接口搜索'],
              ['submit', '提交任务'],
              ['tasks', `任务监控 (${tasks.length})`],
              ['batches', '只读批次'],
            ].map(([id, label]) =>
              h('button', { key: id, type: 'button', style: styles.tab(tab === id), onClick: () => setTab(id) }, label)
            )
          )
        ),

        overviewErr && h('div', { style: styles.warnBanner }, '无法连接宿主接口 /api/xhy-admin：', overviewErr),

        // ── TAB 1: Overview & Sessions ──
        tab === 'overview' && overview && h(Fragment, null,
          h('div', { style: styles.grid },
            h('div', { style: styles.card },
              h('div', { style: styles.muted }, '业务域 / 操作总数'),
              h('div', { style: styles.statNum }, `${overview.totals.domains} 域 / ${overview.totals.operations} 项`),
              h('div', { style: styles.muted }, `只读 ${overview.totals.reads} · 写入 ${overview.totals.writes}`)
            ),
            h('div', { style: styles.card },
              h('div', { style: styles.muted }, '@xhy/framework 宿主状态'),
              h('div', { style: styles.statNum }, overview.framework.executionReady ? '可执行任务' : '执行环境待就绪'),
              h('div', { style: styles.muted }, `宿主 ${overview.framework.hostNodeVersion} · 框架 ${overview.framework.frameworkNodeVersion ?? '未就绪'} · ${overview.framework.platform}`),
              ...(overview.framework.issues ?? []).map(issue => h('div', { style: styles.muted, key: issue.code }, issue.message))
            ),
            h('div', { style: styles.card },
              h('div', { style: styles.muted }, '本机协会会话 / 超管凭据'),
              h('div', { style: styles.statNum }, `${sessions.length} 个会话`),
              h('div', { style: styles.muted },
                `超管: ${overview.sessions.superCredentialPresent ? '已配置' : '未配置'} · SSL口令DPAPI: ${overview.sessions.deployPasswordFilePresent ? '已配置' : '未配置'}`
              )
            ),
            overview.legacyFreeze && h('div', { style: styles.card },
              h('div', { style: styles.muted }, '旧版根 CLI 兼容层'),
              h('div', { style: styles.statNum }, '已冻结'),
              h('div', { style: styles.muted }, `冻结 ${overview.legacyFreeze.frozenLegacyCliCount} CLI + ${overview.legacyFreeze.frozenLegacyHelperCount} 辅助`)
            )
          ),
          h('div', { style: styles.card },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' } },
              h('strong', null, '本机协会会话清单（仅元数据，不含令牌）'),
              h('button', { type: 'button', style: styles.btn(), onClick: loadOverview }, '刷新')
            ),
            sessions.length === 0
              ? h('div', { style: styles.muted }, '未检测到已缓存的普通协会会话；请在终端运行 node shy-api.cjs login。')
              : h('table', { style: { width: '100%', borderCollapse: 'collapse', fontSize: '13px' } },
                h('thead', null,
                  h('tr', { style: { textAlign: 'left', borderBottom: '1px solid rgba(128,128,128,0.25)' } },
                    ['协会 ID (shId)', '分会 (branchId)', '管理员 ID', '协会名称', '状态'].map(t =>
                      h('th', { key: t, style: { padding: '6px 8px' } }, t)
                    )
                  )
                ),
                h('tbody', null,
                  sessions.map(s =>
                    h('tr', { key: `${s.shId}-${s.branchId}-${s.adminId}`, style: { borderBottom: '1px solid rgba(128,128,128,0.12)' } },
                      h('td', { style: { padding: '6px 8px', fontFamily: 'monospace' } }, s.shId),
                      h('td', { style: { padding: '6px 8px', fontFamily: 'monospace' } }, s.branchId),
                      h('td', { style: { padding: '6px 8px', fontFamily: 'monospace' } }, s.adminId),
                      h('td', { style: { padding: '6px 8px' } }, s.chamberName || '-'),
                      h('td', { style: { padding: '6px 8px' } },
                        h('span', { style: badgeStyle(s.expired ? '#dc2626' : s.active ? '#16a34a' : '#64748b') },
                          s.expired ? '已过期' : s.active ? '当前活跃' : '可用'
                        )
                      )
                    )
                  )
                )
              )
          )
        ),

        // ── TAB 2: Domains & Operations Browser ──
        tab === 'domains' && overview && h('div', { style: { display: 'grid', gridTemplateColumns: '220px 1fr', gap: '12px' } },
          h('div', { style: styles.card },
            h('strong', { style: { display: 'block', marginBottom: '8px' } }, '11 个标准业务域'),
            overview.domains.map(d =>
              h('div', {
                key: d.id,
                onClick: () => { setSelectedDomain(d.id); setSchemaDetail(null); },
                style: {
                  padding: '8px 10px',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  marginBottom: '4px',
                  background: selectedDomain === d.id ? 'rgba(37,99,235,0.14)' : 'transparent',
                  fontWeight: selectedDomain === d.id ? 600 : 400,
                  fontSize: '13px',
                },
              },
                h('div', null, `${d.id} `, h('span', { style: styles.muted }, `v${d.version}`)),
                h('div', { style: styles.muted }, `读 ${d.reads} / 写 ${d.writes} · ${d.runtime}`)
              )
            )
          ),
          h('div', null,
            h('div', { style: styles.card },
              h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '10px', alignItems: 'center' } },
                h('strong', null, `${selectedDomain} 操作列表`),
                h('select', { style: styles.input, value: opFilter, onChange: e => setOpFilter(e.target.value) },
                  h('option', { value: 'all' }, '全部读写'),
                  h('option', { value: 'read' }, '仅只读 (READ)'),
                  h('option', { value: 'write' }, '仅写入 (WRITE)')
                ),
                h('input', {
                  style: { ...styles.input, flex: '1 1 180px' },
                  placeholder: '按操作 ID / 分组 / 摘要筛选...',
                  value: opSearch,
                  onChange: e => setOpSearch(e.target.value),
                })
              ),
              opsData && h('div', { style: { maxHeight: '360px', overflowY: 'auto' } },
                opsData.operations.map(op =>
                  h('div', {
                    key: op.id,
                    style: {
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '8px 6px',
                      borderBottom: '1px solid rgba(128,128,128,0.14)',
                    },
                  },
                    h('div', null,
                      h('div', { style: { fontSize: '13px', fontWeight: 600 } },
                        h('span', { style: { ...badgeStyle(op.mode === 'write' ? '#d97706' : '#0284c7'), marginRight: '6px' } }, op.mode.toUpperCase()),
                        op.id,
                        h('span', { style: { ...styles.muted, marginLeft: '6px' } }, `[${op.identityType}]`)
                      ),
                      h('div', { style: styles.muted }, op.summary)
                    ),
                    h('div', { style: { display: 'flex', gap: '6px', flexShrink: 0 } },
                      h('button', {
                        type: 'button',
                        style: styles.btn(),
                        onClick: () => void apiGet(`/domains/${encodeURIComponent(selectedDomain)}/ops/${encodeURIComponent(op.id)}/schema`).then(setSchemaDetail),
                      }, 'Schema'),
                      h('button', {
                        type: 'button',
                        style: styles.btn(true),
                        onClick: () => void openInSubmit(selectedDomain, op.id),
                      }, '去提交')
                    )
                  )
                )
              )
            ),
            schemaDetail && h('div', { style: styles.card },
              h('strong', null, `Schema：${schemaDetail.domain}.${schemaDetail.operation.id}`),
              h('pre', { style: styles.pre }, JSON.stringify({
                operation: schemaDetail.operation,
                inputSchema: schemaDetail.inputSchema,
                outputSchema: schemaDetail.outputSchema,
              }, null, 2))
            )
          )
        ),

        // ── TAB 3: Submit Task ──
        tab === 'submit' && h('div', { style: styles.card },
          h('div', { style: { display: 'flex', gap: '10px', flexWrap: 'wrap', marginBottom: '10px', alignItems: 'center' } },
            h('label', null, '域：',
              h('input', { style: { ...styles.input, width: '130px', marginLeft: '4px' }, value: subDomain, onChange: e => setSubDomain(e.target.value) })
            ),
            h('label', null, '操作：',
              h('input', { style: { ...styles.input, width: '210px', marginLeft: '4px' }, value: subOp, onChange: e => setSubOp(e.target.value) })
            ),
            sessions.length > 0 && h('label', null, '快捷填充会话：',
              h('select', {
                style: { ...styles.input, marginLeft: '4px' },
                value: subSessionIdx,
                onChange: e => setSubSessionIdx(Number(e.target.value)),
              },
                sessions.map((s, idx) => h('option', { key: idx, value: idx }, `${s.shId}/${s.branchId} ${s.chamberName || ''}`))
              )
            ),
            h('button', { type: 'button', style: styles.btn(), onClick: () => void openInSubmit(subDomain, subOp) }, '加载模板')
          ),
          subOpMeta && h('div', { style: { ...styles.muted, marginBottom: '8px' } },
            `摘要：${subOpMeta.summary} · 效果：${subOpMeta.effect} · 身份：${subOpMeta.identityType}`
          ),
          h('textarea', {
            value: subInputText,
            onChange: e => setSubInputText(e.target.value),
            rows: 12,
            style: { ...styles.input, width: '100%', fontFamily: 'monospace', boxSizing: 'border-box', marginBottom: '10px' },
          }),
          h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' } },
            h('label', { style: { fontSize: '13px', cursor: 'pointer' } },
              h('input', { type: 'checkbox', checked: subReadonly, onChange: e => setSubReadonly(e.target.checked), style: { marginRight: '6px' } }),
              '锁定只读 Profile（allowEffects=["externalRead"]，框架层硬拦截写操作）'
            ),
            h('label', { style: { fontSize: '13px', cursor: 'pointer', color: subConfirmWrite ? '#dc2626' : 'inherit' } },
              h('input', { type: 'checkbox', checked: subConfirmWrite, onChange: e => setSubConfirmWrite(e.target.checked), style: { marginRight: '6px' } }),
              '显式确认真实写入（--submit）'
            ),
            h('button', {
              type: 'button',
              disabled: submitting,
              style: styles.btn(true, subConfirmWrite && !subReadonly),
              onClick: () => void handleSubmit(),
            }, submitting ? '提交中...' : '提交至 @xhy/framework')
          ),
          submitErr && h('div', { style: styles.warnBanner }, submitErr),
          submitResult?.task?.output?.status === 'needsReview' && h('div', { style: styles.warnBanner }, '平台受理后仍有订单需核对，请查看逐单结果。'),
          submitResult && h('pre', { style: styles.pre }, JSON.stringify(submitResult, null, 2))
        ),

        tab === 'api-search' && h('div', { style: styles.card },
          h('form', { onSubmit: event => { event.preventDefault(); void searchApis(); }, style: { display: 'flex', gap: '8px' } },
            h('input', { style: styles.input, 'aria-label': '接口关键词', placeholder: '接口路径、名称或参数', maxLength: 200,
              value: apiKeyword, onChange: event => setApiKeyword(event.target.value) }),
            h('button', { type: 'submit', style: styles.btn(true) }, '搜索')
          ),
          apiError && h('div', { style: styles.warnBanner }, apiError),
          apiResults && h(Fragment, null,
            h('p', { style: styles.muted }, `快照 ${apiResults.frontendVersion} · ${apiResults.totalMatched} 条匹配`),
            h('p', { style: styles.muted }, apiResults.note),
            apiResults.items.map((item, index) => h('div', { key: index, style: { margin: '8px 0' } },
              h('strong', null, `${item.method} ${item.path}`),
              h('div', { style: styles.muted }, [item.service, item.encoding, item.pathKind, item.contractStatus].filter(Boolean).join(' · ')),
              item.domainOpRefs.length > 0 && h('div', { style: styles.muted }, item.domainOpRefs.join(' · ')),
              item.verifiedReadPilot && h('div', { style: styles.muted }, `xhy_verified_read · ${item.verifiedReadPilot.contractId}`)
            )),
            apiResults.offset > 0 && h('button', { type: 'button', style: styles.btn(), onClick: () => void searchApis(apiResults.offset - 20, apiResults.keyword) }, '上一页'),
            apiResults.truncated && h('button', { type: 'button', style: styles.btn(), onClick: () => void searchApis(apiResults.offset + 20, apiResults.keyword) }, '下一页')
          )
        ),

        tab === 'batches' && h('div', { style: styles.card },
          h('form', { onSubmit: event => { event.preventDefault(); void inspectBatch(); }, style: { display: 'flex', gap: '8px' } },
            h('input', { style: { ...styles.input, minWidth: '260px' }, 'aria-label': '只读批次 ID', placeholder: 'xhy_task_batch_read 返回的批次 ID',
              value: batchId, onChange: event => setBatchId(event.target.value) }),
            h('button', { type: 'submit', disabled: batchPending, style: styles.btn(true) }, '查询批次')
          ),
          batchError && h('div', { style: styles.warnBanner }, batchError),
          batchResult && h(Fragment, null,
            h('p', null, `${batchResult.domain}.${batchResult.operation} · ${STATUS_LABELS[batchResult.status] || batchResult.status}`),
            h('p', { style: styles.muted }, batchResult.batchId),
            batchResult.nextAction && h('button', { type: 'button', style: styles.btn(false, true), disabled: batchPending || batchResult.cancelRequested,
              onClick: () => void inspectBatch('cancel', batchResult.offset, batchResult.batchId) }, batchResult.cancelRequested ? '已请求取消' : '取消此批次'),
            h('pre', { style: styles.pre }, JSON.stringify(batchResult, null, 2)),
            batchResult.offset > 0 && h('button', { type: 'button', style: styles.btn(), disabled: batchPending,
              onClick: () => void inspectBatch('status', batchResult.offset - 20, batchResult.batchId) }, '上一页'),
            batchResult.offset + batchResult.items.length < batchResult.counts.total && h('button', { type: 'button', style: styles.btn(), disabled: batchPending,
              onClick: () => void inspectBatch('status', batchResult.offset + 20, batchResult.batchId) }, '下一页')
          )
        ),

        // ── TAB 4: Tasks & Receipts Monitor ──
        tab === 'tasks' && h(Fragment, null,
          tasksErr && h('div', { style: styles.warnBanner }, tasksErr),
          h('div', { style: styles.card },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' } },
              h('strong', null, `隔离任务与写入回执（共 ${tasks.length} 条）`),
              h('button', { type: 'button', style: styles.btn(), onClick: loadTasks }, '刷新状态')
            ),
            tasks.length === 0
              ? h('div', { style: styles.muted }, '暂无已提交任务。通过对话工具 xhy_task_submit 或「提交任务」页发起的任务都会实时显示在这里。')
              : tasks.map(t =>
                h('div', {
                  key: t.taskId,
                  style: {
                    padding: '10px',
                    borderRadius: '8px',
                    border: '1px solid rgba(128,128,128,0.2)',
                    marginBottom: '8px',
                    background: selectedTask?.taskId === t.taskId ? 'rgba(37,99,235,0.08)' : 'transparent',
                  },
                },
                  h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' } },
                    h('div', null,
                      h('span', { style: { ...badgeStyle(STATUS_COLORS[t.status]), marginRight: '8px' } }, STATUS_LABELS[t.status] || t.status),
                      h('strong', null, `${t.domain}.${t.operation}`),
                      h('span', { style: { ...styles.muted, marginLeft: '8px', fontFamily: 'monospace' } }, t.taskId)
                    ),
                    h('div', { style: { display: 'flex', gap: '6px' } },
                      h('button', { type: 'button', style: styles.btn(), onClick: () => void inspectTask(t.taskId) }, '详情/回执'),
                      ['running', 'accepted'].includes(t.status) && h('button', { type: 'button', style: styles.btn(false, true), onClick: () => void runTaskAction(t.taskId, 'cancel') }, '取消'),
                      ['needsReview', 'failed', 'running'].includes(t.status) && h('button', { type: 'button', style: styles.btn(), onClick: () => void runTaskAction(t.taskId, 'reconcile') }, '只读核验 (reconcile)')
                    )
                  ),
                  t.businessWriteAccepted && h('div', { style: styles.warnBanner },
                    `警告：任务虽失败，但远端已有 ${t.acceptedWriteCount || 1} 笔写入被服务端接受（businessWriteAccepted=true）。请先查看详情中的 acceptedWrites，严禁盲目重试！`
                  )
                )
              )
          ),
          selectedTask && h('div', { style: styles.card },
            h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
              h('strong', null, `任务详情：${selectedTask.domain || ''}.${selectedTask.operation || ''} (${selectedTask.taskId})`),
              h('button', { type: 'button', style: styles.btn(), onClick: () => setSelectedTask(null) }, '收起')
            ),
            selectedTask.businessWriteAccepted && h('div', { style: styles.warnBanner },
              `已接受远端写入摘要（${selectedTask.acceptedWriteCount} 笔）：`,
              h('pre', { style: styles.pre }, JSON.stringify(selectedTask.acceptedWrites || [], null, 2))
            ),
            selectedTask.output?.status === 'needsReview' && h('div', { style: styles.warnBanner }, '平台受理后仍有订单需核对，请查看逐单结果。'),
            h('pre', { style: styles.pre }, JSON.stringify(selectedTask, null, 2))
          )
        )
      );
    }

    function XhyToolCard(props) {
      const meta = props?.block?.result?.meta ?? props?.result?.meta ?? props?.meta;
      if (!meta || typeof meta !== 'object' || !String(meta.kind || '').startsWith('xhy-task-')) {
        return null;
      }
      let status = meta.status || (meta.preview ? 'preview' : 'unknown');
      if (meta.invoiceNeedsReview) status = 'needsReview';
      if (meta.invoiceApprovalRequired) status = 'approvalRequired';
      const statusLabel = STATUS_LABELS[status] || status;
      return h('div', { style: { ...styles.card, margin: '6px 0', padding: '10px 12px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('span', { style: badgeStyle(STATUS_COLORS[status]) }, meta.preview && meta.taskId ? '只读预检 · ' + statusLabel : statusLabel),
          h('strong', { style: { fontSize: '13px' } }, `${meta.domain || 'xhy'}.${meta.operation || ''}`),
          meta.taskId && h('span', { style: { ...styles.muted, fontFamily: 'monospace' } }, meta.taskId)
        ),
        meta.businessWriteAccepted && h('div', { style: styles.warnBanner },
          `注意：远端已有 ${meta.acceptedWriteCount || 1} 笔写入被接受（businessWriteAccepted=true），禁止盲目重试。`
        ),
        meta.unresolvedEffects > 0 && h('div', { style: styles.warnBanner },
          `存在 ${meta.unresolvedEffects} 笔未决写回执（unresolvedEffects），请使用 xhy_task_status(action="reconcile") 只读核验。`
        ),
        meta.invoiceNeedsReview && h('div', { style: styles.warnBanner }, '开票结果待核对，请查看写入回执和逐单结果。'),
        meta.invoiceApprovalRequired && h('div', { style: styles.warnBanner }, '本批包含无需开票的订单。实际提交时，请在当前对话的授权卡片核对整批并授权。')
      );
    }

    function apply(ctx) {
      if (!ctx?.slots) return;
      ctx.slots.inject('settings.section', () =>
        ctx.slots.register({
          name: 'settings.section',
          id: 'xhy-admin',
          order: 36,
          label: () => '协会易工作台',
        }, props => h(TaskConsole, props))
      );
      for (const toolName of ['xhy_task_submit', 'xhy_task_status']) {
        ctx.slots.inject('tool.call.toolview', () =>
          ctx.slots.register({
            name: 'tool.call.toolview',
            key: toolName,
          }, props => h(XhyToolCard, props))
        );
      }
    }

    exports.name = 'xhy-admin';
    exports.inject = inject;
    exports.apply = apply;
    exports.__test = { TaskConsole, XhyToolCard, buildStarterInput, STATUS_LABELS };
    return module.exports;
  },
});
