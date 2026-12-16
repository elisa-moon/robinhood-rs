import { InfoCircleOutlined } from '@ant-design/icons';
import { Alert, Button, Card, Flex, Timeline, Tooltip, Typography } from 'antd';
import { useCallback, type ReactNode } from 'react';
import { getRunTelemetry, type RunDetail } from '@/services/executions';
import { useInventory } from '@/services/useInventory';
import { executionTime, logicalBytes, runEndLabel } from './ExecutionStatus';
import { getRunReason } from './runOverviewReason';

const controlLabels: Record<string, string> = {
  pause: '操作员暂停', resume: '操作员恢复', cancel: '操作员取消',
};

export default function RunTelemetry({ run, refreshKey, compact = false, children }: {
  run: RunDetail; refreshKey: number; compact?: boolean;
  children?: (sections: { timeline: ReactNode; throughput: ReactNode; error: ReactNode }) => ReactNode;
}) {
  const load = useCallback((signal: AbortSignal) => getRunTelemetry(run.idExact, signal), [run.idExact]);
  const { state, refresh, refreshing } = useInventory(load, load, { keepPrevious: true, refreshKey });
  const telemetry = state.status === 'ready' ? state.data : undefined;
  const finishReason = run.state === 'finished' ? getRunReason(run)?.text : undefined;
  const events = [
    { time: Date.parse(run.createdAt), label: '已排队' },
    ...(run.startedAt ? [{ time: Date.parse(run.startedAt), label: '评估完成' }] : []),
    ...(run.finishedAt && (run.state !== 'previewed' || !run.startedAt)
      ? [{ time: Date.parse(run.finishedAt), label: runEndLabel(run) }] : []),
    ...(telemetry?.controls.map(({ action, occurredAtMillis }) =>
      ({ time: occurredAtMillis, label: controlLabels[action] ?? action })) ?? []),
  ].filter(({ time }) => Number.isFinite(time)).sort((a, b) => a.time - b.time);
  const samples = telemetry?.completions.slice().reverse().map(({ minute, logicalBytes: bytes }) => ({
    minute, bytes, mibPerSecond: Number(bytes) / (60 * 1024 * 1024),
  })) ?? [];
  const maxRate = Math.max(1, ...samples.map(({ mibPerSecond }) => mibPerSecond));
  const rawStep = maxRate / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawStep));
  const tickStep = [1, 2, 2.5, 5, 10].map(value => value * magnitude).find(value => value >= rawStep)!;
  const axisMax = Math.ceil(maxRate / tickStep) * tickStep;
  const ticks = Array.from({ length: Math.round(axisMax / tickStep) + 1 }, (_, index) => Math.max(0, axisMax - index * tickStep));
  const showThroughput = samples.length > 0 || (run.operationResults?.byState.completed ?? 0) > 0;
  const error = state.status === 'error' ? state.message : state.status === 'ready' ? state.refreshError : undefined;

  const retry = <Button size="small" loading={refreshing} onClick={refresh}>重试</Button>;
  if (compact) {
    const dates = [...new Set(events.map(({ time }) => executionTime(time).split(' ')[0]))];
    return <div className="rbh-run-preview-telemetry">
      {error && <Alert showIcon type="warning" message="读取执行进程失败" description={error} action={retry} />}
      <section>
        <h2>执行进程</h2>
        {dates.map(date => <div key={date}>
          <p className="rbh-run-preview-date">{date}</p>
          <Timeline items={events.filter(({ time }) => executionTime(time).split(' ')[0] === date).map(({ time, label }) => ({
            children: <div className="rbh-run-preview-event"><span>{label}</span><time>{executionTime(time).split(' ')[1]}</time></div>,
          }))} />
        </div>)}
      </section>
    </div>;
  }

  const timeline = (<Card className="rbh-card rbh-overview-card rbh-run-timeline" title={<h2 className="rbh-run-section-title">执行进程</h2>}>
          <Flex vertical gap={16}>
            <div>
              <Timeline items={events.map(({ time, label }) => ({
                children: <Flex vertical gap={4} className="rbh-run-timeline-event">
                  <Typography.Text>{label}</Typography.Text>
                  <Typography.Text type="secondary">{executionTime(time)}</Typography.Text>
                </Flex>,
              }))} />
              {finishReason && <Typography.Text type="secondary">结束原因：{finishReason}</Typography.Text>}
            </div>
          </Flex>
        </Card>);
  const speedLabel = run.isPoolMigration ? '迁移速度' : '处理速度';
  const throughput = (showThroughput && <Card className="rbh-card rbh-overview-card rbh-run-throughput" title={<h2 className="rbh-run-section-title rbh-run-speed-title">{speedLabel}<Tooltip title="每分钟统计已确认完成的文件大小，折算为 MiB/s。" trigger={['hover', 'focus']}>
      <span className="rbh-run-speed-info" tabIndex={0} role="img" aria-label={`${speedLabel}说明`}><InfoCircleOutlined aria-hidden /></span>
    </Tooltip></h2>}>
          {samples.length ? <div className="rbh-run-speed-chart">
            <div className="rbh-run-speed-unit">MiB/s</div>
            <div className="rbh-run-speed-plot-row">
              <div className="rbh-run-speed-axis" aria-label={`${speedLabel}纵轴刻度`}>
                {ticks.map((value, index) => <span key={index} style={{ top: `${100 * index / (ticks.length - 1)}%` }}>{value.toLocaleString('en-US', { maximumSignificantDigits: 3, useGrouping: false })}</span>)}
              </div>
              <div className="rbh-run-speed-plot">
                <div className="rbh-run-speed-grid" aria-hidden>
                  {ticks.map((_, index) => <span key={index} style={{ top: `${100 * index / (ticks.length - 1)}%` }} />)}
                </div>
                <Flex align="end" gap={4} className="rbh-run-chart" role="group" aria-label={speedLabel}>
                  {samples.map(({ minute, mibPerSecond, bytes }) => {
                    if (mibPerSecond === 0) return <div key={minute} aria-hidden style={{ visibility: 'hidden' }} />;
                    const speed = mibPerSecond < 0.01 ? '< 0.01' : mibPerSecond.toFixed(2);
                    const label = `${executionTime(minute * 60_000)} · ${speed} MiB/s · ${logicalBytes(bytes)}`;
                    return <Tooltip key={minute} title={label} trigger={['hover', 'focus']}>
                      <div role="img" tabIndex={0} aria-label={label}
                        style={{ height: `${100 * mibPerSecond / axisMax}%`, minHeight: 4 }} />
                    </Tooltip>;
                  })}
                </Flex>
              </div>
            </div>
            <Flex justify="space-between" gap={12} wrap className="rbh-run-speed-x-axis">
              <Typography.Text type="secondary">{executionTime(samples[0].minute * 60_000)}</Typography.Text>
              {samples.length > 1 && <Typography.Text type="secondary">
                {executionTime(samples[samples.length - 1].minute * 60_000)}
              </Typography.Text>}
            </Flex>
          </div> : <Typography.Text type="secondary">
            {state.status === 'loading' ? '正在读取数据。' : '还没有统计数据。'}
          </Typography.Text>}
        </Card>);
  const errorNotice = error ? <Alert showIcon type="warning" message="读取执行进程和统计失败" description={error} action={retry} /> : null;
  if (children) return <>{children({ timeline, throughput, error: errorNotice })}</>;
  return <Flex vertical gap={12} className="rbh-run-telemetry-wrapper">
    {errorNotice}
    <div className="rbh-run-telemetry">{timeline}{throughput}</div>
  </Flex>;
}
