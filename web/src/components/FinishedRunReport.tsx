import type { RunDetail } from '@/services/executions';
import { exceptionStates, FileBytes, hasReachedMigration, operationStateLabel } from './ExecutionStatus';
import { ReportDownload } from './RunResults';
import './finished-report/report.css';

// 停止调度后，已提交的文件仍可能更新。分布按每个文件的当前状态计数，不叠加 pendingCount。
const distributionOrder = ['completed', 'submitting', 'submitted', 'deferred', 'failed', 'unknown'];

function ResultLabel({ state, count, isPoolMigration }: { state: string; count: number | undefined; isPoolMigration?: boolean }) {
  return <>
    <span>{state === 'other' ? '其他' : operationStateLabel(state, isPoolMigration)}</span>
    <span>{count == null ? '–' : `${count.toLocaleString('zh-CN')} 个`}</span>
  </>;
}

export default function FinishedRunReport({ run, onOpenTab }: {
  run: RunDetail;
  onOpenTab: (tab: 'operations', state: string) => void;
}) {
  const results = hasReachedMigration(run) ? run.operationResults : undefined;
  const counts = distributionOrder.map(state => ({ state, count: results?.byState[state] ?? 0 }));
  const remaining = (results?.matchedCount ?? 0) - counts.reduce((sum, item) => sum + item.count, 0);
  if (remaining > 0) counts.push({ state: 'other', count: remaining });
  const distribution = counts.filter(item => item.count > 0);
  const legend = run.isPoolMigration ? distribution
    : counts.filter(item => item.count > 0 || !exceptionStates.includes(item.state));
  const exceptions = counts.filter(item => exceptionStates.includes(item.state));
  const exceptionCount = exceptions.reduce((sum, item) => sum + item.count, 0);

  return <div className="rbh-finished-report">
    <h2>运行报告</h2>
    <div className="rbh-report-summary">
      <div className="rbh-report-metric">
        <span>文件结果数</span>
        <strong>{results ? `${results.matchedCount.toLocaleString('zh-CN')} 个` : '–'}</strong>
      </div>
      <div className="rbh-report-metric">
        <span>{run.isPoolMigration ? '已迁移文件总大小' : '已完成文件总大小'}</span>
        <strong>{results ? <FileBytes value={results.completedLogicalBytes} /> : '–'}</strong>
      </div>
      <div className="rbh-report-distribution">
        <span>文件结果分布</span>
        <div className="rbh-report-bar" aria-hidden="true">
          {distribution.map(({ state, count }) =>
            <span key={state} data-state={state} style={{ flexGrow: count }} />)}
        </div>
        <div className="rbh-report-legend">
          {legend.map(({ state, count }) => {
            const label = <ResultLabel state={state} isPoolMigration={run.isPoolMigration} count={results && count} />;
            // 非池迁移保留原执行结果卡的明细入口，异常分类统一从下方异常报告进入。
            if (!run.isPoolMigration && state !== 'other' && !exceptionStates.includes(state)) {
              return <button type="button" key={state} className="rbh-overview-result-link" data-state={state}
                onClick={() => onOpenTab('operations', state)}>{label}</button>;
            }
            return <span key={state} data-state={state}>{label}</span>;
          })}
          {!legend.length && (results ? '暂无文件结果' : '–')}
        </div>
      </div>
    </div>
    <div className="rbh-report-exceptions">
      <h2>异常报告</h2>
      <div className="rbh-report-metric">
        <span>异常文件数</span>
        <strong>{results ? <>{exceptionCount.toLocaleString('zh-CN')} <small>个</small></> : '–'}</strong>
      </div>
      <div className="rbh-report-legend">
        {exceptions.map(({ state, count }) =>
          <button type="button" key={state} className="rbh-overview-result-link" data-state={state}
            onClick={() => onOpenTab('operations', state)}>
            <ResultLabel state={state} isPoolMigration={run.isPoolMigration} count={results && count} />
          </button>)}
      </div>
      <ReportDownload id={run.idExact} filters={{ exceptionsOnly: true }} />
    </div>
  </div>;
}
