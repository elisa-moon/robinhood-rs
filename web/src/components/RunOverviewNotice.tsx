import { InfoCircleOutlined, WarningOutlined } from '@ant-design/icons';
import type { RunDetail } from '@/services/executions';
import { isPreviewOnlyRun } from './ExecutionStatus';
import { getRunReason, type RunReason } from './runOverviewReason';

const noticeLabels = { info: '提示', warning: '执行受阻', error: '执行故障' };
const beforeMigration = '当前评估尚未完成，未进入迁移阶段。';

function sentence(...parts: (string | undefined)[]) {
  return parts.filter(Boolean).join('，') + '。';
}

function overviewMessage(run: RunDetail, reason?: RunReason) {
  const { state, startedAt, isPoolMigration } = run;
  const preview = isPreviewOnlyRun(run);
  const migration = isPoolMigration && !preview;
  const evaluated = Boolean(startedAt) || (run.operationResults?.matchedCount ?? 0) > 0;
  const evaluation = evaluated ? '评估已完成' : '评估尚未完成';
  const { code, text } = reason ?? {};

  if (state === 'paused') {
    const manual = code === 'paused_by_operator';
    if (isPoolMigration && !evaluated) {
      return sentence(text, evaluation, manual ? undefined : '执行已暂停') + '恢复后将继续评估。';
    }
    if (migration && evaluated) {
      if (manual) return '评估已完成，操作员已暂停后续迁移处理。';
      if (code === 'error_rate_limit') return sentence(evaluation) + sentence(text, '系统已暂停后续迁移处理');
      return sentence(evaluation, text, '已暂停后续迁移处理');
    }
    return sentence(evaluation, text, manual ? undefined : '执行已暂停',
      isPoolMigration ? undefined : evaluated ? '文件操作尚未完成' : '未执行文件操作');
  }

  if (state === 'deferred') {
    const deferred = sentence(text, '执行已暂缓');
    if (migration) {
      if (!evaluated) return deferred + beforeMigration;
      return text ? sentence(evaluation) + sentence(text, '后续迁移已暂缓') : sentence(evaluation, '后续迁移已暂缓');
    }
    const sourceCheck = code === 'source_pool_below_high_watermark' || code === 'source_pool_capacity_unavailable';
    if (isPoolMigration && !evaluated) {
      return sourceCheck ? deferred + sentence(evaluation) : sentence(evaluation) + deferred;
    }
    const stage = !evaluated && sourceCheck ? [text, evaluation] : [evaluation, text];
    const impact = isPoolMigration ? undefined : evaluated ? '文件操作尚未完成' : '未执行文件操作';
    return sentence(...stage, '执行已暂缓', impact);
  }

  if (state === 'cancelled') {
    const cancelled = code === 'cancelled_by_operator' ? undefined : '执行已取消';
    if (!evaluated && migration) return sentence(text, cancelled) + beforeMigration;
    if (isPoolMigration && (code === 'policy_revision_inactive' || code === 'policy_deleted')) {
      if (!evaluated) return sentence(text, cancelled) + sentence(evaluation);
      if (migration) return sentence(evaluation) + sentence(text, cancelled, '后续不再安排新迁移');
    }
    if (evaluated) {
      return sentence(evaluation, text, cancelled, migration ? '后续不再安排新迁移' : undefined);
    }
    return sentence(text, evaluation, cancelled, isPoolMigration ? undefined : '未执行文件操作');
  }

  if (preview) {
    if (!isPoolMigration) return sentence(text, '本次执行仅评估', '未执行文件操作');
    if (state === 'queued' && !evaluated) return '当前等待评估';
    if (state === 'previewed') {
      const message = '「只评估」模式下不会执行文件迁移。';
      return text ? sentence(text) + message : message;
    }
    if (evaluated) return sentence(evaluation, text) + '「只评估」模式下不执行文件迁移。';
    return sentence(text, '当前为「只评估」模式', '评估完成后不会执行迁移');
  }
  if (state === 'queued') {
    if (!isPoolMigration) return sentence(text, '等评估结束后', '才能执行文件操作');
    return sentence(text, text ? '当前等待评估结束' : '当前先等待评估结束', '之后才能执行迁移任务');
  }
  if (state === 'running') {
    if (!isPoolMigration) return sentence('文件操作处理中', text);
    if (code === 'migration_reconciliation_pending') return sentence(text);
    if (!evaluated) return sentence('正在处理迁移任务', text);
    return sentence(evaluation, text ?? '已进入迁移处理阶段');
  }
}

export function getRunOverviewNotice(run: RunDetail) {
  if (run.state === 'finished') return;
  const reason = getRunReason(run);
  const message = overviewMessage(run, reason?.code ? reason : undefined);
  if (!message) return;
  return {
    message: reason && !reason.code ? `${message} 原因：${reason.text}` : message,
    tone: reason?.tone ?? 'info',
  };
}

export default function RunOverviewNotice({ run }: { run: RunDetail }) {
  const notice = getRunOverviewNotice(run);
  if (!notice) return null;
  const { tone } = notice;
  const Icon = tone === 'info' ? InfoCircleOutlined : WarningOutlined;
  return <div className="rbh-run-overview-notice" data-tone={tone}
    role="status" aria-label={noticeLabels[tone]} aria-atomic="true">
    <Icon className="rbh-run-notice-icon" aria-hidden />
    <div className="rbh-run-notice-message">{notice.message}</div>
  </div>;
}
