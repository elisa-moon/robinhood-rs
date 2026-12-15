import RunControls from '@/components/RunControls';
import RunReportExport from '@/components/RunReportExport';
import RevisionIcon from '@/components/RevisionIcon';
import ExecutionTriggerLabel from '@/components/ExecutionTriggerLabel';
import { EMPTY_TEXT } from '@/components/utils/symbols';
import { ClockCircleOutlined, ExportOutlined, RedoOutlined } from '@ant-design/icons';
import { ProTable, type ProColumns } from '@ant-design/pro-components';
import { Link, useNavigate, useSearchParams } from '@umijs/max';
import { Button, Card, Flex, Grid, Input, Popover, Tooltip, Typography } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import RunPageResults from '@/components/RunPageResults';
import NoData from '@/components/Display/NoData';
import StatisticFilterTag, { ToolbarFilterTags } from '@/components/StatisticFilterTag';
import { ExecutionModeTag, ExecutionStatus, FileBytes, exceptionStates, isActiveRun, executionTime, operationStateLabel, runStateOptions } from '@/components/ExecutionStatus';
import { executionFilters, listRunPage, parseRunGroup, runGroupLabels, runDetailsPath, type RunFilters, type RunHistory } from '@/services/executions';
import { getPolicy, scopedPolicyDetailsPath } from '@/services/policies';
import './run-history-table.css';

/** 列筛选由服务端执行：把选中的状态/模式写回 URL，游标分页随之回到第 1 页。 */
type ColumnFilters = {
  state?: string;
  activationMode?: string;
  triggerSource?: RunFilters['triggerSource'];
};

function ResultMetric({ count, bytes }: { count: number; bytes: string | null }) {
  return <span className="rbh-run-list-metric"><span className="rbh-run-list-count">{count.toLocaleString('zh-CN')}</span>{' '}
    <small>个</small><span className="rbh-run-list-separator">/</span>
    <FileBytes value={bytes} unitClassName="rbh-run-list-unit" />
  </span>;
}

function stateEventAt(row: RunHistory) {
  if (row.state === 'queued') return undefined;
  if (row.state === 'running') return row.startedAt;
  if (row.stateEventAt) return row.stateEventAt;
  if (row.state === 'previewed') return row.startedAt;
  if (['finished', 'deferred', 'cancelled'].includes(row.state)) return row.finishedAt;
  return undefined;
}

const otherMigrationStates = ['submitting', 'submitted', 'unknown', 'failed', 'deferred'];

function MigrationSummary({ counts, isPoolMigration }: { counts: Record<string, number>; isPoolMigration?: boolean }) {
  const states = otherMigrationStates.filter(state => counts[state] > 0);
  if (!states.length) return null;

  const exceptionCount = exceptionStates.reduce((sum, state) => sum + (counts[state] ?? 0), 0);
  return (
    <span className="rbh-run-list-summary">
      <Popover trigger={['hover', 'focus']} placement="bottom" align={{ offset: [-20, 8] }}
        arrow={false} classNames={{ root: 'rbh-migration-popover' }} destroyOnHidden
        content={
          <table className="rbh-migration-summary">
            <thead><tr><th scope="col">其他汇总</th><th scope="col">文件数</th></tr></thead>
            <tbody>
              {states.map(state => (
                <tr key={state}>
                  <td><span aria-hidden data-state={state} />{operationStateLabel(state)}</td>
                  <td>{counts[state].toLocaleString('zh-CN')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        }>
        <Button type="text" size="small" className="rbh-run-list-more" data-exception={exceptionCount > 0}
          aria-label={isPoolMigration === false ? '查看其他操作指标' : '查看其他迁移指标'} icon={<span className="rbh-run-list-menu" aria-hidden />}
          onClick={event => event.stopPropagation()} />
      </Popover>
      {exceptionCount > 0 && (
        <span className="rbh-run-list-exception">异常 {exceptionCount.toLocaleString('zh-CN')}</span>
      )}
    </span>
  );
}

function MigrationResult({ run }: { run: RunHistory }) {
  if (run.activationMode === 'preview' || run.state === 'previewed') return EMPTY_TEXT;
  const results = run.operationResults;
  if (!results?.matchedCount) return <span className="rbh-run-list-placeholder">{run.isPoolMigration === false ? '未执行' : '未迁移'}</span>;
  return <Flex align="center" gap={6} wrap>
    <ResultMetric count={results.byState.completed ?? 0} bytes={results.completedLogicalBytes} />
    <MigrationSummary counts={results.byState} isPoolMigration={run.isPoolMigration} />
  </Flex>;
}

const runDetailUrl = (id: string, detailQuery: string) =>
  `${runDetailsPath(id)}${detailQuery ? `?${detailQuery}` : ''}`;

function PolicyRevisionLink({ row, compact, detailQuery }: { row: RunHistory; compact: boolean; detailQuery: string }) {
  const [tooltipOpen, setTooltipOpen] = useState(false);
  const [nameClipped, setNameClipped] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  useEffect(() => {
    if (!tooltipOpen && !previewOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setTooltipOpen(false);
        setPreviewOpen(false);
      }
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [tooltipOpen, previewOpen]);
  useEffect(() => {
    if (!compact || !nameClipped) setPreviewOpen(false);
  }, [compact, nameClipped]);

  const policyName = row.policyName ?? `策略 #${row.policyIdExact}`;
  const revision = `修订 ${row.revisionExact}`;
  const label = `${policyName} ${revision}`;
  return (
    <Flex gap={20} align="center" justify="space-between" style={{ width: '100%' }}>
      <div style={{ minWidth: 0 }}>
      <Tooltip title="查看记录详情" trigger={['hover', 'focus']} open={tooltipOpen} onOpenChange={setTooltipOpen}>
        <Link aria-label={`${label}，执行记录 #${row.idExact}`}
          style={{ display: 'inline-block', maxWidth: compact ? 72 : 228, overflowWrap: 'anywhere' }}
          to={runDetailUrl(row.idExact, detailQuery)}
        >
          {compact ? <>
            <Typography.Paragraph ellipsis={{ rows: 2, onEllipsis: setNameClipped }}
              style={{ marginBottom: 0, color: 'inherit', overflowWrap: 'anywhere' }}
            >{policyName}</Typography.Paragraph>
            <span style={{ display: 'block' }}><RevisionIcon /> {revision}</span>
          </> : <>{policyName}<span style={{ marginLeft: 8 }}><RevisionIcon /> {revision}</span></>}
        </Link>
      </Tooltip>
      {compact && nameClipped && (
        <div>
          <Popover trigger="click" placement="bottomLeft" open={previewOpen} onOpenChange={setPreviewOpen}
            content={<div style={{ maxWidth: 'min(260px, calc(100vw - 48px))', overflowWrap: 'anywhere' }}>{policyName}</div>}
          >
            <Button type="link" size="small" style={{ paddingInline: 0 }}
              aria-label="查看策略全名" aria-expanded={previewOpen}
            >全名</Button>
          </Popover>
        </div>
      )}
      </div>
      <Tooltip title="跳转查看策略详情" trigger={['hover', 'focus']}>
        <Link to={scopedPolicyDetailsPath(row.policyIdExact, row.revisionExact)} aria-label={`跳转查看策略详情，${label}`} style={{ flexShrink: 0 }}><ExportOutlined /></Link>
      </Tooltip>
    </Flex>
  );
}

const columns = (detailQuery: string, active: ColumnFilters, compact: boolean, onControlled: () => void): ProColumns<RunHistory>[] => [
  { title: 'ID', width: compact ? 80 : 96,
    onCell: () => ({ style: { cursor: 'text' }, onClick: (event) => event.stopPropagation() }),
    render: (_, row) => (
      <span style={{ display: 'inline-block', maxWidth: '100%', overflowWrap: 'anywhere', fontVariantNumeric: 'tabular-nums' }}>
        {row.idExact}
      </span>
    ) },
  { title: '执行策略', width: compact ? 128 : 280, render: (_, row) => <PolicyRevisionLink row={row} compact={compact} detailQuery={detailQuery} /> },
  { title: '操作', key: 'controls', width: compact ? 128 : 150, className: 'rbh-run-list-actions',
    onCell: () => ({ style: { paddingLeft: compact ? 8 : 24 } }),
    onHeaderCell: () => ({ style: { paddingLeft: compact ? 8 : 24 } }), render: (_, row) => isActiveRun(row.state)
    ? <RunControls run={row} inline refresh={onControlled} /> : <RunReportExport id={row.idExact} /> },
  {
    title: '运行状态', key: 'state', width: 205,
    filters: runStateOptions.map(({ value, label }) => ({ text: label, value })),
    filteredValue: active.state ? [active.state] : null,
    onFilter: () => true,
    render: (_, row) => {
      const eventAt = stateEventAt(row);
      return <Flex vertical gap={4} align="start" className="rbh-run-list-state">
        <ExecutionStatus appearance="list" state={row.state} reason={row.reason} hasPendingOperations={row.hasPendingOperations}
          isPoolMigration={row.isPoolMigration} />
        {eventAt && <span className="rbh-run-list-event-time"><ClockCircleOutlined aria-hidden />
          <time dateTime={eventAt}>{executionTime(eventAt)}</time>
        </span>}
      </Flex>;
    },
  },
  {
    title: '触发方式', key: 'triggerSource', width: 125,
    filters: [{ text: '自动触发', value: 'scheduled' }, { text: '手动触发', value: 'manual' }],
    filterMultiple: false,
    filteredValue: active.triggerSource ? [active.triggerSource] : null,
    onFilter: () => true,
    render: (_, row) => <ExecutionTriggerLabel source={row.triggerSource} />,
  },
  {
    title: '执行模式', key: 'activationMode', width: 125,
    filters: [{ text: '只评估', value: 'preview' }, { text: '实际执行（含迁移）', value: 'enforced' }],
    filterMultiple: false,
    filteredValue: active.activationMode ? [active.activationMode] : null,
    // 本地不再删行：过滤条件交给后端，避免与游标分页的数据集不一致。
    onFilter: () => true,
    render: (_, row) => <ExecutionModeTag mode={row.activationMode} isPoolMigration={row.isPoolMigration} triggerStyle />,
  },
  { title: '评估结果', width: 200, render: (_, row) => row.candidateCount == null
    ? <span className="rbh-run-list-placeholder">{isActiveRun(row.state) ? '评估未结束' : '未完成评估'}</span>
    : <ResultMetric count={row.candidateCount} bytes={row.estimatedBytesExact} /> },
  { key: 'result', title: '迁移情况', width: 225, render: (_, row) => <MigrationResult run={row} /> },
];

function RunFilterForm({
  filter, policyId, apply, inline = false, refresh,
}: {
  filter: RunFilters;
  policyId?: string;
  apply: (filter: RunFilters) => void;
  /** 列表页：字段与查询/重置同排，去掉卡片内的纵向堆叠 */
  inline?: boolean;
  /** 列表页刷新入口：放在「查询」右侧，统计与列表一起刷新并回第 1 页。 */
  refresh?: () => void;
  onControlled?: () => void;
}) {
  const [values, setValues] = useState(filter);
  const hasFilter = (input: RunFilters) => Boolean(input.group || input.runId || input.state || input.activationMode || input.triggerSource || input.policyName ||
    (policyId === undefined && input.policyId));
  return (
    <form className={inline ? 'rbh-filter-form rbh-filter-inline' : 'rbh-filter-form'} onSubmit={(event) => {
      event.preventDefault();
      apply(values);
    }}>
      <div className="rbh-filter-grid">
        <label className="rbh-filter-item"><Input aria-label="策略名称或修订版本" value={values.policyName ?? ''} maxLength={255}
          placeholder="搜索策略名称或修订版本" allowClear
          onChange={(event) => setValues({ ...values, policyName: event.target.value })} /></label>
      </div>
      <div className="rbh-filter-actions">
        <Button type="primary" htmlType="submit">查询</Button>
        {refresh && (
          <Button
            className="rbh-table-refresh"
            aria-label="刷新"
            icon={<RedoOutlined aria-hidden />}
            onClick={refresh}
          />
        )}
        <Button disabled={!hasFilter(filter) && !hasFilter(values)}
          onClick={() => { setValues({}); apply({}); }}>重置筛选</Button>
      </div>
    </form>
  );
}

export default function RunHistoryTable({ policyId, variant = 'card', refreshKey, resetKey, refresh, onControlled }: {
  policyId?: string;
  /** card：详情页沿用卡片外壳；plain：列表页去卡片，筛选条与刷新同排 */
  variant?: 'card' | 'plain';
  /** 当前页补偿刷新信号：重读当前游标页，保留游标栈与页码（详情变更、关闭抽屉）。 */
  refreshKey?: number;
  /** 显式查询/工具栏刷新信号：清空游标栈回到第 1 页；card 变体不接受该信号。 */
  resetKey?: number;
  /** 列表页刷新入口：由 /runs 注入，渲染在「查询」右侧。 */
  refresh?: () => void;
  onControlled?: () => void;
}) {
  const [params, setParams] = useSearchParams();
  const screens = Grid.useBreakpoint();
  const navigate = useNavigate();
  const [controlRefreshKey, setControlRefreshKey] = useState(0);
  const [sequence, setSequence] = useState(0);
  const policy = policyId ?? params.get('policyId');
  const policyName = params.get('policyName');
  const [policyLabel, setPolicyLabel] = useState<{ id: string; name: string }>();
  useEffect(() => {
    if (variant !== 'plain' || !policy) return;
    const controller = new AbortController();
    getPolicy(policy, controller.signal).then(({ definition }) => {
      if (!controller.signal.aborted) setPolicyLabel({ id: policy, name: definition.metadata.name });
    }).catch(() => {
      // 名称读取失败时用执行记录里的名称或策略 ID 回显，筛选仍可清除。
    });
    return () => controller.abort();
  }, [policy, variant]);
  const runId = params.get('runId');
  const group = parseRunGroup(params.get('runGroup'));
  const state = params.get('runState');
  const requestedMode = params.get('activationMode');
  const activationMode = requestedMode === 'preview' || requestedMode === 'enforced' ? requestedMode : null;
  const requestedTrigger = params.get('triggerSource');
  const triggerSource = requestedTrigger === 'scheduled' || requestedTrigger === 'manual' ? requestedTrigger : undefined;
  const filter = useMemo<RunFilters>(() => ({
    group, policyId: policy ?? undefined, policyName: policyName ?? undefined,
    runId: runId ?? undefined, state: state ?? undefined, activationMode: activationMode ?? undefined, triggerSource,
  }), [policy, policyName, runId, state, activationMode, triggerSource, group]);
  const load = useCallback((page: number, signal: AbortSignal, paginationToken?: string) => listRunPage(filter, page, signal, paginationToken), [filter]);
  const filterKey = JSON.stringify(filter);
  // 运行详情的链接带上当前列表筛选，关闭抽屉回到 /runs 后列表保持同一筛选（如 policyId）。
  const detailQuery = useMemo(() => {
    const next = new URLSearchParams();
    if (policy) next.set('policyId', policy);
    if (policyName) next.set('policyName', policyName);
    if (runId) next.set('runId', runId);
    if (group) next.set('runGroup', group);
    if (state) next.set('runState', state);
    if (activationMode) next.set('activationMode', activationMode);
    if (triggerSource) next.set('triggerSource', triggerSource);
    return next.toString();
  }, [policy, policyName, runId, state, activationMode, triggerSource, group]);
  const tableColumns = columns(detailQuery, {
    state: filter.state,
    activationMode: filter.activationMode,
    triggerSource: filter.triggerSource,
  }, screens.xs === true, () => { setControlRefreshKey(value => value + 1); onControlled?.(); });
  const tableWidth = tableColumns.reduce((sum, column) => sum + (typeof column.width === 'number' ? column.width : 0), 0);

  function apply(values: RunFilters) {
    setParams(executionFilters(params, {
      policyId: policyId ?? values.policyId,
      runGroup: values.group, policyName: values.policyName, runId: values.runId, runState: values.state, activationMode: values.activationMode,
      triggerSource: values.triggerSource,
    }));
    setSequence((value) => value + 1);
  }

  const activeFilter = filter.group || filter.policyName || filter.runId || filter.state || filter.activationMode || filter.triggerSource || (filter.policyId && !policyId);
  const results = (
    <RunPageResults key={`${filterKey}/${sequence}`} load={load} refreshable={variant === 'card'}
      refreshKey={(refreshKey ?? 0) + controlRefreshKey} resetKey={variant === 'plain' ? resetKey : undefined}>
      {(rows) => <ProTable columns={rows.some(row => row.isPoolMigration === false)
        ? tableColumns.map(column => column.key === 'result' ? { ...column, title: '处理情况' } : column)
        : tableColumns} rowKey="idExact" dataSource={rows} search={false}
        options={false} headerTitle={false} toolBarRender={variant === 'plain' ? () => [
          (filter.group || (filter.policyId && !policyId)) && <ToolbarFilterTags key="active-filters">
            {filter.group && <StatisticFilterTag label={runGroupLabels[filter.group]}
              onClear={() => apply({ ...filter, group: undefined })} />}
            {filter.policyId && !policyId && <StatisticFilterTag
              label={(policyLabel?.id === filter.policyId ? policyLabel.name : undefined)
                ?? rows.find(row => row.policyIdExact === filter.policyId)?.policyName ?? `策略 #${filter.policyId}`}
              onClear={() => apply({ ...filter, policyId: undefined })} />}
          </ToolbarFilterTags>,
          <div key="search" className="rbh-runs-toolbar">
            <RunFilterForm key={filterKey} filter={filter} policyId={policyId} apply={apply} inline refresh={refresh} />
          </div>,
        ] : false} pagination={false} scroll={{ x: tableWidth }}
        onChange={(_, tableFilters) => {
          const nextState = tableFilters.state?.[0] == null ? undefined : String(tableFilters.state[0]);
          const nextMode = tableFilters.activationMode?.[0] == null ? undefined : String(tableFilters.activationMode[0]);
          const source = tableFilters.triggerSource?.[0];
          const nextTrigger = source === 'scheduled' || source === 'manual' ? source : undefined;
          if (nextState !== filter.state || nextMode !== filter.activationMode || nextTrigger !== filter.triggerSource) {
            const incompatibleGroup = nextState !== filter.state && nextState && (
              (filter.group === 'paused' && nextState !== 'paused')
              || (filter.group === 'running' && nextState !== 'running')
              || (filter.group === 'ended' && ['queued', 'running', 'paused'].includes(nextState))
            );
            apply({ ...filter, state: nextState, activationMode: nextMode, triggerSource: nextTrigger,
              group: incompatibleGroup ? undefined : filter.group });
          }
        }}
        onRow={variant === 'plain' ? (row) => ({
          onClick: (event) => {
            // 浮层经 React portal 冒泡的点击，以及行内交互，都不触发整行导航。
            const target = event.target;
            if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
            if (target.closest('a, button, input, select, textarea, [role="button"], .ant-dropdown-trigger, .ant-select, .ant-pagination')) return;
            navigate(runDetailUrl(row.idExact, detailQuery));
          },
        }) : undefined}
        locale={{
          emptyText: <NoData description={activeFilter ? '没有符合筛选条件的运行' : '暂无执行记录'} />,
        }} />}
    </RunPageResults>
  );

  if (variant === 'plain') {
    return (
      <div className={`rbh-table-panel rbh-runs-table${variant === 'plain' ? ' rbh-runs-table-plain' : ''}`}>
        {results}
      </div>
    );
  }

  return (
    <>
      <Card className="rbh-card" title="筛选条件">
        <RunFilterForm key={filterKey} filter={filter} policyId={policyId} apply={apply} />
      </Card>
      <Card className="rbh-card rbh-table-card rbh-runs-table" title="运行列表">
        {results}
      </Card>
    </>
  );
}
