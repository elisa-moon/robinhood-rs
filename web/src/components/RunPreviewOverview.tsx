import { DownloadOutlined } from '@ant-design/icons';
import { Button, Tooltip } from 'antd';
import type { ReactNode } from 'react';
import { DirectoryScopeResults } from '@/components/PolicyPreviewResult';
import { isActiveRun, logicalBytes } from '@/components/ExecutionStatus';
import { formatCapacityBytes } from '@/components/CapacityBar';
import RunTelemetry from '@/components/RunTelemetry';
import RunEvaluationCard from './RunEvaluationCard';
import RunOverviewLayout from './RunOverviewLayout';
import { runReportUrl, type RunDetail } from '@/services/executions';
import { EMPTY_TEXT } from '@/components/utils/symbols';

export default function RunPreviewOverview({ run, refreshKey, controls, migrationResults }: {
  run: RunDetail; refreshKey: number; controls?: ReactNode; migrationResults?: ReactNode;
}) {
  const scope = run.directoryScope;
  const [bytes, unit] = run.estimatedBytesExact === null ? [EMPTY_TEXT] : formatCapacityBytes(Number(run.estimatedBytesExact)).split(' ');
  return <RunTelemetry run={run} refreshKey={refreshKey}>
    {({ timeline, throughput, error }) => <RunOverviewLayout run={run} timeline={timeline} top={error} main={<>
      {controls}
      {migrationResults}
      {throughput}
      {run.state === 'previewed' ? <>
        <RunEvaluationCard run={run} showScopeWithoutCandidates />
      </> : <>
        <div className="rbh-run-preview">
      <section className="rbh-run-preview-evaluation" aria-label="本轮评估结果">
        {run.candidateCount == null ? <p>{isActiveRun(run.state) ? '等待评估结果。' : '本轮没有评估结果。'}</p> : (
          <>
          <h2>评估结果</h2>
          <dl className="rbh-run-preview-metrics">
            <div><dt>候选文件数</dt><dd>{run.candidateCount.toLocaleString('zh-CN')} <small>个</small></dd></div>
            <div><dt>候选文件总大小</dt><dd><Tooltip title={logicalBytes(run.estimatedBytesExact)} trigger={['hover', 'focus']}><span tabIndex={0}>{bytes} <small>{unit}</small></span></Tooltip></dd></div>
          </dl>
          </>
        )}
      </section>
      {scope && <section className="rbh-run-preview-scope" aria-label="目录范围检查">
        <h2>目录范围检查</h2>
        <DirectoryScopeResults scope={scope} compact />
      </section>}

        </div>
      </>}
      <footer className="rbh-run-preview-footer">
        <Button shape="circle" aria-label="导出运行报告" icon={<DownloadOutlined />}
          href={runReportUrl(run.idExact, {})} target="_blank" rel="noopener" />
      </footer>
    </>} />}
  </RunTelemetry>;
}
