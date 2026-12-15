import type { RunDetail } from '@/services/executions';
import { fileResultReason } from './RunResults';

export type RunReason = { tone: 'info' | 'warning' | 'error'; code: string; text: string };

// 只取执行记录的原因。每条说明作为正文的一部分，阶段和后续影响由总览补充。
const infoReasons = new Map([
  ['paused_by_operator', '操作员已暂停执行'],
  ['cancelled_by_operator', '操作员已取消执行'],
  ['migration_preflight_pending', '仍有文件在等待迁移前检查结果'],
  ['migration_preflight_tick_budget', '本次检查时间额度已用完，仍有文件在等待下一批迁移前检查'],
  ['migration_preflight_busy', '迁移前检查资源繁忙，仍有文件在等待检查结果'],
  ['filesystem_migration_busy', '迁移并发名额已满，正在等待其他迁移完成后处理下一批文件'],
  ['migration_reconciliation_pending', '不再安排新迁移，正在确认迁移结果'],
  ['filesystem_hsm_outstanding_limit', '正在等待其他 Lustre 操作完成'],
  ['native_hsm_reconciliation_pending', '正在确认此前的 Lustre 操作结果'],
  ['source_pool_low_watermark_reached', '源池使用率已降到停止阈值，已停止安排新迁移'],
  ['policy_run_budget', '已达到本次执行上限'],
]);

const blockedReasons = new Map([
  ['source_pool_below_high_watermark', '源池使用率未达到启动阈值'],
  ['admission_window_closed', '当前不在允许执行的时间段内'],
  ['policy_deleted', '策略已删除'],
  ['policy_revision_inactive', '执行所用的策略版本已失效'],
]);

const faultReasons = new Map([
  ['error_rate_limit', '失败数和失败比例达到暂停阈值'],
  ['source_pool_capacity_unavailable', '暂时无法获取源池使用率'],
  ['execution_backend_unavailable', 'Lustre 执行器不可用'],
  ['registered_mount_source_changed', '文件系统的挂载来源发生变化'],
  ['filesystem_not_configured', '服务未配置此文件系统'],
  ['permit_store_requires_synchronous_commit', '数据库未开启同步提交'],
  ['heat_not_configured', '此文件系统未配置读取热度统计'],
]);

const targetPoolFaults = new Set([
  'target_pool_free_space_below_minimum',
  'target_pool_capacity_unavailable',
  'target_pool_has_insufficient_osts',
]);

// 历史执行记录只有顶层 reason 字符串，部分校验没有独立的原因码。
// 这些匹配只用于展示兼容，不能用于控制执行。未知格式按无已知原因处理。
const validationReasons = new Map([
  ['spec.target.filesystem is not registered:', '目标文件系统尚未注册'],
  ['spec.target.filesystem does not support Lustre HSM:', '目标文件系统不支持 Lustre HSM'],
  ['lustre.pool_migrate requires filesystem stripe and OST capabilities', '文件系统缺少迁移所需的条带或 OST 能力'],
  ['lustre.pool_migrate mount ', '无法打开 Lustre 挂载目录'],
  ['spec.target.directoryScope root FID:', '无法获取目录范围根目录的文件标识'],
  ['lustre.pool_migrate stripeCount exceeds target pool membership', '配置的条带数超过目标池的 OST 数量'],
  ['execution admissionWindow:', '无法解析策略允许执行的时间段'],
  ['admissionWindow intervals require days and distinct start/end times', '执行时段需要指定日期，且开始和结束时间不能相同'],
  ['namespace root FID:', '无法获取命名空间根目录的文件标识'],
]);

export function getRunReason(run: Pick<RunDetail, 'state' | 'reason'>): RunReason | undefined {
  const code = run.reason?.trim();
  // 恢复是一次控制操作，当前进度由执行状态决定。
  if (!code || code === 'resumed_by_operator') return;
  const info = infoReasons.get(code);
  if (info) return { tone: 'info', code, text: info };
  const blocked = blockedReasons.get(code);
  if (blocked) return { tone: 'warning', code, text: blocked };
  const fault = faultReasons.get(code);
  if (fault) return { tone: 'error', code, text: fault };
  if (targetPoolFaults.has(code)) return { tone: 'error', code, text: fileResultReason(code) };
  if (run.state === 'deferred') {
    for (const [prefix, text] of validationReasons) {
      if (code.startsWith(prefix)) return { tone: 'error', code, text };
    }
  }
  // 未知技术码只显示阶段，中文说明作为纯文本渲染。
  if (/\p{Script=Han}/u.test(code)) {
    const text = code.replace(/^原因[：:]\s*/, '').replace(/[。；，]+$/, '');
    if (text && !/^(操作员)?已恢复(?:运行|执行)$/.test(text)) return { tone: 'info', code, text };
  }
}
