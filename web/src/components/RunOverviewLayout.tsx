import { Link } from '@umijs/max';
import { Alert, Button, Flex } from 'antd';
import { useCallback, type ReactNode } from 'react';
import { policyPoolPair } from '@/domain/tieringPolicy';
import type { RunDetail } from '@/services/executions';
import { getPolicy } from '@/services/policies';
import { filesystemDetailsPath } from '@/services/tiering';
import { useInventory } from '@/services/useInventory';
import { executionMode } from './ExecutionStatus';
import { PolicyMigrationDirection } from './PolicyConfiguration';
import RunOverviewNotice from './RunOverviewNotice';

function RunExecutionContext({ run }: { run: RunDetail }) {
  const { policyIdExact: policyId, revisionExact: revision, isPoolMigration } = run;
  // 迁移方向和文件系统都来自执行时的修订，不能用最新策略覆盖历史配置。
  const load = useCallback(async (signal: AbortSignal) => {
    if (!isPoolMigration) return null;
    try {
      const policy = await getPolicy(policyId, signal, revision);
      if (policy.idExact !== policyId || policy.revisionExact !== revision) {
        throw new Error('服务返回的策略修订与执行记录不符。');
      }
      return { direction: policyPoolPair(policy.definition), filesystem: policy.definition.spec.target.filesystem };
    } catch (error: unknown) {
      if ((error as { response?: { status?: number } } | null)?.response?.status === 404) return null;
      throw error;
    }
  }, [policyId, revision, isPoolMigration]);
  const { state, refresh } = useInventory(load);
  const target = state.status === 'ready' ? state.data : null;
  const policyMode = run.policyMode === 'one_shot' ? '一次性' : run.policyMode === 'continuous' ? '持续运行' : run.policyMode;
  return <>
    {isPoolMigration && state.status === 'ready' && !target &&
      <Alert showIcon type="info" message="执行时的策略修订不可用" />}
    {state.status === 'error' && <Alert showIcon type="warning" message="读取执行时的策略修订失败"
      description={state.message} action={<Button size="small" aria-label="重试读取策略修订" onClick={refresh}>重试</Button>} />}
    {target?.direction && <section className="rbh-run-direction">
      <h2>迁移方向</h2>
      <PolicyMigrationDirection {...target.direction} />
    </section>}
    <dl className="rbh-run-context">
      {target?.filesystem && <div>
        <dt>文件系统：</dt>
        <dd><Link to={filesystemDetailsPath(target.filesystem)}>{target.filesystem}</Link></dd>
      </div>}
      <div><dt>执行模式：</dt><dd>{executionMode(run.activationMode, isPoolMigration)}</dd></div>
      {policyMode && <div><dt>策略模式：</dt><dd>{policyMode}</dd></div>}
    </dl>
  </>;
}

export default function RunOverviewLayout({ run, main, timeline, top }: { run: RunDetail; main: ReactNode; timeline: ReactNode; top?: ReactNode }) {
  return <Flex vertical gap={4} className="rbh-run-overview rbh-run-overview-redesign rbh-run-overview-shell">
    <RunOverviewNotice run={run} />
    {top}
    <div className="rbh-run-overview-layout">
      <Flex vertical gap={16} className="rbh-run-overview-main">{main}</Flex>
      <aside className="rbh-run-overview-aside" aria-label="执行进程">
        <RunExecutionContext key={`${run.policyIdExact}:${run.revisionExact}`} run={run} />
        {timeline}
      </aside>
    </div>
  </Flex>;
}
