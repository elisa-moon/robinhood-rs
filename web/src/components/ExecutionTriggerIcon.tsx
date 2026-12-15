import { ClockCircleOutlined } from '@ant-design/icons';

export default function ExecutionTriggerIcon({ source, size }: { source?: string; size?: number }) {
  return source === 'scheduled' ? <ClockCircleOutlined aria-hidden style={size ? { fontSize: size } : undefined} />
    : <svg width={size ?? 15} height={size ?? 15} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 13V4a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v5-2a1.5 1.5 0 0 1 3 0v6c0 4-2 6-6 6h-1c-2 0-3.5-1-5-3l-4-5a1.6 1.6 0 0 1 2.4-2L8 13Z" />
    </svg>;
}
