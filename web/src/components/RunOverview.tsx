import { CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, MinusCircleOutlined, SyncOutlined, WarningFilled } from '@ant-design/icons';
import { EMPTY_TEXT } from '@/components/utils/symbols';
import { Card } from 'antd';
import type { ReactNode } from 'react';
import RunEvaluationCard from './RunEvaluationCard';
import FinishedRunReport from './FinishedRunReport';
import type { OperationResults, RunDetail } from '@/services/executions';
import { FileBytes, hasReachedMigration, isActiveRun, logicalBytes } from './ExecutionStatus';
import { pendingFileCounts } from './RunResults';
import RunTelemetry from './RunTelemetry';
import RunOverviewLayout from './RunOverviewLayout';
import RunPreviewOverview from './RunPreviewOverview';


const formatCount = (value: number | null | undefined) => value?.toLocaleString('zh-CN') ?? EMPTY_TEXT;

function ResultCard({ className, state, label, metrics, onOpen, children }: {
  className?: string; state: string; label: string; metrics: string; onOpen: () => void; children: ReactNode;
}) {
  return <div className={`${className ?? ''} rbh-overview-result-link`} data-state={state}
    role="button" tabIndex={0} aria-label={`查看${label}文件明细，${metrics}`} onClick={onOpen}
    onKeyDown={(event) => {
      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        onOpen();
      }
    }}>{children}</div>;
}

function ResultCounts({ run, results, reachedMigration, onOpenTab }: {
  run: RunDetail; results?: OperationResults; reachedMigration: boolean;
  onOpenTab: (tab: 'operations' | 'exceptions', state?: string) => void;
}) {
  const { processing, unconfirmed } = pendingFileCounts(results?.byState);
  const icons: Record<string, ReactNode> = {
    processing: <SyncOutlined aria-hidden />,
    deferred: <MinusCircleOutlined aria-hidden />,
    failed: <CloseCircleOutlined aria-hidden />,
    unknown: <ClockCircleOutlined aria-hidden />,
  };
  const counts = [
    { state: 'processing', label: '处理中', count: processing },
    { state: 'unknown', label: '待确认', count: unconfirmed },
    { state: 'deferred', label: '本轮跳过', count: results?.byState.deferred ?? 0 },
    { state: 'failed', label: '失败', count: results?.byState.failed ?? 0 },
  ];
  return <dl className="rbh-overview-result-counts" aria-label="其他文件结果">
    {counts.map(({ state, label, count }) => <ResultCard key={state} state={state} label={label}
      metrics={reachedMigration ? `${formatCount(count)} 个` : '暂无统计'}
      className={state === 'unknown' ? 'rbh-overview-unconfirmed' : undefined} onOpen={() => onOpenTab('operations', state)}>
      <dt>{icons[state]}<span>{label}</span>{state !== 'processing' &&
        <WarningFilled className="rbh-migration-exception-icon" aria-label="异常状态" />
      }</dt>
      <dd>{reachedMigration ? <span className="rbh-overview-number">{formatCount(count)}</span> : <span>-</span>}</dd>
    </ResultCard>)}
  </dl>;
}

type MigrationResultsProps = {
  run: RunDetail; reachedMigration: boolean; controls?: ReactNode;
  onOpenTab: (tab: 'operations' | 'exceptions', state?: string) => void;
};

function CapacityResults({ run, reachedMigration, controls, onOpenTab }: MigrationResultsProps) {
  const results = run.operationResults;
  const title = run.isPoolMigration ? (isActiveRun(run.state) ? '迁移进度' : '迁移结果')
    : (isActiveRun(run.state) ? '执行进度' : '执行结果');
  const total = <span className="rbh-capacity-results-total">总计 <strong>{reachedMigration ? formatCount(results?.matchedCount ?? 0) : '-'}</strong> 个文件记录</span>;
  return <Card className="rbh-card rbh-overview-card rbh-capacity-results-card" aria-label={title}
    title={<h2 className="rbh-run-section-title">{title}</h2>} extra={total}>
    {controls}
    <div className="rbh-capacity-results-layout" data-has-completed={reachedMigration && (results?.byState.completed ?? 0) > 0}>
      <ResultCard className="rbh-capacity-results-size" state="completed" label={run.isPoolMigration ? '已迁移' : '已完成'}
        metrics={reachedMigration ? `${formatCount(results?.byState.completed ?? 0)} 个，总大小 ${logicalBytes(results?.completedLogicalBytes ?? '0')}` : '暂无统计'}
        onOpen={() => onOpenTab('operations', 'completed')}>
        <div className="rbh-migration-completed-title"><CheckCircleOutlined aria-hidden /><span>{run.isPoolMigration ? '已迁移' : '已完成'}</span></div>
        <div className="rbh-migration-completed-metrics" aria-label="已完成文件数与总大小">
          {reachedMigration ? <span className="rbh-overview-number">
            {formatCount(results?.byState.completed ?? 0)} <small>个</small>
          </span> : <span>-</span>}
          <span className="rbh-migration-completed-separator" aria-hidden>/</span>
          <span>{reachedMigration ? <FileBytes value={results?.completedLogicalBytes ?? '0'} unitClassName="rbh-migration-completed-unit" /> : '-'}</span>
        </div>
        <svg className="rbh-capacity-results-art" viewBox="0 0 150 100" fill="none" aria-hidden="true">
          <defs><linearGradient id="rbh-capacity-disk" x1="95" y1="20" x2="145" y2="90" gradientUnits="userSpaceOnUse"><stop stopColor="#f8fbff" /><stop offset="1" stopColor="#98bff1" /></linearGradient></defs>
          <path d="M12 26h25l13 13v48H12z" fill="#d9e8fc" stroke="#fff" strokeWidth="2" strokeLinejoin="round" />
          <path d="M37 26v14h13M20 48h19M20 57h22M20 66h17" stroke="#fff" strokeWidth="2" />
          <path d="m59 51 5 5-5 5m10-10 5 5-5 5m10-10 5 5-5 5" stroke="#7da7df" strokeWidth="2" />
          <path d="M94 32v48c0 7 46 7 46 0V32" fill="url(#rbh-capacity-disk)" />
          <ellipse cx="117" cy="32" rx="23" ry="8" fill="#f4f9ff" />
          <path d="M94 49c0 10 46 10 46 0M94 65c0 10 46 10 46 0" stroke="#edf5ff" strokeWidth="3" />
          <circle cx="117" cy="46" r="2" fill="#fff" /><circle cx="117" cy="63" r="2" fill="#fff" /><circle cx="117" cy="78" r="2" fill="#fff" />
        </svg>
      </ResultCard>
      <ResultCounts run={run} results={results} reachedMigration={reachedMigration} onOpenTab={onOpenTab} />
    </div>
  </Card>;
}

/** Mirrors the existing preview-only branch so the drawer can place its status without changing visibility. */
export function usesPreviewOverview(run: RunDetail) {
  const hasEvaluationOrEnded = run.candidateCount != null || !isActiveRun(run.state);
  const showFileProcessing = (run.activationMode === 'enforced' && hasEvaluationOrEnded)
    || (run.operationResults?.matchedCount ?? 0) > 0;
  return (run.activationMode === 'preview' || run.state === 'previewed') && !showFileProcessing;
}

export default function RunOverview({ run, refreshKey, controls, onOpenTab }: {
  run: RunDetail;
  refreshKey: number;
  controls?: ReactNode;
  onOpenTab: (tab: 'operations' | 'exceptions', state?: string) => void;
}) {
  const reachedMigration = hasReachedMigration(run);
  const showMigrationResults = run.activationMode !== 'preview' && run.state !== 'previewed';
  if (usesPreviewOverview(run)) {
    return <RunPreviewOverview run={run} refreshKey={refreshKey} controls={controls}
      migrationResults={showMigrationResults ? <CapacityResults run={run} reachedMigration={reachedMigration} onOpenTab={onOpenTab} /> : undefined} />;
  }
  // 按执行状态区分进度和结果。暂停可恢复，终止后也可能还要确认部分文件的结果。
  const showReport = run.isPoolMigration && run.activationMode === 'enforced'
    && ['finished', 'deferred', 'cancelled'].includes(run.state);
  const migrationResults = showMigrationResults && !showReport
    ? <CapacityResults run={run} reachedMigration={reachedMigration} controls={controls} onOpenTab={onOpenTab} />
    : controls;
  return <RunTelemetry run={run} refreshKey={refreshKey}>
    {({ timeline, throughput, error }) => <RunOverviewLayout run={run} timeline={timeline} top={<>
      {error}
      {showReport && <FinishedRunReport run={run} onOpenTab={onOpenTab} />}
    </>} main={<>
      {migrationResults}
      {throughput}
      <RunEvaluationCard run={run} />
    </>} />}
  </RunTelemetry>;
}
