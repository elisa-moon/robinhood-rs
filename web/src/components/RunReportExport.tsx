import { Button, message, Tooltip } from 'antd';
import { downloadZip } from 'client-zip';
import { useState } from 'react';
import { runReportUrl } from '@/services/executions';

export const reportTooltip = '下载运行报告和异常报告（ZIP）';

// 逐份读取原始响应，避免占用两个导出名额，也不解析、重写报告中的大整数。
async function* reportFiles(id: string) {
  for (const exceptionsOnly of [false, true]) {
    const input = await fetch(runReportUrl(id, exceptionsOnly ? { exceptionsOnly: true } : {}));
    if (!input.ok || !input.body || !input.headers.get('Content-Type')?.startsWith('application/json')) {
      throw new Error('报告下载失败');
    }
    yield { name: exceptionsOnly ? `run-${id}-exceptions.json` : `run-${id}.json`, input };
  }
}

export async function downloadRunReports(id: string) {
  try {
    const archive = await downloadZip(reportFiles(id), { compress: true }).blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(archive);
    link.download = `run-${id}-reports.zip`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
  } catch {
    void message.error(`执行记录 #${id} 的报告导出失败，请重试。`);
  }
}

export default function RunReportExport({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);

  async function download() {
    if (busy) return;
    setBusy(true);
    await downloadRunReports(id).finally(() => setBusy(false));
  }

  return (
    <Tooltip title={reportTooltip}>
      <Button type="link" size="small" style={{ paddingInline: 0 }} loading={busy} onClick={download}>
        {busy ? '导出中' : '导出报告'}
      </Button>
    </Tooltip>
  );
}
