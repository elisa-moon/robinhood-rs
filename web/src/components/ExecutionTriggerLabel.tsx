import type { RunHistory } from '@/services/executions';
import { executionTrigger } from './ExecutionStatus';
import ExecutionTriggerIcon from './ExecutionTriggerIcon';
import './execution-trigger.css';

export default function ExecutionTriggerLabel({ source }: { source: RunHistory['triggerSource'] }) {
  return <span className="rbh-execution-trigger" data-trigger={source}>
    <span className="rbh-execution-trigger-icon"><ExecutionTriggerIcon source={source} size={12.5} /></span>
    <span>{executionTrigger({ triggerSource: source })}</span>
  </span>;
}
