import { InfoCircleOutlined } from '@ant-design/icons';
import { Card, Flex, Tooltip, Typography } from 'antd';
import { DirectoryScopeResults } from '@/components/PolicyPreviewResult';
import type { RunDetail } from '@/services/executions';
import { FileBytes, isActiveRun } from './ExecutionStatus';

export default function RunEvaluationCard({ run, showScopeWithoutCandidates = false }: {
  run: RunDetail; showScopeWithoutCandidates?: boolean;
}) {
  return <Card className="rbh-card rbh-overview-card rbh-run-evaluation" title={<h2 className="rbh-run-section-title rbh-run-info-title">评估结果
    <Tooltip title={run.isPoolMigration ? '符合迁移规则的候选文件统计。' : '符合规则的候选文件统计。'} trigger={['hover', 'focus']}>
      <span className="rbh-run-info-icon" tabIndex={0} role="img" aria-label="评估结果说明"><InfoCircleOutlined aria-hidden /></span>
    </Tooltip>
  </h2>}>
    <Flex vertical gap={16}>
      {run.candidateCount == null ? <Typography.Text type="secondary">
        {isActiveRun(run.state) ? '等待评估结果。' : '本轮没有评估结果。'}
      </Typography.Text> : <dl className="rbh-overview-candidates">
        <div><dt>候选文件数</dt><dd>{run.candidateCount.toLocaleString('zh-CN')} <small>个</small></dd></div>
        <div><dt>候选文件总大小</dt><dd><FileBytes value={run.estimatedBytesExact} /></dd></div>
      </dl>}
      {run.directoryScope && (run.candidateCount != null || showScopeWithoutCandidates) && <div className="rbh-run-scope">
        <h3 className="rbh-run-section-title">目录范围检查</h3>
        <DirectoryScopeResults scope={run.directoryScope} rowLayout />
      </div>}
    </Flex>
  </Card>;
}
