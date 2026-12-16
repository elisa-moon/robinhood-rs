import { EMPTY_TEXT } from '@/components/utils/symbols';
import { CheckCircleOutlined, ClockCircleOutlined, CloseCircleOutlined, HourglassOutlined, LoadingOutlined, PauseCircleOutlined, QuestionCircleFilled, QuestionCircleOutlined, SyncOutlined } from '@ant-design/icons';
import { Link } from '@umijs/max';
import { Flex, Tag, Tooltip, Typography } from 'antd';
import { runDetailsPath, type LatestRun, type RunHistory } from '@/services/executions';
import { formatCapacityBytes } from './CapacityBar';
import type { CSSProperties } from 'react';
import './execution-status.css';

const runStates = {
  queued: { label: '排队中', color: 'default' },
  running: { label: '处理中', color: 'processing' },
  paused: { label: '已暂停', color: 'warning' },
  previewed: { label: '评估完成', color: 'blue' },
  finished: { label: '已结束', color: 'blue' },
  deferred: { label: '已暂缓', color: 'warning' },
  cancelled: { label: '已取消', color: 'default' },
};

export function isActiveRun(state: string | undefined) {
  return state !== undefined && ['queued', 'running', 'paused'].includes(state);
}

const operationStates = {
  submitting: { label: '处理中', color: 'processing' },
  submitted: { label: 'Lustre 已接收', color: 'processing' },
  unknown: { label: '结果待确认', color: 'warning' },
  completed: { label: '已完成', color: 'success' },
  failed: { label: '失败', color: 'error' },
  deferred: { label: '本轮跳过', color: 'warning' },
};

const stateOptions = (states: Record<string, { label: string }>) =>
  Object.entries(states).map(([value, { label }]) => ({ value, label }));

export const runStateOptions = stateOptions(runStates);
export const exceptionStates = ['failed', 'deferred', 'unknown'];

export function operationStateLabel(state: string, isPoolMigration?: boolean) {
  if (state === 'completed' && isPoolMigration) return '已迁移';
  return operationStates[state as keyof typeof operationStates]?.label ?? state;
}

export function operationStateOptions(isPoolMigration?: boolean) {
  return Object.keys(operationStates).map((value) => ({ label: operationStateLabel(value, isPoolMigration), value }));
}

export function runEndLabel(run: Pick<RunHistory, 'state' | 'isPoolMigration'>) {
  if (run.state === 'finished') {
    return run.isPoolMigration ? '已停止安排新迁移' : '已停止安排新操作';
  }
  return runStates[run.state as keyof typeof runStates]?.label ?? '已结束';
}

const runningLabels: Record<string, string> = {
  filesystem_migration_busy: '等待其他迁移完成',
  migration_reconciliation_pending: '正在确认迁移结果',
  migration_preflight_pending: '正在检查文件',
  filesystem_hsm_outstanding_limit: '等待其他 Lustre 操作完成',
  native_hsm_actuator_busy: '等待 Lustre 提交名额',
  native_hsm_reconciliation_pending: '正在确认文件结果',
};

const runPresentation: Record<string, { color: string; dot: string; background: string }> = {
  running: { color: '#1677ff', dot: '#1677ff', background: '#eaf2ff' },
  queued: { color: '#087e9e', dot: '#27aed2', background: '#e6f8fc' },
  cancelled: { color: '#43464d', dot: '#a6a9af', background: '#f4f5f7' },
  deferred: { color: '#b34425', dot: '#eb603c', background: '#fff0eb' },
  finished: { color: '#116d64', dot: '#4ea99c', background: '#e9f6f3' },
  paused: { color: '#8e690a', dot: '#d6a208', background: '#fff7da' },
  previewed: { color: '#722ed1', dot: '#722ed1', background: '#f3edff' },
};

const outlinedStateIcons: Record<string, typeof SyncOutlined> = {
  running: SyncOutlined, queued: ClockCircleOutlined, cancelled: CloseCircleOutlined,
  deferred: HourglassOutlined, finished: CheckCircleOutlined, paused: PauseCircleOutlined, previewed: CheckCircleOutlined,
};

export function ExecutionStatus({ state, operation = false, isPoolMigration, reason, hasPendingOperations, plain = false, showIcon = false, appearance }: {
  state: string;
  operation?: boolean;
  isPoolMigration?: boolean;
  reason?: string | null;
  hasPendingOperations?: boolean;
  plain?: boolean;
  showIcon?: boolean;
  appearance?: 'dot' | 'capsule' | 'list';
}) {
  const states: Record<string, { label: string; color: string }> = operation ? operationStates : runStates;
  const { color, label } = states[state] ?? { color: 'default', label: state };
  const displayLabel = operation
    ? operationStateLabel(state, isPoolMigration)
    : state === 'running' && reason ? runningLabels[reason] ?? label
      : label;
  const icons = {
    queued: <ClockCircleOutlined aria-hidden />,
    running: <LoadingOutlined aria-hidden />,
    paused: <PauseCircleOutlined aria-hidden />,
    previewed: <CheckCircleOutlined aria-hidden />,
    finished: <CheckCircleOutlined aria-hidden />,
    deferred: <HourglassOutlined aria-hidden />,
    cancelled: <CloseCircleOutlined aria-hidden />,
  };
  const iconColors: Record<string, string> = {
    queued: '#8c8c8c', running: '#1677ff', paused: '#d48806', previewed: '#1677ff',
    finished: 'currentColor', deferred: '#d48806', cancelled: '#8c8c8c',
  };
  const icon = showIcon && !operation
    ? <span style={{ display: 'inline-flex', color: iconColors[state] }}>{icons[state as keyof typeof icons]}</span>
    : undefined;
  const presentation = runPresentation[state] ?? runPresentation.cancelled;
  const StateIcon = outlinedStateIcons[state] ?? (appearance === 'list' ? QuestionCircleFilled : QuestionCircleOutlined);
  const status = appearance && !operation
    ? <span className={`rbh-execution-state rbh-execution-state-${appearance}`} data-state={state} style={{
      '--rbh-state-color': presentation.color, '--rbh-state-dot': presentation.dot,
      '--rbh-state-background': presentation.background,
    } as CSSProperties}>
      {appearance === 'dot' ? <span className="rbh-execution-state-marker" aria-hidden />
        : appearance === 'list' ? <span className="rbh-execution-state-list-marker" aria-hidden><StateIcon spin={state === 'running'} /></span>
          : <StateIcon aria-hidden spin={state === 'running'} />}
      <span>{displayLabel}</span>
    </span>
    : plain ? <span style={showIcon ? { display: 'inline-flex', alignItems: 'center', gap: 8 } : undefined}>{icon}{displayLabel}</span> : <Tag color={color} icon={icon}>{displayLabel}</Tag>;
  return !operation && state === 'finished' && hasPendingOperations
    ? <Tooltip title={`${runEndLabel({ state, isPoolMigration })}，仍有文件处理中或结果待确认。`} trigger={['hover', 'focus']}>
      <span tabIndex={0}>{status}</span>
    </Tooltip>
    : status;
}

const datetime = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
});

export function executionTime(time: string | number | null | undefined) {
  if (time == null) return EMPTY_TEXT;
  const date = new Date(time);
  return Number.isNaN(date.getTime()) ? EMPTY_TEXT : datetime.format(date).replace(/\//g, '-');
}

export function executionElapsed(start: string | null, end: string | null | undefined) {
  if (!start || !end) return EMPTY_TEXT;
  const seconds = Math.floor((Date.parse(end) - Date.parse(start)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 0) return EMPTY_TEXT;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  return [hours ? `${hours} 小时` : '', minutes ? `${minutes} 分` : '', seconds % 60 ? `${seconds % 60} 秒` : '']
    .filter(Boolean).join(' ') || '0 秒';
}

export function logicalBytes(value: string | null) {
  return value === null ? EMPTY_TEXT : `${BigInt(value).toLocaleString('en-US')} B`;
}

export function FileBytes({ value, unitClassName }: { value: string | null; unitClassName?: string }) {
  const exact = logicalBytes(value);
  if (value === null) return exact;
  const readable = formatCapacityBytes(Number(value));
  const unitOffset = readable.lastIndexOf(' ');
  const content = unitClassName && unitOffset >= 0
    ? <>{readable.slice(0, unitOffset + 1)}<span className={unitClassName}>{readable.slice(unitOffset + 1)}</span></>
    : readable;
  if (readable === exact) return content;
  return (
    <Tooltip title={exact} trigger={['hover', 'focus']}>
      <span className="rbh-run-byte-value" tabIndex={0}>{content}</span>
    </Tooltip>
  );
}

export function executionMode(mode: string | null, isPoolMigration?: boolean) {
  if (mode === 'enforced') return isPoolMigration ? '实际迁移' : '实际执行';
  if (mode === 'preview') return '只评估';
  return mode ?? EMPTY_TEXT;
}

export function ExecutionModeTag({ mode, isPoolMigration, triggerStyle = false }: { mode: string | null; isPoolMigration?: boolean; triggerStyle?: boolean }) {
  const palette = mode === 'enforced'
    ? { color: '#2a68bf', background: '#f0f6ff', borderColor: '#bad3f5' }
    : mode === 'preview' ? { color: '#722ed1', background: '#f9f0ff', borderColor: '#d3adf7' } : {};
  return <Tag color={mode === 'enforced' ? 'blue' : mode === 'preview' ? 'purple' : undefined}
    style={{ margin: 0, fontSize: 12, fontWeight: triggerStyle ? 600 : 400, lineHeight: '20px',
      padding: triggerStyle ? '0 8px' : '0 7px', borderRadius: 4, borderStyle: 'solid', borderWidth: 1, ...palette,
      ...(triggerStyle ? { borderColor: 'transparent', background: mode === 'enforced' ? '#eaf2ff' : mode === 'preview' ? '#f3edff' : undefined } : {}) }}>
    {executionMode(mode, isPoolMigration)}
  </Tag>;
}

export function executionTrigger({ triggerSource }: Pick<RunHistory, 'triggerSource'>) {
  return triggerSource === 'scheduled' ? '自动触发' : '手动触发';
}

export function LatestRunLink({ run, inline = false, showTime = true }: { run?: LatestRun; inline?: boolean; showTime?: boolean }) {
  if (!run) return <Typography.Text type="secondary">暂无运行记录</Typography.Text>;
  const started = showTime && run.startedAt &&
    <Typography.Text type="secondary">评估完成 {executionTime(run.startedAt)}</Typography.Text>;
  const status = <ExecutionStatus state={run.state} reason={run.reason} hasPendingOperations={run.hasPendingOperations} />;
  if (inline) {
    return (
      <Flex gap={8} align="center" wrap>
        <Link to={runDetailsPath(run.id)}>查看记录</Link>
        {status}
        {started}
      </Flex>
    );
  }
  return (
    <Flex gap={6} vertical>
      <Flex gap={8} align="center" wrap>
        <Link to={runDetailsPath(run.id)}>查看记录</Link>
        {status}
      </Flex>
      {started}
    </Flex>
  );
}

// 历史修订可能缺少执行模式，已记录的文件操作优先决定展示。
export function isPreviewOnlyRun(run: RunHistory) {
  return (run.activationMode === 'preview' || run.state === 'previewed')
    && (run.operationResults?.matchedCount ?? 0) === 0;
}

/** Uses existing run fields to identify admission into migration processing, not the first actual file move. */
export function hasReachedMigration(run: RunHistory) {
  return (run.operationResults?.matchedCount ?? 0) > 0
    || (run.activationMode === 'enforced' && (Boolean(run.startedAt) || run.state === 'running'));
}
