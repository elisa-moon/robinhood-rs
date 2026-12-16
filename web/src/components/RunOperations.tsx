import { EMPTY_TEXT } from '@/components/utils/symbols';
import { ProTable, type ProColumns } from '@ant-design/pro-components';
import { useSearchParams } from '@umijs/max';
import { Alert, Button, Card, Descriptions, Drawer, Empty, Flex, Grid, Input, Popover, Tooltip, Typography } from 'antd';
import { Fragment, useCallback, useMemo, useState } from 'react';
import CursorResults from '@/components/CursorResults';
import StatisticFilterTag, { ToolbarFilterTags } from '@/components/StatisticFilterTag';
import { ExecutionStatus, executionTime, exceptionStates, FileBytes, hasReachedMigration, logicalBytes, operationStateLabel, operationStateOptions } from '@/components/ExecutionStatus';
import { fileResultReason, OperationReasonsTable, OperationSummaryTags, ReportDownload, RunDirectoryScope, useOperationSummary } from '@/components/RunResults';
import { poolMigration } from '@/domain/tieringPolicy';
import {
  executionFilters, listOperations, operationFilters, operationStateFilterKey, type FileOperation, type OperationFilters, type RunDetail,
} from '@/services/executions';

const troubleshooting: Record<string, string> = {
  source_pool_changed: '核对该 FID 的实际布局与策略源池。',
  source_generation_changed: '文件在运行期间发生变化。检查最近写入并重新计算候选。',
  indexed_link_paths_changed: '核对实际硬链接和索引中的路径，等待目录变更进入索引。',
  target_pool_free_space_below_minimum: '检查目标池空闲空间和已经开始的迁移占用。',
  target_pool_capacity_unavailable: '检查目标池的 OST 容量采集是否完整。',
  unresolved_operation: '查看此文件上一次执行的记录。',
};

const actionLabels: Record<string, string> = {
  [poolMigration]: '池迁移',
  'lustre.hsm.archive': '归档',
  'lustre.hsm.release': '释放在线数据',
  'lustre.hsm.restore': '恢复在线数据',
};

function FileResultDetail({ row, stale, close }: { row?: FileOperation; stale?: boolean; close: () => void }) {
  const evidence = row?.completionEvidence;
  const layout = evidence?.source === 'lustre_layout' ? evidence : undefined;
  const plan = row?.migrationPlan;
  const indices = layout?.ostIndices;
  const observedAt = layout?.observedAtMicros;
  const isMigration = row?.action === poolMigration;
  return (
    <Drawer title="文件结果" open={Boolean(row)} onClose={close} width={560} style={{ maxWidth: '100vw' }}>
      {row && <>
        {stale && <Alert showIcon type="info" message="当前列表未能更新此文件，以下为上次读取的结果。" />}
        <Descriptions column={1} items={[
          { key: 'filesystem', label: '文件系统', children: row.filesystem },
          { key: 'fid', label: 'FID', children: <span className="console-mono">{row.fid}</span> },
          { key: 'paths', label: '检查时记录的路径', children: row.paths?.join('、') || EMPTY_TEXT },
          { key: 'state', label: '处理结果', children: <ExecutionStatus state={row.state} operation isPoolMigration={isMigration} /> },
          { key: 'reason', label: '原因', children: fileResultReason(row.reason) },
          ...(row.reason && troubleshooting[row.reason] ? [
            { key: 'troubleshooting', label: '排查建议', children: troubleshooting[row.reason] },
          ] : []),
          { key: 'action', label: '处理方式', children: actionLabels[row.action] ?? row.action },
          ...(isMigration ? [] : [
            { key: 'attempted', label: '曾尝试提交', children: row.attempted ? '是' : '否' },
            { key: 'accepted', label: 'Lustre 接收时间', children: executionTime(row.acceptedAt) },
          ]),
          { key: 'retries', label: '重试次数', children: row.attemptCount == null ? EMPTY_TEXT : Math.max(0, row.attemptCount - 1) },
          { key: 'size', label: '文件大小', children: <FileBytes value={row.sizeExact} /> },
          { key: 'finished', label: '处理结束时间', children: executionTime(row.finishedAt) },
          { key: 'checked', label: '最后检查时间', children: executionTime(row.lastCheckedAt) },
          ...(plan ? [
            { key: 'source', label: '计划源池', children: plan.sourcePool },
            { key: 'target', label: '计划目标池', children: plan.targetPool },
            { key: 'stripe', label: '计划条带数 / 大小', children: `${plan.stripeCount} / ${logicalBytes(String(plan.stripeSize))}` },
          ] : []),
          ...(layout ? [
            { key: 'pool', label: '核实时所在池', children: typeof layout.pool === 'string' ? layout.pool : EMPTY_TEXT },
            { key: 'osts', label: '实际 OST 索引', children: Array.isArray(indices) && indices.length ? indices.join('、') : EMPTY_TEXT },
            { key: 'observed', label: '确认时间', children: executionTime(typeof observedAt === 'number' ? observedAt / 1000 : null) },
          ] : []),
          ...(row.reason && fileResultReason(row.reason) !== row.reason ? [
            { key: 'reason-code', label: '技术详情', children: <code className="console-execution-reason">{row.reason}</code> },
          ] : []),
        ]} />
        {evidence && !layout && (
          <pre className="console-mono" style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(evidence, null, 2)}</pre>
        )}
      </>}
    </Drawer>
  );
}

function textFilter(label: string, placeholder: string, maxLength: number): ProColumns<FileOperation>['filterDropdown'] {
  return ({ selectedKeys, setSelectedKeys, confirm, clearFilters }) => (
    <div className="rbh-reason-column-filter" onKeyDown={(event) => event.stopPropagation()}>
      <Input aria-label={label} placeholder={placeholder} maxLength={maxLength} value={String(selectedKeys[0] ?? '')}
        onChange={(event) => setSelectedKeys(event.target.value ? [event.target.value] : [])} onPressEnter={() => confirm()} />
      <Flex gap={8} justify="flex-end">
        <Button type="primary" size="small" onClick={() => confirm()}>筛选</Button>
        <Button size="small" onClick={() => clearFilters?.({ confirm: true, closeDropdown: true })}>重置</Button>
      </Flex>
    </div>
  );
}

function OperationFilterForm({ id, filter, apply }: {
  id: string;
  filter: OperationFilters; apply: (filter: OperationFilters, refreshSummary?: boolean) => void;
}) {
  const [pathDraft, setPathDraft] = useState(filter.path ?? '');
  const hasFilter = Boolean(filter.state || filter.exceptionsOnly || filter.processingOnly || filter.reason || filter.fid || filter.path);
  const exportRun = hasFilter && !filter.exceptionsOnly;
  const exportExceptions = filter.state ? exceptionStates.includes(filter.state)
    : !filter.processingOnly && (filter.exceptionsOnly || filter.fid || filter.reason || filter.path);
  const appliedPath = filter.path?.trim() ?? '';
  const showExportPath = (exportRun || exportExceptions) && pathDraft.trim() !== appliedPath;
  return (
    <form className="console-controls rbh-operation-filters" onSubmit={(event) => {
      event.preventDefault();
      apply({ ...filter, path: pathDraft || undefined }, true);
    }}>
      {(filter.reason || filter.fid || filter.exceptionsOnly) && <ToolbarFilterTags>
        {filter.exceptionsOnly && <StatisticFilterTag label="异常文件" onClear={() => apply({ ...filter, exceptionsOnly: undefined })} />}
        {filter.reason && <StatisticFilterTag label={`原因包含：${filter.reason}`}
          content={<span className="rbh-operation-filter-label" title={`原因包含：${filter.reason}`}>原因包含：{filter.reason}</span>}
          onClear={() => apply({ ...filter, reason: undefined })} />}
        {filter.fid && <StatisticFilterTag label={`FID：${filter.fid}`}
          content={<span className="rbh-operation-filter-label" title={filter.fid}>FID：{filter.fid}</span>}
          onClear={() => apply({ ...filter, fid: undefined })} />}
      </ToolbarFilterTags>}
      <Input aria-label="路径包含" placeholder="路径包含" value={pathDraft} maxLength={4096}
        onChange={(event) => setPathDraft(event.target.value)} />
      <Flex gap={8} align="center" wrap className="rbh-operation-filter-actions">
        <Button type="primary" htmlType="submit">查询</Button>
        <Button disabled={!hasFilter && !pathDraft}
          onClick={() => { setPathDraft(''); apply({}); }}>重置筛选</Button>
        {exportRun && <ReportDownload id={id} filters={filter} />}
        {exportExceptions && <ReportDownload id={id} filters={{ ...filter, exceptionsOnly: true }} />}
        {showExportPath && (appliedPath ? (
          <Popover trigger="click" placement="bottomLeft"
            content={<div className="rbh-operation-export-path-full" tabIndex={0}>{appliedPath}</div>}>
            <Button className="rbh-operation-export-path" type="link" size="small">导出路径包含：{appliedPath}</Button>
          </Popover>
        ) : <Typography.Text type="secondary">导出路径：全部路径</Typography.Text>)}
      </Flex>
    </form>
  );
}

export default function RunOperations({ run, refreshKey }: { run: RunDetail; refreshKey: number }) {
  const { idExact: id, isPoolMigration } = run;
  const [params, setParams] = useSearchParams();
  const [sequence, setSequence] = useState(0);
  const [summarySequence, setSummarySequence] = useState(0);
  const [selected, setSelected] = useState<{ row: FileOperation; stale: boolean }>();
  const [refreshFailed, setRefreshFailed] = useState(false);
  const { sm } = Grid.useBreakpoint();
  const filter = useMemo(() => operationFilters(params), [params]);
  const { fid, state, processingOnly, exceptionsOnly, reason, path } = filter;
  const activeState = exceptionsOnly ? 'exceptions' : processingOnly ? 'processing' : state;
  const showExceptionDetails = exceptionsOnly || (state !== undefined && exceptionStates.includes(state));
  // 标签保留所有状态的计数；路径、FID 和原因条件仍作用于统计。
  const summaryScope = useMemo(() => ({ fid, reason, path }), [fid, reason, path]);
  const summary = useOperationSummary({
    id, filters: summaryScope, refreshKey: refreshKey + summarySequence, metricsAvailable: hasReachedMigration(run), activeState,
  });
  const load = useCallback(async (cursor: string | undefined, signal: AbortSignal) => {
    let items: FileOperation[] | undefined;
    try {
      const page = await listOperations(id, filter, cursor, signal);
      items = page.items;
      return page;
    } finally {
      // 自动回页或刷新失败时保留文件详情，并标明数据来自上一次读取。
      if (!signal.aborted) {
        setRefreshFailed(items === undefined);
        setSelected(current => {
          if (!current) return current;
          const row = items?.find(item => item.idExact === current.row.idExact);
          return row ? { row, stale: false } : { ...current, stale: true };
        });
      }
    }
  }, [id, filter]);
  const filterKey = JSON.stringify(filter);
  const columns: ProColumns<FileOperation>[] = [
    { title: '文件', key: 'filename', width: 168, fixed: sm ? 'left' : false, render: (_, row) => {
      const { idExact, paths, fid } = row;
      const names = [...new Set(paths?.map(path => path.slice(path.lastIndexOf('/') + 1)).filter(Boolean))].join('、');
      const label = names || fid || `文件记录 ${idExact}`;
      return <Tooltip title={label} trigger={['hover', 'focus']}>
        <button type="button" className="rbh-operation-file-name" aria-haspopup="dialog"
          onClick={() => setSelected({ row, stale: refreshFailed })}>{label}</button>
      </Tooltip>;
    } },
    { title: '文件大小', width: 96, render: (_, row) => <FileBytes value={row.sizeExact} /> },
    { title: '路径', width: 255, render: (_, { paths }) => paths?.length
      ? <Typography.Text className="rbh-operation-file-path" ellipsis={{ tooltip: paths.join('、') }}>{paths.join('、')}</Typography.Text> : EMPTY_TEXT },
    { title: '处理方式', dataIndex: 'action', width: 128, render: (_, row) => actionLabels[row.action] ?? row.action },
    { title: '处理结果', key: 'state', dataIndex: 'state', width: 126, filterMultiple: false,
      filterIcon: () => <span className="rbh-result-column-filter" aria-hidden />,
      filteredValue: activeState ? [activeState] : null,
      filters: [{ text: '异常文件', value: 'exceptions' }, { text: '处理中（含 Lustre 已接收）', value: 'processing' }, ...operationStateOptions(isPoolMigration).map(({ label, value }) => ({ text: label, value }))],
      render: (_, row) => <span className="rbh-operation-state" data-state={row.state}>
        {operationStateLabel(row.state, row.action === poolMigration)}
      </span> },
    { title: '原因', key: 'reason', dataIndex: 'reason', width: 240, filteredValue: reason ? [reason] : null,
      filterDropdown: textFilter('筛选原因码', '原因码包含', 255),
      render: (_, row) => <span className="rbh-operation-reason" title={row.reason ?? undefined}>
        {row.reason ? fileResultReason(row.reason) : '–'}
      </span> },
    { title: 'FID / 文件系统', key: 'fid', width: 308, filteredValue: fid ? [fid] : null,
      filterDropdown: textFilter('文件 FID', '完整 FID', 128), render: (_, row) => (
      <Typography.Text className="rbh-operation-file-id" ellipsis={{ tooltip: `${row.fid} / ${row.filesystem}` }}>
        <span className="console-mono">{row.fid}</span> / {row.filesystem}
      </Typography.Text>
    ) },
  ];

  function apply(values: OperationFilters, refreshSummary = false) {
    setParams(executionFilters(params, {
      fid: values.fid, [operationStateFilterKey()]: values.exceptionsOnly ? 'exceptions' : values.processingOnly ? 'processing' : values.state, reason: values.reason, path: values.path,
    }));
    setSequence((value) => value + 1);
    if (refreshSummary && values.fid === fid && values.reason === reason && values.path === path) {
      setSummarySequence((value) => value + 1);
    }
  }

  return (
    <div className="console-table rbh-run-operations">
      <OperationSummaryTags summary={summary} isPoolMigration={isPoolMigration} activeState={activeState}
        onStateChange={(nextState) => apply({ ...filter, state: nextState, processingOnly: undefined, exceptionsOnly: undefined })} />
      <OperationFilterForm id={id} key={path ?? ''} filter={filter} apply={apply} />
      {showExceptionDetails && <Flex vertical gap={16}>
        <RunDirectoryScope run={run} />
        {summary.state.status === 'ready' && <Card size="small" title="原因汇总">
          <OperationReasonsTable reasons={summary.state.data?.byReason ?? []} isPoolMigration={isPoolMigration} state={state} />
        </Card>}
      </Flex>}
      <Fragment key={`${filterKey}/${sequence}`}>
        <CursorResults load={load} refreshKey={refreshKey} total={summary.matched}
          verifyBoundary={Boolean(activeState || reason)} totalPending={summary.pending}>
          {(rows) => (
            <ProTable className="rbh-operation-table" columns={columns} rowKey="idExact" dataSource={rows} search={false}
              toolBarRender={false} pagination={false} tableLayout="fixed" scroll={{ x: 1321 }}
              onChange={(_, tableFilters) => {
                const state = tableFilters.state?.[0];
                const reason = tableFilters.reason?.[0];
                const fid = tableFilters.fid?.[0];
                apply({ ...filter, fid: typeof fid === 'string' ? fid.trim() : undefined,
                  state: typeof state === 'string' && state !== 'processing' && state !== 'exceptions' ? state : undefined,
                  exceptionsOnly: state === 'exceptions' ? true : undefined,
                  processingOnly: state === 'processing' ? true : undefined, reason: typeof reason === 'string' ? reason : undefined });
              }}
              locale={{ emptyText: <Empty className="console-empty" image={Empty.PRESENTED_IMAGE_SIMPLE}
                description={fid || activeState || reason || path ? '没有符合筛选条件的操作' :
                  '暂无逐文件操作'} /> }} />
          )}
        </CursorResults>
      </Fragment>
      <FileResultDetail row={selected?.row} stale={selected?.stale} close={() => setSelected(undefined)} />
    </div>
  );
}
