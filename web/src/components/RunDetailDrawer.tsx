import RevisionIcon from '@/components/RevisionIcon';
import { DownloadOutlined, RedoOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Link, useSearchParams } from '@umijs/max';
import { Alert, Button, Checkbox, Dropdown, Flex, Spin } from 'antd';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExecutionModeTag, ExecutionStatus, executionTime, isActiveRun, exceptionStates, operationStateLabel } from '@/components/ExecutionStatus';
import PolicyJson from '@/components/PolicyJson';
import RightDrawerDetail from '@/components/RightDrawerDetail';
import RunControls from '@/components/RunControls';
import RunOperations from '@/components/RunOperations';
import ExecutionTriggerLabel from '@/components/ExecutionTriggerLabel';
import RunOverview from '@/components/RunOverview';
import { FilteredOperationResults, ReportDownload, RunDirectoryScope } from '@/components/RunResults';
import { executionFilters, getRun, operationFilters, operationStateFilterKey, runHistoryPath, runReportUrl, type RunDetail } from '@/services/executions';
import { policyDetailsPath } from '@/services/policies';
import { useInventory } from '@/services/useInventory';
import '@/pages/run-details.css';

function RunReport({ run, params, refreshKey }: { run: RunDetail; params: URLSearchParams; refreshKey: number }) {
  const reports = useMemo(() => {
    const all = operationFilters(params);
    return [{ ...all, exceptionsOnly: undefined }, operationFilters(params, true)];
  }, [params]);
  return (
    <Flex gap={16} vertical>
      {reports.map((filters) => {
        const { state, processingOnly, reason, fid, path, exceptionsOnly } = filters;
        const stateLabel = processingOnly ? '处理中（含 Lustre 已接收）' : state ? operationStateLabel(state, run.isPoolMigration) : undefined;
        const scope = [
          stateLabel ?? (exceptionsOnly ? '失败、本轮跳过和结果待确认' : '全部文件结果'),
          reason ? `原因包含「${reason}」` : undefined,
          fid ? `FID ${fid}` : undefined,
          path ? `路径包含「${path}」` : undefined,
        ].filter(Boolean).join(' · ');
        return <FilteredOperationResults key={JSON.stringify(filters)}
          id={run.idExact} filters={filters} refreshKey={refreshKey} scope={scope} isPoolMigration={run.isPoolMigration}
          title={exceptionsOnly ? '异常报告' : '运行报告'} showReasons={exceptionsOnly}
          action={<ReportDownload id={run.idExact} filters={filters} />} />;
      })}
      <RunDirectoryScope run={run} />
      <PolicyJson id={run.policyIdExact} revision={run.revisionExact} />
    </Flex>
  );
}

/**
 * 运行详情抽屉：页签与 `?tab=` 同步，已有报告链接仍能打开原来的筛选和导出。
 *
 * 组件只在抽屉打开时挂载（Runs 按 `:id` 条件渲染），因此关闭时
 * `useEffect` 清理函数会同时清掉自动刷新定时器与 visibilitychange 监听。
 */
export default function RunDetailDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const [params, setParams] = useSearchParams();
  const [refreshKey, setRefreshKey] = useState(0);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const selectedTab = params.get('tab');
  const tab = selectedTab === 'operations' || selectedTab === 'exceptions' ? 'operations' : 'overview';
  useEffect(() => {
    if (selectedTab !== 'exceptions') return;
    const state = params.get('exceptionState');
    setParams(executionFilters(params, {
      tab: 'operations', operationState: state && exceptionStates.includes(state) ? state : 'exceptions',
      exceptionState: undefined,
    }), { replace: true });
  }, [params, selectedTab, setParams]);
  const openTab = (value: string) => setParams(executionFilters(params, { tab: value === 'overview' ? undefined : value }));
  const openRunOperations = (value: 'operations' | 'exceptions', state?: string) => setParams(executionFilters(params, {
    tab: value, fid: undefined, path: undefined, reason: undefined,
    [operationStateFilterKey(value === 'exceptions' ? true : undefined)]: state,
  }));
  const load = useCallback((signal: AbortSignal) => getRun(id, signal), [id]);
  const { state, refreshAsync, refreshing } = useInventory(load, load, { keepPrevious: true });
  const run = state.status === 'ready' ? state.data : undefined;
  const refreshRun = useCallback(async () => {
    // 先确认执行状态，再读取文件和统计，避免最后一次轮询停在终态之前的快照。
    try {
      await refreshAsync();
    } catch {
      // useInventory 已保留原详情并展示刷新错误。仍需尝试更新文件结果。
    }
    setRefreshKey((value) => value + 1);
  }, [refreshAsync]);
  const updating = run && (isActiveRun(run.state) || run.hasPendingOperations);
  useEffect(() => {
    if (!updating || !autoRefresh || refreshing) return;
    const timer = window.setTimeout(() => {
      if (document.visibilityState === 'visible') refreshRun();
      else {
        // Refresh immediately when the operator returns to this tab.
        document.addEventListener('visibilitychange', refreshRun, { once: true });
      }
    }, 5000);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', refreshRun);
    };
  }, [autoRefresh, updating, refreshing, refreshRun]);

  const fallback = state.status === 'error'
    ? <Alert type="error" showIcon message="读取运行失败" description={state.message}
      action={<Button onClick={refreshRun}>重试</Button>} />
    : <div className="console-loading" role="status"><Spin /> <span>正在读取</span></div>;

  return (
    <RightDrawerDetail
      open
      width={1000}
      drawerProps={{ rootClassName: 'rbh-run-detail-drawer' }}
      title={run ? <>{run.policyName ?? `策略 #${run.policyIdExact}`} <RevisionIcon /> 修订 {run.revisionExact}</> : '执行详情'}
      status={run ? <Link style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 14, fontWeight: 400, marginLeft: 20 }} to={runHistoryPath(run.policyIdExact)}>
        <UnorderedListOutlined aria-hidden style={{ fontSize: 18 }} />查看全部执行记录
      </Link> : undefined}
      icon={<svg width="1em" height="1em" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
        <rect x="3.5" y="2" width="17" height="20" rx="2.5" />
        <path d="M10 7.5h6.5M10 12h6.5M10 16.5h6.5" />
        <circle cx="7" cy="7.5" r="0.6" fill="currentColor" stroke="none" />
        <circle cx="7" cy="12" r="0.6" fill="currentColor" stroke="none" />
        <circle cx="7" cy="16.5" r="0.6" fill="currentColor" stroke="none" />
      </svg>}
      subTitle={run ? <span className="rbh-run-subtitle">
        <ExecutionStatus appearance="capsule" state={run.state} reason={run.reason}
          isPoolMigration={run.isPoolMigration} hasPendingOperations={run.hasPendingOperations} />
        <span className="rbh-run-header-field">
          <ExecutionTriggerLabel source={run.triggerSource} />
        </span>
        <span className="rbh-run-header-field">
          <ExecutionModeTag mode={run.activationMode} isPoolMigration={run.isPoolMigration} triggerStyle />
        </span>
        <span className="rbh-run-header-field">
          <span className="rbh-run-time-description">
            于 <time dateTime={run.createdAt}>{executionTime(run.createdAt)}</time> 触发执行
          </span>
        </span>
      </span> : undefined}
      onClose={onClose}
      activeKey={tab}
      onTabChange={openTab}
      destroyInactiveTabs
      tabBarExtraContent={run && (
        <Flex align="center" gap={8} wrap>
          <Link to={policyDetailsPath(run.policyIdExact, run.revisionExact)}>查看策略修订</Link>
          <Dropdown trigger={['click']} menu={{ items: [
            { key: 'run', label: <a href={runReportUrl(run.idExact, {})} target="_blank" rel="noopener">运行报告 JSON</a> },
            { key: 'exceptions', label: <a href={runReportUrl(run.idExact, { exceptionsOnly: true })} target="_blank" rel="noopener">异常报告 JSON</a> },
          ] }}>
            <Button type="text" size="small" icon={<DownloadOutlined aria-hidden />}>下载 JSON 报告</Button>
          </Dropdown>
          {updating && <Checkbox checked={autoRefresh} onChange={(event) => setAutoRefresh(event.target.checked)}>自动刷新</Checkbox>}
          <Button type="text" size="small" icon={<RedoOutlined aria-hidden />} loading={refreshing} onClick={refreshRun}>
            刷新运行
          </Button>
        </Flex>
      )}
      banner={state.status === 'ready' && state.refreshError ? (
        <div className="rbh-details rbh-run-details">
          <Alert showIcon type="warning" message="刷新运行状态失败" description={state.refreshError} />
        </div>
      ) : undefined}
      tabs={[
        { key: 'overview', label: '总览', children: run
          ? <div className="rbh-details rbh-run-details">
            {selectedTab === 'report' ? <>
              <Button type="link" onClick={() => openTab('overview')}>返回总览</Button>
              <RunReport run={run} params={params} refreshKey={refreshKey} />
            </> : <RunOverview run={run} refreshKey={refreshKey} onOpenTab={openRunOperations}
              controls={isActiveRun(run.state) ? <RunControls key={run.idExact} run={run} refresh={refreshRun} /> : undefined} />}
          </div> : fallback },
        { key: 'operations', label: run?.isPoolMigration === false ? '操作记录' : '迁移记录', children: run && selectedTab !== 'exceptions'
          ? <div className="rbh-details rbh-run-details"><RunOperations run={run} refreshKey={refreshKey} /></div> : fallback },
      ]}
    />
  );
}
