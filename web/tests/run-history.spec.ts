import { readFile } from 'node:fs/promises';
import { devices, expect, test } from '@playwright/test';
import { drawerTitle } from './page-title';
import { controlPolicyEvents, installMockEventSource } from './resource-events';

// 列表页与详情抽屉订阅 /api/policies/events：静态服务没有该端点，统一用可控桩替代。
test.beforeEach(async ({ page }) => { await installMockEventSource(page); });

/** 500ms 稳定窗口：确认没有迟到的重复请求。 */
const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

/** 两段式计数：先等到达期望值，再用稳定窗口确认没有被后续请求改写。 */
async function expectSettledCount(read: () => number, expected: number) {
  await expect.poll(read).toBe(expected);
  await settle();
  expect(read()).toBe(expected);
}

const run = {
  idExact: '9007199254740993', policyIdExact: '42', revisionExact: '3', policyName: '执行时的策略',
  state: 'finished', reason: null, candidateCount: 105,
  estimatedBytesExact: '9007199254740993', triggerSource: 'manual',
  createdAt: '2026-11-28T06:15:00Z', startedAt: null, activationMode: 'enforced',
  policyMode: 'continuous', isPoolMigration: true,
};
const file = {
  idExact: '9007199254740995', filesystem: 'lab-a', fid: '[0x200000401:0x67:0x0]',
  action: 'lustre.pool_migrate', attempted: true, sizeExact: '9007199254740993',
  migrationPlan: { sourcePool: 'hot', targetPool: 'cold', stripeCount: 2, stripeSize: 1048576 },
  acceptedAt: null, finishedAt: null, lastCheckedAt: null,
};
const evidence = { source: 'lustre_layout', pool: 'cold', ostIndices: [8, 9], observedAtMicros: 1795852800000000 };

test('execution history opens a pinned run and refreshes operations after dispatch ends', async ({ page }) => {
  test.setTimeout(60_000);
  let reconciled = false;
  let failMetadata = false;
  let runQueries = 0;
  let summaryQueries = 0;
  let listQueries = 0;
  const listRequests: URLSearchParams[] = [];
  const results = () => ({
    matchedCount: 2,
    pendingCount: reconciled ? 0 : 1,
    completedLogicalBytes: reconciled ? file.sizeExact : '0',
    byState: { failed: 1, [reconciled ? 'completed' : 'unknown']: 1 },
  });
  await page.route('**/api/runs/summary', (route) => {
    summaryQueries += 1;
    return route.fulfill({ json: {
      total: 0, queued: 0, running: 0, paused: 0, ended: 0,
      exceptionRuns: 0, completedObjects: 0, failedObjects: 0, completedLastDay: 0,
      completedLogicalBytes: '0',
    } });
  });
  await page.route(/\/api\/runs(?:\?|$)/, (route) => {
    listQueries += 1;
    const filters = new URL(route.request().url()).searchParams;
    listRequests.push(filters);
    if (filters.get('page') === '2') {
      expect(filters.get('page')).toBe('2');
      expect(filters.get('policyName')).toBe('执行时');
    }
    return route.fulfill({ json: {
      items: [filters.get('page') === '2' ? { ...run, idExact: '401' } : {
        ...run, hasPendingOperations: !reconciled, operationResults: results(),
      }],
      total: filters.has('runId') ? '1' : '11', nextCursor: null,
    } });
  });
  await page.route(`**/api/runs/${run.idExact}`, (route) => {
    runQueries++;
    if (failMetadata) return route.fulfill({ status: 503, json: { error: '暂时无法读取运行' } });
    return route.fulfill({ json: {
      ...run, candidateCount: 1, finishedAt: '2026-11-28T06:16:00Z',
      hasPendingOperations: !reconciled, operationResults: results(),
      directoryScope: { excludedByReason: { link_outside_scope: 3 }, deferredByReason: { incomplete_link_evidence: 1 } },
    } });
  });
  await page.route(`**/api/runs/${run.idExact}/telemetry`, (route) => route.fulfill({
    json: { controls: [], completions: [] },
  }));
  await page.route((url) => url.pathname === `/api/runs/${run.idExact}/operations/summary`, (route) =>
    route.fulfill({ json: { ...results(), byReason: [] } }),
  );
  await page.route((url) => url.pathname === `/api/runs/${run.idExact}/operations`, (route) => {
    const filters = new URL(route.request().url()).searchParams;
    if (filters.has('fid')) {
      expect(filters.get('fid')).toBe(file.fid);
      expect(filters.get('reason')).toBeNull();
    }
    const after = filters.get('afterId');
    if (after) expect(after).toBe('9007199254740994');
    const first = !after && !filters.has('fid');
    return route.fulfill({ json: {
      items: [first ? { ...file, idExact: '9007199254740994', fid: '[0x200000401:0x66:0x0]',
        state: 'failed', reason: 'layout_swap_failed', completionEvidence: null } : { ...file, state: reconciled ? 'completed' : 'unknown',
        reason: reconciled ? null : 'migration_reconcile_pending',
        completionEvidence: reconciled ? evidence : null }],
      nextCursor: first ? '9007199254740994' : null,
    } });
  });
  await page.goto('/console/#/policies');
  await page.getByRole('link', { name: '执行记录', exact: true }).click();
  await page.getByLabel('策略名称或修订版本').fill('执行时');
  const firstPageResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/runs' && url.searchParams.get('policyName') === '执行时';
  });
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await firstPageResponse;

  // 下一页 → 上一页：页码与行内容回到第 1 页，每一步只发一次列表请求。
  const firstPageReads = listQueries;
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '2' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '401', exact: true })).toBeVisible();
  await expectSettledCount(() => listQueries, firstPageReads + 1);

  const secondPageReads = listQueries;
  await page.getByRole('button', { name: '上一页' }).click();
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '1' })).toBeVisible();
  await expect(page.getByRole('cell', { name: `${run.idExact}`, exact: true })).toBeVisible();
  const pendingRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: run.idExact, exact: true }) });
  await expect(pendingRow).toContainText('已结束');
  await expect(pendingRow).toContainText('异常 2');
  await pendingRow.getByRole('button', { name: '查看其他迁移指标' }).hover();
  const summaryTable = page.locator('.rbh-migration-summary');
  for (const label of ['失败', '结果待确认']) {
    await expect(summaryTable.getByRole('row').filter({ hasText: label }).getByRole('cell').last()).toHaveText('1');
  }
  await page.mouse.move(0, 0);
  await expect(pendingRow.getByText('处理中', { exact: false })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: '401', exact: true })).toHaveCount(0);
  // 回退只补一次首页请求（不是重复请求首页）+ 不带 beforeId。
  await expectSettledCount(() => listQueries, secondPageReads + 1);
  expect(listRequests.at(-1)?.get('page')).toBe('1');

  // 回到第 2 页，供「页头刷新回第 1 页」的断言使用。
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.getByRole('cell', { name: '401', exact: true })).toBeVisible();

  // 页头「刷新」是唯一刷新入口：一次同时取统计与列表，列表回到第 1 页。
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toHaveCount(1);
  // 刷新已合并到页头单入口，列表底部不再有第二个「刷新列表」。
  await expect(page.getByRole('button', { name: '刷新列表' })).toHaveCount(0);
  const summaryReads = summaryQueries;
  const listReads = listQueries;
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await expect(page.getByRole('cell', { name: `${run.idExact}`, exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '401', exact: true })).toHaveCount(0);
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '1' })).toBeVisible();
  await expectSettledCount(() => summaryQueries, summaryReads + 1);
  await expectSettledCount(() => listQueries, listReads + 1);
  // 任务 37：页标题 / 统计条 / toolbar / 表格左边缘同一条 16px 基线。
  const [runsTitleBox, runsStatsBox, runsToolbarBox, runsTableBox] = await Promise.all([
    page.locator('.ant-page-header-heading-title').boundingBox(),
    page.locator('.rbh-stat-inline').boundingBox(),
    page.locator('.rbh-runs-table .ant-pro-table-list-toolbar').boundingBox(),
    page.locator('.rbh-runs-table .ant-table').first().boundingBox(),
  ]);
  for (const box of [runsTitleBox, runsStatsBox, runsToolbarBox, runsTableBox]) expect(box).not.toBeNull();
  expect(runsStatsBox!.x).toBe(runsTitleBox!.x);
  expect(runsToolbarBox!.x).toBe(runsTitleBox!.x);
  expect(runsTableBox!.x).toBe(runsTitleBox!.x);

  const listReadsBeforeOpen = listQueries;
  await expect(page.getByRole('columnheader', { name: '操作', exact: true })).toBeVisible();
  const idCell = pendingRow.getByRole('cell', { name: run.idExact, exact: true });
  await expect(idCell.getByRole('link')).toHaveCount(0);
  const listUrl = page.url();
  await idCell.click();
  await expect(page).toHaveURL(listUrl);
  await pendingRow.locator('a[href*="#/runs/"]').first().click();
  // 运行详情不再是整页：列表之上打开 1000 抽屉，URL 落到 /runs/<id> 并保留列表筛选（policyName）。
  const detail = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detail).toBeVisible();
  // 头部以执行时的策略及修订版为唯一标题，fixture 无 startedAt，不拼假时间。
  const detailHeader = detail.locator('.rbh-drawer-detail-header');
  await expect(detailHeader.locator('.rbh-drawer-detail-icon')).toHaveCount(1);
  await expect(detailHeader.getByRole('heading', { name: `${run.policyName} 修订 ${run.revisionExact}`, exact: true })).toHaveCount(1);
  await expect(detailHeader.locator('.rbh-drawer-detail-title')).toHaveText(`${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detailHeader.locator('.rbh-drawer-detail-subtitle')).toContainText('手动触发实际迁移');
  await expect(detailHeader.locator('time')).toHaveAttribute('datetime', run.createdAt);
  await expect(detailHeader.getByRole('button')).toHaveCount(1);
  await expect(detailHeader.getByRole('button', { name: '关闭抽屉' })).toBeVisible();
  await expect(detailHeader.locator('.rbh-drawer-detail-title').getByRole('link')).toHaveCount(0);
  await expect(detailHeader.getByRole('link', { name: '查看全部执行记录', exact: true })).toHaveAttribute('href', '#/runs?policyId=42');
  await expect(detail.locator('.rbh-detail-meta').getByRole('link', { name: '查看全部执行记录', exact: true })).toHaveCount(0);
  await expect(detail.getByRole('link', { name: '查看策略修订' })).toHaveAttribute(
    'href', `#/policies/${run.policyIdExact}/revisions/${run.revisionExact}`,
  );
  await expect(detail.getByRole('button', { name: '刷新运行', exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/runs/${run.idExact}\\?policyName=`));
  // 任务 37：运行详情内容浅灰底 + 单白卡；分区标题距抽屉边界约 32px，卡片只留 1px 分隔线。
  const runContent = detail.locator('.rbh-drawer-detail-content');
  await expect(detail.locator('.rbh-drawer-detail-body'))
    .toHaveCSS('background-color', 'rgb(247, 247, 247)');
  await expect(runContent).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  const report = runContent.locator('.rbh-finished-report');
  await expect(report.locator('h2')).toHaveText(['运行报告', '异常报告']);
  await expect.poll(() => report.locator('h2').first().evaluate((title) => {
    const drawer = title.closest('[role="dialog"]');
    if (!drawer) return Infinity;
    return Math.abs(title.getBoundingClientRect().x - drawer.getBoundingClientRect().x - 32);
  })).toBeLessThanOrEqual(2);
  // 列表与详情路由复用同一实例：打开详情不重取列表。
  await expectSettledCount(() => listQueries, listReadsBeforeOpen);
  await expect(detailHeader).toContainText('已结束');
  await expect(report.locator('button[data-state="unknown"]')).toContainText('1 个');
  const logicalSize = detail.getByText('8 PiB', { exact: true });
  await expect(logicalSize).toBeVisible();
  await logicalSize.focus();
  await expect(page.getByRole('tooltip')).toHaveText('9,007,199,254,740,993 B');
  await expect(runContent.getByRole('heading', { name: '执行进程' })).toBeVisible();
  const runMetadata = detail.locator('.rbh-run-context');
  for (const [label, value] of [['执行模式', '实际迁移'], ['策略模式', '持续运行']]) {
    await expect(runMetadata.getByText(`${label}：`, { exact: true }).locator('..')).toHaveText(`${label}：${value}`);
  }
  await expect(detailHeader.locator('.rbh-execution-trigger')).toHaveText('手动触发');
  await expect(runContent.getByRole('heading', { name: '运行信息', exact: true })).toHaveCount(0);
  await expect(report.locator('.rbh-report-summary .rbh-report-metric').first()).toContainText('2 个');
  await expect(report.locator('button[data-state="failed"]')).toContainText('1 个');
  await expect(runContent.getByText('链接位于范围外')).toBeVisible();
  await expect.poll(() => detail.getByRole('tabpanel', { name: '总览' })
    .evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(runContent.getByText('候选文件数', { exact: true }).locator('..')).toContainText('1 个');
  await detail.getByRole('tab', { name: '迁移记录' }).click();
  await expect(page).toHaveURL(new RegExp(`#/runs/${run.idExact}\\?policyName=.*tab=operations`));
  await expect(detail.getByRole('link', { name: '查看策略修订' })).toBeVisible();
  // 文件名固定在最左侧，文件大小紧随其后。
  const operationTable = detail.locator('.console-table .ant-table');
  await expect(operationTable.getByRole('columnheader')).toHaveText([
    '文件', '文件大小', '路径', '处理方式', '处理结果', '原因', 'FID / 文件系统',
  ]);
  const operationFixedHeaders = operationTable.locator('.ant-table-thead .ant-table-cell-fix-left');
  await expect(operationFixedHeaders).toHaveCount(1);
  await expect(operationFixedHeaders).toHaveText('文件');
  await operationTable.getByRole('columnheader', { name: /FID/ }).locator('.ant-table-filter-trigger').click();
  await page.getByLabel('文件 FID').fill(file.fid);
  await page.getByLabel('文件 FID').press('Enter');
  await expect(detail.getByText(`FID：${file.fid}`, { exact: true })).toBeVisible();
  await expect(detail.getByRole('row').filter({ hasText: file.fid })).toContainText('结果待确认');
  await expect(detail.getByText('正在确认迁移结果', { exact: true })).toBeVisible();

  await page.reload();
  await expect(detail).toBeVisible();
  await expect(detail.getByRole('tab', { name: '迁移记录' })).toHaveAttribute('aria-selected', 'true');
  await expect(detail.getByText(`FID：${file.fid}`, { exact: true })).toBeVisible();
  await detail.getByRole('tab', { name: '总览' }).click();
  await expect(page).toHaveURL(/[?&]fid=/);
  await report.locator('button[data-state="failed"]').click();
  await expect(page).toHaveURL(/operationState=failed/);
  await expect(page).not.toHaveURL(/[?&]fid=/);
  await detail.getByRole('button', { name: '重置筛选' }).click();
  await detail.getByRole('button', { name: '下一页' }).click();
  await expect(detail.getByRole('row').filter({ hasText: file.fid })).toContainText('结果待确认');
  const autoRefresh = detail.getByRole('checkbox', { name: '自动刷新' });
  await expect(autoRefresh).toBeChecked();
  await autoRefresh.uncheck();
  const initialReads = runQueries;
  reconciled = true;
  failMetadata = true;
  // 停止自动刷新后仍可手动补读，运行状态读取失败时保留上次数据和当前页。
  await detail.getByRole('button', { name: '刷新运行', exact: true }).click();
  await expect(detail.getByText('刷新运行状态失败')).toBeVisible();
  await expect(detail.getByRole('row').filter({ hasText: file.fid })).toContainText('已迁移');
  await expect(detail.locator('.ant-pagination-item-active')).toHaveText('2');
  failMetadata = false;
  await autoRefresh.check();
  await expect(detail.getByText('刷新运行状态失败')).toHaveCount(0, { timeout: 12_000 });
  await expect(detail.getByRole('row').filter({ hasText: file.fid })).toContainText('已迁移');
  await expect(detail.locator('.ant-pagination-item-active')).toHaveText('2');
  expect(runQueries).toBeGreaterThan(initialReads);
  await detail.getByRole('button', { name: file.fid, exact: true }).click();
  const details = page.getByRole('dialog', { name: '文件结果' });
  await expect(details).toContainText('计划目标池');
  await expect(details).toContainText('核实时所在池');
  await expect(details).toContainText('8、9');
  await details.press('Escape');
  await detail.getByRole('tab', { name: '总览' }).click();
  await expect(detailHeader).toContainText('已结束');
  await expect(report.locator('button[data-state="unknown"]')).toContainText('0 个');
  await expect(detail.locator('.ant-timeline').getByText('已停止安排新迁移', { exact: true })).toBeVisible();

  const listReadsBeforeClose = listQueries;
  await detail.getByRole('button', { name: '关闭抽屉' }).click();
  await expect(detail).toHaveCount(0);
  // 关闭只剔除抽屉自己的 query，列表筛选完整回到打开前的地址。
  await expect.poll(() => page.url()).toBe(listUrl);
  // 关闭详情统一补偿一次列表刷新（页头刷新之外不重复），稳定窗口内不得再有迟到请求。
  await expectSettledCount(() => listQueries, listReadsBeforeClose + 1);
});

test('a preview run shows evaluation without dispatch on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.route(/\/api\/runs(?:\?|$)/, (route) => route.fulfill({
    json: { items: [], nextCursor: null },
  }));
  await page.route('**/api/runs/summary', (route) => route.fulfill({ json: {
    total: 0, queued: 0, running: 0, paused: 0, ended: 0, exceptionRuns: 0,
    completedObjects: 0, failedObjects: 0, completedLastDay: 0, completedLogicalBytes: '0',
  } }));
  await page.route('**/api/runs/502', (route) => route.fulfill({ json: {
    ...run, idExact: '502', state: 'previewed', activationMode: 'preview', hasPendingOperations: false,
    startedAt: '2026-11-28T06:16:00Z', finishedAt: '2026-11-28T06:16:00Z',
    operationResults: { matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {} },
    directoryScope: { excludedByReason: { link_outside_scope: 3 }, deferredByReason: { incomplete_link_evidence: 1 } },
  } }));
  await page.route('**/api/runs/502/telemetry', (route) => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.route('**/api/policies/42/revisions/3', route => route.fulfill({ status: 404, json: { error: '未模拟' } }));

  await page.goto('/console/#/runs/502');
  const detail = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detail.getByText('「只评估」模式下不会执行文件迁移。', { exact: true })).toBeVisible();
  await expect(detail.getByText('候选文件数', { exact: true }).locator('..')).toContainText('105 个');
  const scope = detail.getByRole('heading', { name: '目录范围检查' }).locator('..');
  await expect(scope.getByText('链接位于范围外', { exact: true }).locator('..').getByRole('definition')).toHaveText('3');
  await expect(scope.getByText('无法确认文件的所有路径', { exact: true }).locator('..').getByRole('definition')).toHaveText('1');
  await expect(scope.locator('summary')).toHaveCount(0);
  await detail.getByRole('img', { name: '评估结果说明' }).focus();
  await expect(page.getByRole('tooltip', { name: '符合迁移规则的候选文件统计。', exact: true })).toBeVisible();
  const subtitle = detail.locator('.rbh-run-subtitle');
  const status = subtitle.locator('.rbh-execution-state-capsule');
  await expect(status).toHaveText('评估完成');
  await expect(status).toHaveCSS('font-weight', '700');
  await expect(subtitle.locator(':scope > *').first()).toHaveText('评估完成');
  await expect(subtitle.locator('.rbh-run-time-description')).toHaveText(/^于 .+ 触发执行$/);
  await expect(detail.locator('.rbh-drawer-detail-header .rbh-execution-trigger')).toHaveText('手动触发');
  await expect(detail.locator('.rbh-run-context')).toHaveText('执行模式：只评估策略模式：持续运行');
  await expect(detail.getByRole('heading', { name: '策略与触发', exact: true })).toHaveCount(0);
  const [noticeBox, statusBox] = await Promise.all([
    detail.getByRole('status', { name: '提示' }).boundingBox(),
    status.boundingBox(),
  ]);
  expect(noticeBox!.y).toBeGreaterThanOrEqual(statusBox!.y + statusBox!.height);
  expect(await subtitle.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(detail.getByRole('button', { name: '刷新执行详情' })).toHaveCount(0);
  await expect(detail.getByRole('progressbar')).toHaveCount(0);
  await expect(detail.getByRole('heading', { name: '文件处理' })).toHaveCount(0);
  await expect(detail.locator('.rbh-capacity-results-card')).toHaveCount(0);
  const panel = detail.getByRole('tabpanel', { name: '总览' });
  expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});

test('an enforced run deferred before evaluation shows why migration did not start', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 0, running: 0, queued: 0, paused: 0, ended: 0, exceptionRuns: 0,
  } }));
  await page.route('**/api/policies/42/revisions/3', route => route.fulfill({ status: 404, json: { error: '未模拟' } }));
  await page.route(/\/api\/runs(?:\?|$)/, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  await page.route('**/api/runs/503', (route) => route.fulfill({ json: {
    ...run, idExact: '503', state: 'deferred', triggerSource: 'scheduled', candidateCount: null,
    estimatedBytesExact: null, reason: 'source_pool_below_high_watermark', hasPendingOperations: false,
    operationResults: { matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {} },
  } }));
  await page.route('**/api/runs/503/telemetry', (route) => route.fulfill({ json: { controls: [], completions: [] } }));

  await page.goto('/console/#/runs/503');
  const detail = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  const notice = detail.getByRole('status', { name: '执行受阻' });
  await expect(notice).toHaveText('源池使用率未达到启动阈值，执行已暂缓。当前评估尚未完成，未进入迁移阶段。');
  await expect(notice.locator('.rbh-run-reason-indicator, [tabindex]')).toHaveCount(0);
  await expect(detail.getByText('本轮没有评估结果。')).toBeVisible();
  await expect(detail.locator('.rbh-finished-report h2')).toHaveText(['运行报告', '异常报告']);
  await expect(detail.locator('.rbh-report-metric strong')).toHaveText(['–', '–', '–']);
  await expect(detail.locator('.rbh-report-exceptions button')).toHaveText(['本轮跳过–', '失败–', '结果待确认–']);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => notice.evaluate(element =>
    element.querySelector('.rbh-run-notice-message')!.clientHeight > 22
    && element.scrollWidth <= element.clientWidth)).toBe(true);
  await expect(notice).toHaveText('源池使用率未达到启动阈值，执行已暂缓。当前评估尚未完成，未进入迁移阶段。');
});

test('clicking a run row opens the detail drawer once and keeps inline links intact', async ({ page }) => {
  const wideId = '18446744073709551615';
  const second = { ...run, idExact: '401', policyIdExact: '43', revisionExact: '1', policyName: '第二条策略',
    state: 'running', isPoolMigration: false, reason: 'filesystem_hsm_outstanding_limit' };
  const detailReads: string[] = [];
  await page.route('**/api/runs/summary', (route) => route.fulfill({ json: {
    total: 0, queued: 0, running: 0, paused: 0, ended: 0,
    exceptionRuns: 0, completedObjects: 0, failedObjects: 0, completedLastDay: 0, completedLogicalBytes: '0',
  } }));
  const listRequests: URLSearchParams[] = [];
  await page.route(/\/api\/runs(?:\?|$)/, (route) => {
    listRequests.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { items: [{ ...run, idExact: wideId, revisionExact: wideId, policyName: 'a'.repeat(253) }, second], nextCursor: null } });
  });
  await page.route((url) => url.pathname !== '/api/runs/summary' && /^\/api\/runs\/[^/]+$/.test(url.pathname), (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop()!;
    detailReads.push(id);
    const source = id === second.idExact ? second : run;
    return route.fulfill({ json: { ...source, idExact: id, hasPendingOperations: false, operationResults: {
      matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {},
    } } });
  });
  await page.route(`**/api/runs/${wideId}/operations/summary`, (route) => route.fulfill({ json: {
    matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {}, byReason: [],
  } }));
  await page.route(`**/api/runs/${wideId}/operations`, (route) => route.fulfill({ json: { items: [], nextCursor: null } }));
  // 行内策略链接会离开执行记录页；这里只 mock 404，避免打到真实后端。
  await page.route('**/api/policies/43/revisions/1', (route) => route.fulfill({ status: 404, json: { error: '未模拟' } }));
  await page.route('**/api/policies/43', (route) => route.fulfill({ status: 404, json: { error: '未模拟' } }));

  await page.goto('/console/#/runs?policyName=执行时');
  const panel = page.locator('.rbh-runs-table-plain');
  const row = (id: string) => panel.getByRole('row').filter({ has: page.getByRole('cell', { name: id, exact: true }) });
  const first = row(wideId);
  await expect(row(second.idExact)).toContainText('等待其他 Lustre 操作完成');
  await expect(first).toHaveCSS('cursor', 'pointer');
  await expect(first.getByRole('cell').first()).toHaveCSS('cursor', 'text');
  await expect(first.locator('a[href*="#/runs/"]')).toHaveAttribute('href', new RegExp(`#/runs/${wideId}\\?`));
  await expect(row(second.idExact)).toContainText('实际执行');
  const firstLabel = `${'a'.repeat(253)} 修订 ${wideId}`;
  const firstRevision = first.getByRole('link', { name: `${firstLabel}，执行记录 #${wideId}`, exact: true });
  await expect(first.getByRole('link', { name: `跳转查看策略详情，${firstLabel}`, exact: true })).toBeVisible();
  const secondRevision = row(second.idExact).getByRole('link', { name: `第二条策略 修订 1，执行记录 #${second.idExact}`, exact: true });
  const revisionTooltip = page.getByRole('tooltip').filter({ hasText: '查看记录详情' });
  const filteredUrl = page.url();
  await secondRevision.hover();
  await expect(revisionTooltip).toBeVisible();
  await revisionTooltip.click();
  await expect(page).toHaveURL(filteredUrl);
  expect(detailReads).toEqual([]);
  await page.mouse.move(0, 0);
  await expect(revisionTooltip).toBeHidden();
  for (const width of [320, 390, 576, 600, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    for (const id of [wideId, second.idExact]) {
      const action = row(id).locator('a[href*="#/runs/"]');
      await expect(action).toHaveAttribute('href', new RegExp(`#/runs/${id}\\?`));
      await expect.poll(() => action.evaluate((el) => {
        const table = el.closest('.ant-table-content')!;
        const container = table.getBoundingClientRect();
        const link = el.getBoundingClientRect();
        return table.scrollLeft === 0
          && link.width > 0
          && link.left >= container.left && link.right <= container.left + table.clientWidth
          && link.left >= 0 && link.right <= document.documentElement.clientWidth
          && link.top >= 0 && link.bottom <= document.documentElement.clientHeight;
      })).toBe(true);
      await expect.poll(() => action.evaluate((el) => {
        const link = el.getBoundingClientRect();
        const hit = document.elementFromPoint(link.left + link.width / 2, link.top + link.height / 2);
        return hit === el || el.contains(hit);
      })).toBe(true);
    }
    const idCell = first.getByRole('cell').first();
    await expect.poll(() => idCell.evaluate((cell) => {
      const value = cell.querySelector('span');
      if (!value) return false;
      const valueRect = value.getBoundingClientRect();
      const cellRect = cell.getBoundingClientRect();
      const policyRect = cell.nextElementSibling?.getBoundingClientRect();
      return valueRect.right <= cellRect.right + 1
        && cell.scrollWidth <= cell.clientWidth + 1
        && (!policyRect || valueRect.right <= policyRect.left + 1);
    })).toBe(true);
    await expect.poll(() => firstRevision.evaluate((link) => {
      const nodes = document.createTreeWalker(link, NodeFilter.SHOW_TEXT);
      while (nodes.nextNode()) {
        const { currentNode } = nodes;
        const revision = currentNode.textContent!.indexOf('修订');
        if (revision < 0) continue;
        const range = document.createRange();
        range.setStart(currentNode, revision);
        range.setEnd(currentNode, currentNode.textContent!.length);
        const visible = link.getBoundingClientRect();
        const scrollport = link.closest('.ant-table-content')!.getBoundingClientRect();
        const lines = Array.from(range.getClientRects());
        return lines.length > 0 && lines.every(({ left, right, top, bottom }) =>
          left >= Math.max(visible.left, scrollport.left) - 1
          && right <= Math.min(visible.right, scrollport.right) + 1
          && top >= visible.top - 1 && bottom <= visible.bottom + 1);
      }
      return false;
    })).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await secondRevision.focus();
  await expect(revisionTooltip).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(revisionTooltip).toBeHidden();
  await expect(secondRevision).toBeFocused();
  await first.hover();
  await expect(first.getByRole('cell').first()).toHaveCSS('background-color', 'rgb(250, 250, 250)');

  // 统计条：6 槽位栅格，语义色只用于图标，数字统一主色。
  const stats = page.locator('.rbh-stat-inline');
  await expect(stats).toHaveCSS('display', 'grid');
  const statColumns = await stats.evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' '));
  expect(statColumns).toHaveLength(6);
  const statSlot = await stats.locator('.rbh-stat-inline-button').first().evaluate((el) => el.getBoundingClientRect().width);
  expect(Math.abs(statSlot - parseFloat(statColumns[0]))).toBeLessThan(1);
  await expect(stats.locator('.ant-statistic-content').first()).toHaveCSS('color', 'rgb(42, 104, 191)');
  await expect(stats.locator('.rbh-stat-icon-warning')).toHaveCSS('color', 'rgb(242, 175, 0)');

  // 筛选两态改列头：原来的「运行状态 / 执行模式」两个下拉不再渲染；
  // 刷新入口在「查询」右侧，全页唯一。
  await expect(page.getByRole('combobox', { name: '运行状态' })).toHaveCount(0);
  await expect(page.getByRole('combobox', { name: '执行模式' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '刷新', exact: true })).toHaveCount(1);
  const [queryBox, refreshBox] = await Promise.all([
    page.getByRole('button', { name: '查询', exact: true }).boundingBox(),
    page.getByRole('button', { name: '刷新', exact: true }).boundingBox(),
  ]);
  expect(queryBox).not.toBeNull();
  expect(refreshBox).not.toBeNull();
  expect(queryBox!.x).toBeLessThan(refreshBox!.x);

  // 列头「运行状态」筛选写回 URL 并交给服务端过滤（本地 onFilter 不删行）。
  const filterByHeader = async (column: string, option: string) => {
    await page.getByRole('columnheader', { name: column }).locator('.ant-table-filter-trigger').click();
    const dropdown = page.locator('.ant-table-filter-dropdown:visible');
    await dropdown.getByText(option, { exact: true }).click();
    await dropdown.getByRole('button', { name: '确定' }).click();
  };
  await filterByHeader('运行状态', '已结束');
  await expect(page).toHaveURL(/runState=finished/);
  await expect.poll(() => listRequests.at(-1)?.get('state')).toBe('finished');
  // 列头「执行模式」同理：activationMode 写回 URL，与已有 state 并存。
  await filterByHeader('执行模式', '实际执行（含迁移）');
  await expect(page).toHaveURL(/activationMode=enforced/);
  await expect(page).toHaveURL(/runState=finished/);
  await expect.poll(() => listRequests.at(-1)?.get('activationMode')).toBe('enforced');
  await expect.poll(() => listRequests.at(-1)?.get('state')).toBe('finished');

  // 点非链接单元格（运行状态列）→ 整行打开 1000 抽屉，URL 带 id 并保留列表筛选。
  await first.getByRole('cell').nth(3).click();
  const detail = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detail).toBeVisible();
  // 头部以执行时的策略及修订版为唯一标题，fixture 无 startedAt，不拼假时间。
  const detailHeader = detail.locator('.rbh-drawer-detail-header');
  await expect(detailHeader.locator('.rbh-drawer-detail-icon')).toHaveCount(1);
  await expect(detailHeader.getByRole('heading', { name: `${run.policyName} 修订 ${run.revisionExact}`, exact: true })).toHaveCount(1);
  await expect(detailHeader.locator('.rbh-drawer-detail-title')).toHaveText(`${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detailHeader.locator('.rbh-drawer-detail-subtitle')).toContainText('手动触发实际迁移');
  await expect(detailHeader.locator('time')).toHaveAttribute('datetime', run.createdAt);
  await expect.poll(() => detailReads.length).toBe(1);
  const target = await page.evaluate(() => window.location.hash);
  expect(target.startsWith(`#/runs/${wideId}?`)).toBe(true);
  expect(new URLSearchParams(target.split('?')[1]).get('policyName')).toBe('执行时');
  await expect.poll(() => detailReads.length).toBe(1);

  await detail.getByRole('button', { name: '关闭抽屉' }).click();
  await expect(detail).toHaveCount(0);

  // 点行内策略链接：由链接自己的导航生效，整行 handler 不得再补一次运行详情导航。
  await row(second.idExact).getByRole('link', { name: '跳转查看策略详情' }).click();
  await expect(page).toHaveURL(/#\/policies\/43\/revisions\/1/);
  expect(detailReads).toEqual([wideId]);
});

test.describe('run history on a touch device', () => {
  const { deviceScaleFactor, isMobile, hasTouch, userAgent } = devices['Pixel 7'];
  test.use({ viewport: { width: 320, height: 844 }, deviceScaleFactor, isMobile, hasTouch, userAgent });

  test('shows a truncated policy name without navigating to its revision', async ({ page }) => {
    const policyName = 'a'.repeat(253);
    const otherPolicyName = '另一条策略';
    const policy = (idExact: string, name: string) => ({
      idExact, revisionExact: '3', definition: {
        metadata: { name },
        spec: { target: { filesystem: 'lab-a' }, rules: { entries: [
          { decision: 'execute', action: { type: 'lustre.pool_migrate', params: { sourcePool: 'hot', targetPool: 'cold' } } },
        ] } },
      },
    });
    await page.route(url => url.pathname === '/api/policies', route =>
      route.fulfill({ json: [policy('42', policyName), policy('43', otherPolicyName)] }));
    await page.route(url => url.pathname === '/api/policies/42', route => route.fulfill({ json: policy('42', policyName) }));
    await page.route('**/api/policies/migration-alerts', route => route.fulfill({ json: [] }));
    await page.route('**/api/filesystems/management', route =>
      route.fulfill({ json: { canCreateMount: false, resources: [], availableMounts: [] } }));
    await page.route('**/api/runs/summary', route => route.fulfill({ json: {
      total: 2, queued: 0, running: 0, paused: 0, ended: 2, exceptionRuns: 0,
      completedObjects: 0, failedObjects: 0, completedLogicalBytes: '0',
    } }));
    await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({ json: {
      items: [{ ...run, policyName }, { ...run, idExact: '401', policyName: 'short' }], total: '2', nextCursor: null,
    } }));
    await page.route('**/api/policies/42/revisions/3', route => route.fulfill({ status: 404, json: { error: '未模拟' } }));
    await page.goto('/console/#/runs');

    const preview = page.getByRole('button', { name: '查看策略全名', exact: true });
    await expect(preview).toHaveCount(1);
    await preview.tap();
    const popover = page.getByRole('tooltip').filter({ hasText: policyName });
    await expect(popover).toBeVisible();
    await expect(popover).toBeInViewport({ ratio: 1 });
    await expect(page).toHaveURL(/#\/runs$/);
    await preview.tap();
    await expect(popover).toBeHidden();
    await page.getByRole('link', { name: '跳转查看策略详情' }).first().tap();
    await expect(page).toHaveURL(/#\/policies\/42\/revisions\/3\?policy=42$/);
    await page.getByRole('button', { name: '关闭抽屉', exact: true }).tap();
    await expect(page).toHaveURL(/#\/policies\?policy=42$/);
    const otherPolicy = page.getByRole('link', { name: otherPolicyName, exact: true });
    const clearPolicyScope = page.getByRole('button', { name: `清除策略：${policyName}筛选`, exact: true });
    await expect(clearPolicyScope).toBeInViewport({ ratio: 1 });
    await expect(otherPolicy).toHaveCount(0);
    await clearPolicyScope.tap();
    await expect(page).toHaveURL(/#\/policies$/);
    await expect(otherPolicy).toBeVisible();
  });
});

test('run list keeps cancel inline and exports both reports from more actions or directly', async ({ page }) => {
  const states = ['queued', 'running', 'paused', 'deferred', 'cancelled', 'finished', 'previewed'];
  const items = states.map((state, i) => ({
    ...run, state, idExact: i ? String(i) : run.idExact,
    activationMode: state === 'previewed' ? 'preview' : 'enforced',
  }));
  await page.route(/\/api\/runs\/summary(?:\?|$)/, (route) => route.fulfill({
    json: { total: 7, queued: 1, running: 1, paused: 1, ended: 4 },
  }));
  await page.route(/\/api\/runs(?:\?|$)/, (route) => route.fulfill({ json: { items, nextCursor: null } }));
  const requests: string[] = [];
  let fail = true;
  await page.route('**/api/runs/*/reports/**', (route) => {
    const url = new URL(route.request().url());
    requests.push(url.pathname + url.search);
    if (fail && url.pathname.endsWith('/exceptions')) return route.fulfill({ status: 503 });
    return route.fulfill({ json: { run, operations: [], exceptionsOnly: url.pathname.endsWith('/exceptions') } });
  });
  await page.goto('/console/#/runs');
  const rows = page.locator('tr[data-row-key]');
  await expect(rows.getByRole('button', { name: '导出报告' })).toHaveCount(4);
  await expect(rows.getByRole('button', { name: '更多操作' })).toHaveCount(3);
  await expect(rows.getByRole('button', { name: '取消', exact: true })).toHaveCount(3);
  for (const item of items.slice(0, 3)) {
    const actions = page.locator(`tr[data-row-key="${item.idExact}"] .rbh-run-list-actions`);
    await expect(actions.getByRole('button')).toHaveText([item.state === 'paused' ? '恢复' : '暂停', '取消', '']);
    await expect(actions.getByRole('button', { name: '取消' })).toHaveCSS('color', 'rgb(42, 104, 191)');
  }
  const row = rows.filter({ hasText: run.idExact });
  await row.getByRole('button', { name: '取消' }).click();
  await page.getByRole('dialog', { name: '取消' }).getByRole('button', { name: '返回' }).click();

  const downloads: string[] = [];
  page.on('download', (download) => downloads.push(download.suggestedFilename()));
  const more = row.getByRole('button', { name: '更多操作' });
  const button = page.getByRole('menuitem', { name: '导出报告' });
  await more.click();
  await expect(button.getByText('导出报告', { exact: true })).toHaveCSS('color', 'rgb(42, 104, 191)');
  await button.click();
  await expect(page.getByText(/报告导出失败/)).toBeVisible();
  expect(downloads).toEqual([]);
  fail = false;
  const ready = page.waitForEvent('download');
  await more.click();
  await button.click();
  const archive = await ready;
  const zip = await readFile(await archive.path());
  expect(downloads).toEqual([`run-${run.idExact}-reports.zip`]);
  expect(zip.includes(`run-${run.idExact}.json`)).toBe(true);
  expect(zip.includes(`run-${run.idExact}-exceptions.json`)).toBe(true);
  const pair = ['run', 'exceptions'].map((kind) => `/api/runs/${run.idExact}/reports/${kind}`);
  expect(requests).toEqual([...pair, ...pair]);
  const direct = page.waitForEvent('download');
  await page.locator('tr[data-row-key="5"]').getByRole('button', { name: '导出报告' }).click();
  expect((await direct).suggestedFilename()).toBe('run-5-reports.zip');
  expect(requests.slice(-2)).toEqual(['/api/runs/5/reports/run', '/api/runs/5/reports/exceptions']);
  expect(page.url()).toMatch(/#\/runs$/);
});

test('runs page and active run controls omit operator approval UI while keeping pause, resume, and cancel', async ({ page }) => {
  let state = 'running';
  const controls: string[] = [];
  await page.route(/\/api\/runs\/summary(?:\?|$)/, (route) => route.fulfill({
    json: {
      total: 3, queued: 0, running: 1, paused: 1, ended: 1, exceptionRuns: 0,
      completedObjects: 5, failedObjects: 0, completedLastDay: 5, completedLogicalBytes: '1024',
    },
  }));
  await page.route(/\/api\/runs(?:\?|$)/, (route) => route.fulfill({
    json: { items: [{ ...run, idExact: '501', state }], nextCursor: null },
  }));
  await page.route('**/api/runs/501', (route) => route.fulfill({
    json: { ...run, idExact: '501', state, hasPendingOperations: false, operationResults: {
      matchedCount: 1, pendingCount: 0, completedLogicalBytes: '1024', byState: { completed: 1 },
    } },
  }));
  await page.route('**/api/runs/501/telemetry', (route) => route.fulfill({
    json: {
      controls: controls.map((action, index) => ({ action, occurredAtMillis: 1_764_310_500_000 + index * 1_000 })),
      completions: [],
    },
  }));
  await page.route('**/api/runs/501/control', (route) => {
    const { action } = route.request().postDataJSON() as { action: string };
    controls.push(action);
    state = action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled';
    return route.fulfill({ status: 204 });
  });

  await page.goto('/console/#/runs');
  await expect(page.getByText('待审批')).toHaveCount(0);
  // LISA 版式把运行状态收进列头筛选：下拉里不得再出现「待人工审批」。
  await page.getByRole('columnheader', { name: '运行状态' }).locator('.ant-table-filter-trigger').click();
  await expect(page.locator('.ant-table-filter-dropdown:visible').getByText('待人工审批')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: '501', exact: true }) }).locator('a[href*="#/runs/"]').first().click();
  // 列表行和运行详情抽屉同屏都会渲染触发来源，断言限定在抽屉里，避免与列表重名命中。
  const runDrawer = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  await expect(runDrawer.getByText('请求人')).toHaveCount(0);
  await expect(runDrawer.locator('.rbh-run-context').getByText('执行模式：', { exact: true })).toBeVisible();
  await expect(runDrawer.locator('.rbh-drawer-detail-header .rbh-execution-trigger')).toHaveText('手动触发');
  await expect(runDrawer.locator('.rbh-capacity-results-total')).toContainText('总计 1 个文件记录');
  await expect(runDrawer.getByText('候选文件数', { exact: true }).locator('..')).toContainText('105 个');
  await expect(runDrawer.getByRole('progressbar')).toHaveCount(0);
  await expect(runDrawer.getByText('本次批准人')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '批准本次运行' })).toHaveCount(0);
  for (const label of ['暂停', '恢复', '取消']) {
    await runDrawer.getByRole('button', { name: label, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: label, exact: true });
    await dialog.getByRole('button', { name: label, exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(runDrawer.locator('.rbh-execution-state-capsule')).toHaveText(
      label === '暂停' ? '已暂停' : label === '恢复' ? '处理中' : '已取消',
    );
  }
  await expect(runDrawer.getByRole('button', { name: '取消', exact: true })).toHaveCount(0);
  await expect(runDrawer.locator('.ant-timeline')).toContainText('操作员暂停');
  await expect(runDrawer.getByText('操作员暂停（', { exact: false })).toHaveCount(0);
  expect(controls).toEqual(['pause', 'resume', 'cancel']);
});

test('current policy run link uses the run ID when it differs from the policy ID', async ({ page }) => {
  const policy = {
    id: 42, idExact: '42', revisionExact: '7',
    definition: { metadata: { name: 'current-run-link' }, spec: {
      enabled: false, target: { filesystem: 'lab-a' }, trigger: { type: 'manual' }, rules: { entries: [] },
    } },
    latestRun: { id: '501', revision: '7', state: 'finished', startedAt: null, triggerSource: 'manual' },
  };
  await page.route('**/api/policies?*', route => route.fulfill({ json: [] }));
  await page.route('**/api/filesystems', route => route.fulfill({ json: [] }));
  await page.route('**/api/filesystems/management', route => route.fulfill({ json: {
    resources: [], availableMounts: [], canCreateMount: false,
  } }));
  await page.route(/\/api\/policies\/42(?:\?|$)/, route => route.fulfill({ json: policy }));
  await page.route(/\/api\/runs\/summary(?:\?|$)/, route => route.fulfill({ json: {
    total: 1, completedObjects: 0, completedLogicalBytes: '0',
  } }));
  await page.goto('/console/#/policies/42');
  const current = drawerTitle(page, 'current-run-link');
  await expect(current.getByRole('link', { name: '查看记录', exact: true })).toHaveAttribute('href', '#/runs/501');
  await expect(page).toHaveURL(/#\/policies\/42$/);
});

test('the built console reads a recorded run and file evidence from the daemon', { tag: '@daemon' }, async ({ page, request }) => {
  test.skip(process.env.RBH_CONSOLE_RUN_HISTORY_TEST !== '1', 'requires the isolated MariaDB run history fixture');
  const response = await request.get('/api/runs?policyName=history-files-&limit=1');
  expect(response.ok()).toBe(true);
  const { items: [record] } = await response.json() as {
    items: { idExact: string; policyIdExact: string; policyName: string; revisionExact: string }[];
  };
  expect(record).toBeDefined();

  await page.goto(`/console/#/runs?policyId=${record.policyIdExact}`);
  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: record.idExact, exact: true }) }).locator('a[href*="#/runs/"]').first().click();
  const detail = drawerTitle(page, `${record.policyName} 修订 ${record.revisionExact}`);
  await expect(detail).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`#/runs/${record.idExact}\\?policyId=${record.policyIdExact}`));
  const revisionLink = page.locator('.rbh-runs-table-plain').getByRole('link', { name: /^跳转查看策略详情，.+ 修订 \d+$/ }).first();
  await expect(revisionLink).toBeVisible();
  await detail.getByRole('tab', { name: /迁移记录|操作记录/ }).click();
  await detail.getByRole('button', { name: '下一页' }).click();
  await expect(detail.locator('.ant-pagination-item-active')).toHaveText('2');
  async function filterColumn(column: string, label: string, value: string) {
    await detail.locator('.rbh-operation-table').getByRole('columnheader', { name: column }).locator('.ant-table-filter-trigger').click();
    await page.getByLabel(label).fill(value);
    await page.getByLabel(label).press('Enter');
  }
  await filterColumn('FID / 文件系统', '文件 FID', '0x200000401:0x66:0x0');
  await filterColumn('原因', '筛选原因码', 'layout_swap');
  await expect(detail.getByRole('row').filter({ hasText: '[0x200000401:0x66:0x0]' })).toContainText('失败');
  await expect(detail.locator('.ant-pagination-item-active')).toHaveText('1');
  await page.reload();
  await expect(detail).toBeVisible();
  await expect(detail.getByText('原因包含：layout_swap', { exact: true })).toBeVisible();
  await detail.getByRole('button', { name: '重置筛选' }).click();
  await detail.getByRole('row').filter({ hasText: '[0x200000401:0x1:0x0]' })
    .locator('.rbh-operation-file-name').click();
  const drawer = page.getByRole('dialog', { name: '文件结果' });
  await expect(drawer).toContainText('计划源池');
  await expect(drawer).toContainText('hot');
  await expect(drawer).toContainText('8、9');
  await drawer.press('Escape');

  await page.goto(`/console/#/runs/${record.idExact}?tab=exceptions`);
  await expect(detail.getByRole('row').filter({ hasText: '[0x200000401:0x66:0x0]' })).toContainText('失败');
  await expect(detail.getByRole('row').filter({ hasText: '[0x200000401:0x1:0x0]' })).toHaveCount(0);
  await filterColumn('原因', '筛选原因码', 'layout_swap');
  await expect(detail.getByText('原因包含：layout_swap', { exact: true })).toBeVisible();
  await page.goto(`/console/#/runs/${record.idExact}?tab=report&reason=layout_swap`);
  const reasonSummary = detail.getByRole('table').filter({
    has: page.getByRole('columnheader', { name: '操作数', exact: true }),
  });
  const reason = reasonSummary.getByRole('row').filter({
    has: page.getByRole('cell', { name: 'layout_swap_failed', exact: true }),
  });
  await expect(reason).toHaveCount(1);
  await expect(reason.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  const anomalyDownload = page.waitForEvent('download');
  await detail.getByRole('link', { name: '导出异常报告' }).click();
  const anomalies = await anomalyDownload;
  expect(anomalies.suggestedFilename()).toBe(`run-${record.idExact}-exceptions.json`);
  const anomalyReport = JSON.parse(await readFile(await anomalies.path(), 'utf8'));
  expect(anomalyReport.scope.filters).toMatchObject({ exceptionsOnly: true, reasonContains: 'layout_swap' });
  expect(anomalyReport.operations).toHaveLength(1);
  expect(anomalyReport.operations[0]).toMatchObject({ fid: '[0x200000401:0x66:0x0]', state: 'failed', finishedAt: null });
  await page.goto(`/console/#/runs/${record.idExact}?tab=report&reason=layout_swap`);
  await expect(detail.getByText('原因包含「layout_swap」')).toHaveCount(2);
  await expect(detail.getByRole('link', { name: '导出运行报告' }))
    .toHaveAttribute('href', `/api/runs/${record.idExact}/reports/run?reason=layout_swap`);
  await expect(detail.getByRole('cell', { name: '文件结果数 : 1', exact: true })).toHaveCount(2);
  await page.goto(`/console/#/runs/${record.idExact}?tab=report`);
  const totalSize = detail.getByText('816 PiB', { exact: true });
  await expect(totalSize).toBeVisible();
  await totalSize.focus();
  await expect(page.getByRole('tooltip')).toHaveText('918,734,323,983,581,286 B');
  const fullDownload = page.waitForEvent('download');
  await detail.getByRole('link', { name: '导出运行报告' }).click();
  const full = await fullDownload;
  expect(full.suggestedFilename()).toBe(`run-${record.idExact}.json`);
  const report = JSON.parse(await readFile(await full.path(), 'utf8'));
  expect(report.operationResults).toMatchObject({ matchedCount: 103, pendingCount: 0, completedLogicalBytes: '918734323983581286' });
  expect(report.policyRevision.definition.metadata.name).toBe(record.policyName);
  expect(report.operations).toHaveLength(103);
  expect(new Set(report.operations.map((operation: { filesystem: string }) => operation.filesystem)))
    .toEqual(new Set([report.policyRevision.definition.spec.target.filesystem]));
  expect(report.operations.at(-1).completionEvidence).toEqual(evidence);
  await detail.getByRole('button', { name: '关闭抽屉', exact: true }).click();
  await revisionLink.click();
  const revision = drawerTitle(page, record.policyName);
  await expect(revision).toBeVisible();
  await revision.getByRole('link', { name: '查看当前修订' }).click();
  const current = drawerTitle(page, `${record.policyName}-current`);
  await expect(current).toBeVisible();
  await expect(current.getByRole('link', { name: '查看记录', exact: true }))
    .toHaveAttribute('href', `#/runs/${record.idExact}`);
});

test('closing a run opened from the second page keeps the page number', async ({ page }) => {
  const second = { ...run, idExact: '701', policyName: '第二页策略' };
  const listRequests: URLSearchParams[] = [];
  await page.route(/\/api\/runs\/summary(?:\?|$)/, (route) => route.fulfill({ json: {
    total: 2, queued: 0, running: 0, paused: 0, ended: 2, exceptionRuns: 0,
    completedObjects: 0, failedObjects: 0, completedLastDay: 0, completedLogicalBytes: '0',
  } }));
  await page.route(/\/api\/runs(?:\?|$)/, (route) => {
    const filters = new URL(route.request().url()).searchParams;
    listRequests.push(filters);
    return route.fulfill({ json: filters.get('page') === '2'
      ? { items: [second], total: '11', nextCursor: null }
      : { items: [run], total: '11', nextCursor: null } });
  });
  await page.route(`**/api/runs/${second.idExact}`, (route) => route.fulfill({
    json: { ...second, hasPendingOperations: false, operationResults: {
      matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {},
    } },
  }));
  await page.route(`**/api/runs/${second.idExact}/telemetry`, (route) => route.fulfill({
    json: { controls: [], completions: [] },
  }));

  await page.goto('/console/#/runs');
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '1' })).toBeVisible();
  await page.getByRole('button', { name: '下一页' }).click();
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '2' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '701', exact: true })).toBeVisible();
  const readsBeforeOpen = listRequests.length;
  const pageTwoFilters = new URLSearchParams(listRequests.at(-1)!);

  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: '701', exact: true }) }).locator('a[href*="#/runs/"]').first().click();
  const detail = drawerTitle(page, `${second.policyName} 修订 ${second.revisionExact}`);
  await expect(detail).toBeVisible();
  // 打开详情不重取列表。
  await expect.poll(() => listRequests.length).toBe(readsBeforeOpen);

  await detail.getByRole('button', { name: '关闭抽屉' }).click();
  await expect(detail).toHaveCount(0);
  // 关闭只补偿当前页：仍在第 2 页，且这次列表请求带的是第 2 页游标而不是回首页。
  await expect(page.locator('.ant-pagination-item-active').filter({ hasText: '2' })).toBeVisible();
  await expect(page.getByRole('cell', { name: '701', exact: true })).toBeVisible();
  await expect.poll(() => listRequests.length).toBe(readsBeforeOpen + 1);
  expect(Object.fromEntries(new URLSearchParams(listRequests.at(-1)!))).toEqual(Object.fromEntries(pageTwoFilters));
});

test('closing a paused run refreshes statistics and the list row together', async ({ page }) => {
  let state = 'running';
  const summary = () => ({
    total: 1, queued: 0, running: state === 'running' ? 1 : 0, paused: state === 'paused' ? 1 : 0,
    ended: 0, exceptionRuns: 0, completedObjects: 0, failedObjects: 0, completedLastDay: 0,
    completedLogicalBytes: '0',
  });
  await page.route(/\/api\/runs\/summary(?:\?|$)/, (route) => route.fulfill({ json: summary() }));
  await page.route(/\/api\/runs(?:\?|$)/, (route) => route.fulfill({
    json: { items: [{ ...run, idExact: '501', state }], nextCursor: null },
  }));
  await page.route('**/api/runs/501', (route) => route.fulfill({
    json: { ...run, idExact: '501', state, hasPendingOperations: false },
  }));
  await page.route('**/api/runs/501/telemetry', (route) => route.fulfill({
    json: { controls: [], completions: [] },
  }));
  await page.goto('/console/#/runs');
  const stats = page.locator('.rbh-stat-inline');
  const stat = (label: string) => stats.locator('.ant-statistic')
    .filter({ hasText: label }).locator('.ant-statistic-content-value');
  await expect(stat('处理中')).toHaveText('1');
  await expect(stat('已暂停')).toHaveText('0');

  await page.getByRole('row').filter({ has: page.getByRole('cell', { name: '501', exact: true }) }).locator('a[href*="#/runs/"]').first().click();
  const detail = drawerTitle(page, `${run.policyName} 修订 ${run.revisionExact}`);
  await expect(detail).toBeVisible();
  // 模拟另一位操作员在抽屉打开期间暂停，关闭后列表和统计必须同时更新。
  state = 'paused';

  await detail.getByRole('button', { name: '关闭抽屉' }).click();
  await expect(detail).toHaveCount(0);
  // 关闭后统计条与列表行同时对齐，而不是只有表格行变成「已暂停」。
  await expect(stat('处理中')).toHaveText('0');
  await expect(stat('已暂停')).toHaveText('1');
  await expect(page.getByRole('row').filter({ hasText: '501' })).toContainText('已暂停');
});


test('overview includes the run reason in the phase message and preserves the notice level', async ({ page }) => {
  test.setTimeout(90_000); // 逐条切换运行场景，包含多次抽屉和页签渲染。
  const startedAt = '2026-11-28T06:16:00Z';
  const unknown = '<b>unrecognized: ' + 'x'.repeat(300) + '</b>';
  const validationMessage = 'namespace root FID: ' + 'x'.repeat(300);
  const recordedOperations = { matchedCount: 1, pendingCount: 0, completedLogicalBytes: '0', byState: { deferred: 1 } };
  const records = [
    { state: 'paused', reason: 'paused_by_operator', startedAt },
    { state: 'paused', reason: 'error_rate_limit', startedAt },
    { state: 'deferred', reason: 'execution_backend_unavailable', startedAt },
    { state: 'running', reason: null, startedAt },
    { state: 'running', reason: unknown, startedAt },
    { state: 'previewed', activationMode: 'preview', reason: null, startedAt },
    { state: 'finished', reason: 'policy_run_budget', startedAt },
    { state: 'paused', reason: 'paused_by_operator', startedAt: null },
    { state: 'paused', reason: 'paused_by_operator', activationMode: 'preview', startedAt },
    { state: 'paused', reason: null, isPoolMigration: false, startedAt },
    { state: 'deferred', reason: 'target_pool_free_space_below_minimum' },
    { state: 'queued', reason: null },
    { state: 'running', reason: 'migration_reconciliation_pending', startedAt },
    { state: 'running', reason: 'migration_preflight_pending', startedAt },
    { state: 'cancelled', reason: 'cancelled_by_operator', startedAt },
    { state: 'cancelled', reason: 'cancelled_by_operator', startedAt: null },
    { state: 'queued', activationMode: 'preview', reason: null },
    { state: 'cancelled', activationMode: 'preview', reason: 'cancelled_by_operator' },
    { state: 'deferred', reason: 'source_pool_below_high_watermark' },
    { state: 'running', reason: null, startedAt: null },
    { state: 'running', reason: null, isPoolMigration: false, startedAt },
    { state: 'running', reason: 'migration_preflight_tick_budget', startedAt },
    { state: 'running', reason: 'migration_preflight_busy', policyMode: 'one_shot', startedAt },
    { state: 'running', reason: 'filesystem_migration_busy', startedAt },
    { state: 'running', reason: 'resumed_by_operator', startedAt },
    { state: 'paused', reason: 'paused_by_operator', activationMode: 'preview', startedAt: null },
    { state: 'deferred', reason: 'filesystem_not_configured', activationMode: 'preview', startedAt: null },
    { state: 'queued', reason: 'resumed_by_operator', startedAt: null },
    { state: 'cancelled', reason: 'policy_deleted', startedAt },
    { state: 'cancelled', reason: 'policy_revision_inactive', startedAt: null },
    { state: 'deferred', reason: 'admission_window_closed', startedAt },
    { state: 'deferred', reason: 'source_pool_capacity_unavailable', startedAt: null },
    { state: 'deferred', reason: 'heat_not_configured', startedAt },
    { state: 'deferred', reason: validationMessage, startedAt },
    { state: 'deferred', reason: null, startedAt },
    { state: 'deferred', reason: unknown, startedAt },
    { state: 'deferred', reason: 'registered_mount_source_changed', startedAt },
    { state: 'deferred', reason: 'permit_store_requires_synchronous_commit', startedAt },
    { state: 'finished', reason: 'source_pool_low_watermark_reached', startedAt },
    { state: 'running', reason: '   ', startedAt },
    { state: 'running', reason: '  已恢复运行。  ', startedAt },
    { state: 'running', reason: 'future_reason_code', startedAt },
    { state: 'running', reason: '   resumed_by_operator  ', startedAt },
    { state: 'deferred', reason: 'source_pool_capacity_unavailable', startedAt },
    { state: 'deferred', reason: 'filesystem_not_configured', startedAt },
    { state: 'deferred', reason: 'filesystem_not_configured', startedAt: null },
    { state: 'deferred', reason: 'spec.target.filesystem is not registered: example', startedAt: null },
    { state: 'cancelled', reason: 'policy_revision_inactive', startedAt },
    { state: 'cancelled', reason: 'policy_deleted', startedAt: null },
    { state: 'running', reason: ' migration_preflight_pending ', startedAt },
    { state: 'running', reason: ' migration_reconciliation_pending ', startedAt },
    { state: 'running', reason: 'filesystem_hsm_outstanding_limit', isPoolMigration: false, startedAt },
    { state: 'running', reason: 'migration_preflight_pending', startedAt: null },
    { state: 'finished', reason: null, startedAt },
    { state: 'cancelled', reason: 'cancelled_by_operator', isPoolMigration: false, startedAt: null },
    { state: 'queued', activationMode: 'preview', reason: 'resumed_by_operator', startedAt: null },
    { state: 'deferred', activationMode: 'preview', reason: 'source_pool_below_high_watermark', startedAt: null },
    { state: 'deferred', activationMode: 'preview', reason: 'source_pool_capacity_unavailable', startedAt: null },
    { state: 'deferred', activationMode: 'preview', reason: 'spec.target.filesystem is not registered: example', startedAt: null },
    { state: 'deferred', reason: 'spec.target.filesystem is not registered: example', startedAt },
    { state: 'cancelled', activationMode: 'preview', reason: 'policy_revision_inactive', startedAt: null },
    { state: 'cancelled', activationMode: 'preview', reason: 'policy_deleted', startedAt: null, candidateCount: null },
    { state: 'deferred', reason: 'lustre.pool_migrate mount /data: not mounted', startedAt },
    { state: 'deferred', reason: 'spec.target.directoryScope root FID: unavailable', startedAt },
    { state: 'deferred', reason: 'lustre.pool_migrate stripeCount exceeds target pool membership', startedAt },
    { state: 'running', reason: 'native_hsm_actuator_busy', isPoolMigration: false, startedAt },
    { state: 'running', reason: 'native_hsm_preflight_busy', isPoolMigration: false, startedAt },
    { state: 'running', reason: 'native_hsm_preflight_pending', isPoolMigration: false, startedAt },
    { state: 'running', reason: 'native_hsm_submission_pending', isPoolMigration: false, startedAt },
    { state: 'deferred', activationMode: 'preview', reason: 'source_pool_capacity_unavailable', startedAt: null, operationResults: recordedOperations },
    { state: 'cancelled', activationMode: 'preview', reason: 'cancelled_by_operator', isPoolMigration: false, startedAt: null, operationResults: recordedOperations },
  ];
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 0, running: 0, queued: 0, paused: 0, ended: 0, exceptionRuns: 0,
  } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({ json: { items: [], total: '0', nextCursor: null } }));
  await page.route('**/api/runs/*/telemetry', route => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.route('**/api/runs/66/telemetry', route => route.fulfill({ json: {
    controls: [],
    completions: [
      { minute: 29_932_938, logicalBytes: '62914560' },
      { minute: 29_932_937, logicalBytes: '0' },
      { minute: 29_932_936, logicalBytes: '2' },
    ],
  } }));
  await page.route('**/api/policies/42/revisions/3', route => route.fulfill({ status: 404, json: { error: '未模拟' } }));
  await page.route(/\/api\/runs\/\d+$/, route => {
    const idExact = route.request().url().split('/').pop()!;
    return route.fulfill({ json: {
      ...run,
      operationResults: { matchedCount: 0, pendingCount: 0, completedLogicalBytes: '0', byState: {} },
      ...records[Number(idExact) - 1], idExact, hasPendingOperations: false,
    } });
  });

  const notice = page.locator('.rbh-run-overview-notice');
  const styles = {
    info: { label: '提示', icon: 'info-circle', accent: 'rgb(39, 117, 219)', text: 'rgb(25, 90, 170)', background: 'rgb(237, 245, 255)' },
    warning: { label: '执行受阻', icon: 'warning', accent: 'rgb(212, 107, 8)', text: 'rgb(153, 99, 0)', background: 'rgb(255, 247, 230)' },
    error: { label: '执行故障', icon: 'warning', accent: 'rgb(191, 96, 7)', text: 'rgb(102, 49, 0)', background: 'rgb(255, 245, 225)' },
  };
  const expectNotice = async (id: number, main: string, tone: keyof typeof styles = 'info', wraps = false) => {
    await page.goto('/console/#/runs/' + id);
    await expect(notice).toHaveText(main);
    const style = styles[tone];
    await expect(notice).toHaveAccessibleName(style.label);
    await expect(notice).toHaveCSS('background-color', style.background);
    await expect(notice).toHaveCSS('border-inline-start-color', style.accent);
    await expect(notice).toHaveCSS('border-inline-start-width', '3px');
    await expect(notice).toHaveCSS('color', style.text);
    const geometry = await notice.evaluate(element => {
      const bar = element.getBoundingClientRect();
      const message = element.querySelector('.rbh-run-notice-message')!.getBoundingClientRect();
      return [bar.height, message.left - bar.left, bar.right - message.right];
    });
    const [height, left, right] = geometry;
    if (wraps) expect(height).toBeGreaterThan(36);
    else expect(height).toBe(36);
    expect([left, right]).toEqual([33, 9]);
    await expect(notice.locator('.rbh-run-notice-icon.anticon-' + style.icon)).toHaveCSS('color', style.accent);
    await expect(notice.locator('.anticon')).toHaveCount(1);
    await expect(notice.locator('.rbh-run-reason-indicator, [tabindex]')).toHaveCount(0);
    await expect(page.locator('.rbh-run-time-description .rbh-run-reason-indicator')).toHaveCount(0);
  };
  const processing = '评估已完成，已进入迁移处理阶段。';
  const queued = '当前先等待评估结束，之后才能执行迁移任务。';
  const previewQueued = '当前等待评估';
  const preflight = '评估已完成，仍有文件在等待迁移前检查结果。';
  const confirming = '不再安排新迁移，正在确认迁移结果。';
  const pausedBeforeEvaluation = '操作员已暂停执行，评估尚未完成。恢复后将继续评估。';
  const deferred = '评估已完成，后续迁移已暂缓。';
  const migrationTitle = page.locator('.rbh-capacity-results-card').getByRole('heading');
  const reportTitles = page.locator('.rbh-finished-report h2');
  await expectNotice(1, '评估已完成，操作员已暂停后续迁移处理。');
  await expect(migrationTitle).toHaveText('迁移进度');
  await expect(page.locator('.rbh-capacity-results-size')).toHaveAccessibleName('查看已迁移文件明细，0 个，总大小 0 B');
  await expect(page.locator('.rbh-overview-result-link[data-state="failed"]')).toHaveAccessibleName('查看失败文件明细，0 个');
  await expect(reportTitles).toHaveCount(0);
  const detailTabs = page.locator('.rbh-run-detail-drawer').getByRole('tab');
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  const header = page.locator('.rbh-run-detail-drawer .rbh-drawer-detail-header');
  const capsule = header.locator('.rbh-execution-state-capsule');
  await expect(capsule).toHaveText('已暂停');
  await expect(capsule).toHaveCSS('height', '32px');
  await expect(capsule).toHaveCSS('padding', '5px 14px');
  await expect(capsule).toHaveCSS('font-size', '15px');
  await expect(capsule.locator('.anticon')).toHaveCSS('font-size', '16px');
  const pausedWidth = await capsule.evaluate(el => el.getBoundingClientRect().width);
  expect(pausedWidth).toBeLessThan(110);
  await expect(page.locator('.rbh-run-detail-drawer').getByRole('button', { name: '刷新运行', exact: true })).toBeVisible();
  await expect(page.locator('.rbh-run-overview-aside .rbh-execution-state-capsule')).toHaveCount(0);
  await expectNotice(2, '评估已完成。失败数和失败比例达到暂停阈值，系统已暂停后续迁移处理。', 'error');
  await expectNotice(3, '评估已完成。Lustre 执行器不可用，后续迁移已暂缓。', 'error');
  await expect(reportTitles).toHaveText(['运行报告', '异常报告']);
  await expect(migrationTitle).toHaveCount(0);
  await expectNotice(4, processing);
  await expect(migrationTitle).toHaveText('迁移进度');
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  await expectNotice(5, `${processing} 原因：${unknown}`, 'info', true);
  await expect(notice.locator('b')).toHaveCount(0);
  await expectNotice(6, '「只评估」模式下不会执行文件迁移。');
  await expect(reportTitles).toHaveCount(0);
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  await expectNotice(8, pausedBeforeEvaluation);
  await expectNotice(9, '评估已完成，操作员已暂停执行。');
  await expectNotice(10, '评估已完成，执行已暂停，文件操作尚未完成。');
  await expect(detailTabs).toHaveText(['总览', '操作记录']);
  await expectNotice(11, '目标池空闲空间不足，执行已暂缓。当前评估尚未完成，未进入迁移阶段。', 'error');
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  await expectNotice(12, queued);
  await expect(capsule).toHaveCSS('color', 'rgb(6, 120, 148)');
  await expect(migrationTitle).toHaveText('迁移进度');
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  await expectNotice(13, confirming);
  await expect(capsule).toHaveText('正在确认迁移结果');
  await expect(capsule).toHaveCSS('color', 'rgb(22, 104, 219)');
  await expect(capsule).toHaveCSS('white-space', 'nowrap');
  expect(await capsule.evaluate(el => el.getBoundingClientRect().width)).toBeGreaterThan(pausedWidth);
  expect(await capsule.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await expectNotice(14, preflight);
  await expect(capsule).toHaveText('正在检查文件');
  await expectNotice(15, '评估已完成，操作员已取消执行，后续不再安排新迁移。');
  await expect(detailTabs).toHaveText(['总览', '迁移记录']);
  await expect(reportTitles).toHaveText(['运行报告', '异常报告']);
  await expect(migrationTitle).toHaveCount(0);
  await expectNotice(16, '操作员已取消执行。当前评估尚未完成，未进入迁移阶段。');
  await expect(page.locator('.rbh-report-metric strong')).toHaveText(['–', '–', '–']);
  await expectNotice(17, previewQueued);
  await expectNotice(18, '操作员已取消执行，评估尚未完成。');
  await expectNotice(19, '源池使用率未达到启动阈值，执行已暂缓。当前评估尚未完成，未进入迁移阶段。', 'warning');
  await expectNotice(20, '正在处理迁移任务。');
  await expectNotice(21, '文件操作处理中。');
  await expectNotice(22, '评估已完成，本次检查时间额度已用完，仍有文件在等待下一批迁移前检查。');
  await expect(capsule).toHaveText('处理中');
  await expectNotice(23, '评估已完成，迁移前检查资源繁忙，仍有文件在等待检查结果。');
  await expect(capsule).toHaveText('处理中');
  await expectNotice(24, '评估已完成，迁移并发名额已满，正在等待其他迁移完成后处理下一批文件。');
  await expect(capsule).toHaveText('等待其他迁移完成');
  await expectNotice(25, processing);
  await expectNotice(26, pausedBeforeEvaluation);
  await expectNotice(27, '评估尚未完成。服务未配置此文件系统，执行已暂缓。', 'error');
  await expectNotice(28, queued);
  await expectNotice(29, '评估已完成。策略已删除，执行已取消，后续不再安排新迁移。', 'warning');
  await expectNotice(30, '执行所用的策略版本已失效，执行已取消。当前评估尚未完成，未进入迁移阶段。', 'warning');
  await expectNotice(31, '评估已完成。当前不在允许执行的时间段内，后续迁移已暂缓。', 'warning');
  await expectNotice(32, '暂时无法获取源池使用率，执行已暂缓。当前评估尚未完成，未进入迁移阶段。', 'error');
  await expectNotice(33, '评估已完成。此文件系统未配置读取热度统计，后续迁移已暂缓。', 'error');
  await expectNotice(34, `${deferred} 原因：${validationMessage}`, 'info', true);
  await expectNotice(35, deferred);
  await expectNotice(36, `${deferred} 原因：${unknown}`, 'info', true);
  await expectNotice(37, '评估已完成。文件系统的挂载来源发生变化，后续迁移已暂缓。', 'error');
  await expectNotice(38, '评估已完成。数据库未开启同步提交，后续迁移已暂缓。', 'error');
  await expectNotice(40, processing);
  await expectNotice(41, `${processing} 原因：已恢复运行。`);
  await expectNotice(42, `${processing} 原因：future_reason_code`);
  await expectNotice(43, processing);
  await expectNotice(44, '评估已完成。暂时无法获取源池使用率，后续迁移已暂缓。', 'error');
  await expectNotice(45, '评估已完成。服务未配置此文件系统，后续迁移已暂缓。', 'error');
  await expectNotice(46, '服务未配置此文件系统，执行已暂缓。当前评估尚未完成，未进入迁移阶段。', 'error');
  await expectNotice(47, '执行已暂缓。当前评估尚未完成，未进入迁移阶段。 原因：spec.target.filesystem is not registered: example');
  await expectNotice(48, '评估已完成。执行所用的策略版本已失效，执行已取消，后续不再安排新迁移。', 'warning');
  await expectNotice(49, '策略已删除，执行已取消。当前评估尚未完成，未进入迁移阶段。', 'warning');
  await expectNotice(50, preflight);
  await expectNotice(51, confirming);
  await expectNotice(52, '文件操作处理中，正在等待其他 Lustre 操作完成。');
  await expectNotice(53, '正在处理迁移任务，仍有文件在等待迁移前检查结果。');
  await expectNotice(55, '操作员已取消执行，评估尚未完成，未执行文件操作。');
  await expectNotice(56, previewQueued);
  await expectNotice(57, '源池使用率未达到启动阈值，执行已暂缓。评估尚未完成。', 'warning');
  await expectNotice(58, '暂时无法获取源池使用率，执行已暂缓。评估尚未完成。', 'error');
  await expectNotice(59, '评估尚未完成。执行已暂缓。 原因：spec.target.filesystem is not registered: example');
  await expectNotice(60, `${deferred} 原因：spec.target.filesystem is not registered: example`);
  await expectNotice(61, '执行所用的策略版本已失效，执行已取消。评估尚未完成。', 'warning');
  await expectNotice(62, '策略已删除，执行已取消。评估尚未完成。', 'warning');
  await expect(page.locator('.rbh-run-preview-evaluation')).toHaveText('本轮没有评估结果。');
  await expectNotice(63, `${deferred} 原因：lustre.pool_migrate mount /data: not mounted`);
  await expectNotice(64, `${deferred} 原因：spec.target.directoryScope root FID: unavailable`);
  await expectNotice(65, `${deferred} 原因：lustre.pool_migrate stripeCount exceeds target pool membership`);
  await expectNotice(66, '文件操作处理中，正在等待 Lustre 操作提交名额。');
  await expect(capsule).toHaveText('等待 Lustre 提交名额');
  const speedChart = page.getByRole('group', { name: '处理速度' });
  const lowRate = speedChart.getByRole('img', { name: /< 0\.01 MiB\/s · 2 B$/ });
  await expect(page.getByLabel('处理速度纵轴刻度').locator('span')).toHaveText(['1', '0.75', '0.5', '0.25', '0']);
  await expect(speedChart.getByRole('img')).toHaveCount(2);
  await expect(speedChart.locator('[aria-hidden="true"]')).toBeHidden();
  await expect(lowRate).toHaveCSS('height', '4px');
  await lowRate.focus();
  await expect(page.getByRole('tooltip')).toContainText('< 0.01 MiB/s · 2 B');
  await expectNotice(67, '文件操作处理中，Lustre 操作前检查资源繁忙，仍有文件在等待检查结果。');
  await expectNotice(68, '文件操作处理中，仍有文件在等待 Lustre 操作前检查结果。');
  await expectNotice(69, '文件操作处理中，正在等待 Lustre 操作提交结果。');
  await expectNotice(70, '评估已完成。暂时无法获取源池使用率，后续迁移已暂缓。', 'error');
  await expectNotice(71, '评估已完成，操作员已取消执行。');
  await page.route('**/api/runs/7/telemetry', route => route.fulfill({ status: 503, json: { error: '读取失败' } }), { times: 1 });
  for (const id of [7, 39, 54]) {
    await page.goto('/console/#/runs/' + id);
    await expect(capsule).toHaveText('已结束');
    await expect(migrationTitle).toHaveCount(0);
    await expect(detailTabs).toHaveText(['总览', '迁移记录']);
    await expect(reportTitles).toHaveText(['运行报告', '异常报告']);
    await expect(page.locator('.rbh-report-distribution')).toContainText('暂无文件结果');
    await expect(notice).toHaveCount(0);
    if (id === 7) {
      const failure = page.getByRole('alert').filter({ hasText: '读取执行进程和统计失败' });
      await failure.getByRole('button', { name: '重试' }).click();
      await expect(failure).toHaveCount(0);
    }
    const reason = page.locator('.rbh-run-timeline').getByText(/^结束原因：/);
    if (id === 54) await expect(reason).toHaveCount(0);
    else await expect(reason).toContainText(id === 7 ? '已达到本次执行上限' : '源池使用率已降到停止阈值');
  }
});

test('running rows keep their first processing time and queued rows omit the time', async ({ page }) => {
  const startedAt = '2026-11-28T06:16:00Z';
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 4, running: 2, queued: 2, paused: 0, ended: 0, exceptionRuns: 0,
  } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({ json: {
    items: [
      { ...run, idExact: '4', state: 'queued', stateEventAt: startedAt },
      { ...run, idExact: '3', state: 'queued', stateEventAt: null },
      { ...run, idExact: '2', state: 'running', startedAt, reason: 'resumed_by_operator', stateEventAt: null },
      { ...run, idExact: '1', state: 'running', startedAt: null },
    ], total: '4', nextCursor: null,
  } }));
  await page.goto('/console/#/runs');
  const row = (id: string) => page.getByRole('row').filter({ has: page.getByRole('cell', { name: id, exact: true }) });
  await expect(row('2').locator('time')).toHaveAttribute('datetime', startedAt);
  await expect(row('1')).toContainText('处理中');
  await expect(row('1').locator('time')).toHaveCount(0);
  for (const id of ['4', '3']) {
    await expect(row(id)).toContainText('排队中');
    await expect(row(id).locator('.rbh-run-list-event-time')).toHaveCount(0);
  }
});

test('migration summary shows only positive counts in order on hover and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 900 });
  const record = (idExact: string, byState: Record<string, number | null>) => ({
    ...run, idExact, operationResults: {
      matchedCount: Object.values(byState).reduce<number>((sum, count) => sum + (count ?? 0), 0),
      pendingCount: (byState.submitting ?? 0) + (byState.submitted ?? 0) + (byState.unknown ?? 0),
      completedLogicalBytes: '1024', byState,
    },
  });
  // 旧修订缺 activation.mode，API 返回 preview，同时保留已经记录的文件操作。
  const historicalActive = {
    ...record('2', { submitted: 3, submitting: 2, completed: 1 }),
    state: 'running', activationMode: 'preview', startedAt: run.createdAt,
  };
  const items = [
    record('4', { completed: 4, deferred: 2, failed: 0, unknown: null }),
    record('3', { completed: 12, failed: null, submitting: 0 }),
    historicalActive,
    { ...record('1', { deferred: 5, submitted: 2, unknown: 3, completed: 6, failed: 4, submitting: 1 }), activationMode: 'preview' },
  ];
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 4, running: 1, queued: 0, paused: 0, ended: 3, exceptionRuns: 2,
  } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({ json: { items, total: '4', nextCursor: null } }));
  await page.route('**/api/runs/2', route => route.fulfill({ json: historicalActive }));
  await page.route('**/api/runs/2/telemetry', route => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.goto('/console/#/runs');
  const row = (id: string) => page.locator(`tr[data-row-key="${id}"]`);
  const more = (id: string) => row(id).getByRole('button', { name: '查看其他迁移指标' });
  const summary = page.getByRole('table').filter({ hasText: '其他汇总' });
  await expect(page.getByRole('columnheader', { name: '迁移情况' })).toBeVisible();
  await expect(row('2').getByText('只评估', { exact: true })).toBeVisible();
  await expect(row('4').getByText('异常 2', { exact: true })).toBeVisible();
  await expect(row('1').getByText('异常 12', { exact: true })).toBeVisible();
  await expect(row('2').getByText(/^异常/)).toHaveCount(0);
  await expect(row('3').getByText(/^异常/)).toHaveCount(0);
  await expect(more('4')).toHaveAttribute('data-exception', 'true');
  await expect(more('3')).toHaveCount(0);
  await more('4').hover();
  await expect(summary.getByRole('columnheader')).toHaveText(['其他汇总', '文件数']);
  await expect(summary.getByRole('cell')).toHaveText(['本轮跳过', '2']);
  await page.mouse.move(0, 0);
  await expect(summary).toBeHidden();
  await expect(more('2')).toHaveAttribute('data-exception', 'false');
  await more('2').focus();
  await expect(summary.getByRole('cell')).toHaveText(['处理中', '2', 'Lustre 已接收', '3']);
  await page.keyboard.press('Escape');
  await expect(summary).toBeHidden();
  await more('1').hover();
  await expect(summary.getByRole('cell')).toHaveText([
    '处理中', '1', 'Lustre 已接收', '2', '结果待确认', '3', '失败', '4', '本轮跳过', '5',
  ]);
  await page.mouse.move(0, 0);
  await row('2').getByRole('link', { name: /执行记录 #2$/ }).click();
  const overview = page.getByRole('tabpanel', { name: '总览' });
  await expect(overview.getByRole('heading', { name: '迁移进度', exact: true })).toBeVisible();
  await expect(overview.getByText('评估已完成，已进入迁移处理阶段。', { exact: true })).toBeVisible();
  await expect(overview.getByRole('button', { name: /查看已迁移文件明细，1 个/ })).toBeVisible();
  await overview.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '取消', exact: true })).toContainText('停止安排新迁移。');
});

for (const [mode, label] of [['enforced', '实际迁移'], ['preview', '只评估']]) {
  test(`overview filesystem uses the recorded policy revision for ${mode}`, async ({ page }) => {
    const root = `/api/runs/${run.idExact}`;
    const policy = `/api/policies/${run.policyIdExact}`;
    const revision = `${policy}/revisions/${run.revisionExact}`;
    const runUrl = `/console/#/runs/${run.idExact}`;
    let currentRevisionReads = 0;
    await page.route(url => url.pathname === policy, route => {
      currentRevisionReads++;
      return route.fulfill({ status: 500, json: { error: '不应读取当前修订' } });
    });
    await page.route(url => url.pathname === root, route => route.fulfill({ json: {
      ...run, activationMode: mode, startedAt: run.createdAt, state: mode === 'preview' ? 'previewed' : 'finished',
      operationResults: { matchedCount: 0, byState: {}, completedLogicalBytes: '0', pendingCount: 0 },
    } }));
    await page.route(url => url.pathname === `${root}/telemetry`, route => route.fulfill({ json: { controls: [], completions: [] } }));
    await page.route(url => url.pathname === revision, route => route.fulfill({ json: {
      idExact: run.policyIdExact, revisionExact: run.revisionExact,
      definition: { spec: { target: { filesystem: 'historical-fs' }, rules: {
        entries: [{ action: { type: 'lustre.pool_migrate', params: { sourcePool: 'hot', targetPool: 'cold' } } }],
      } } },
    } }));
    if (mode === 'enforced') {
      await page.route(url => url.pathname === revision, route =>
        route.fulfill({ status: 503, json: { error: '策略修订暂时无法读取' } }), { times: 1 });
    }
    await page.goto(runUrl);
    const aside = page.locator('.rbh-run-overview-aside');
    if (mode === 'enforced') {
      const warning = aside.getByRole('alert').filter({ hasText: '读取执行时的策略修订失败' });
      await expect(warning).toContainText('策略修订暂时无法读取');
      await expect(aside.locator('.rbh-run-direction')).toHaveCount(0);
      await expect(page.locator('.rbh-finished-report')).toBeVisible();
      await warning.getByRole('button', { name: '重试读取策略修订' }).click();
      await expect(warning).toHaveCount(0);
    }
    await expect(aside.locator('.rbh-run-direction')).toContainText('迁移方向');
    await expect(aside.locator('.rbh-run-context > div')).toHaveText([
      '文件系统：historical-fs', `执行模式：${label}`, '策略模式：持续运行',
    ]);
    const filesystem = aside.getByRole('link', { name: 'historical-fs', exact: true });
    await expect(filesystem).toHaveAttribute('href', /#\/resources\/detail\?filesystem=historical-fs$/);
    await filesystem.click();
    await expect(page).toHaveURL(/#\/resources\/detail\?filesystem=historical-fs$/);
    await expect(page.locator('.rbh-resource-detail')).toContainText('historical-fs');
    if (mode === 'enforced') {
      await page.route(url => url.pathname === revision, route =>
        route.fulfill({ status: 404, json: { error: '策略修订不存在' } }), { times: 1 });
      await page.goto(runUrl);
      await expect(aside.getByRole('alert')).toContainText('执行时的策略修订不可用');
      await expect(aside.getByRole('button', { name: '重试读取策略修订' })).toHaveCount(0);
      await expect(filesystem).toHaveCount(0);
      await expect(page.locator('.rbh-finished-report')).toBeVisible();
    }
    expect(currentRevisionReads).toBe(0);
  });
}

test('finished migration reports include pending files and export all exceptions regardless of filters', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  const results = {
    matchedCount: 12, pendingCount: 2, completedLogicalBytes: '3807379456',
    byState: { completed: 6, submitted: 1, deferred: 2, failed: 2, unknown: 1 },
  };
  await page.route(url => url.pathname === root, route => route.fulfill({
    json: { ...run, startedAt: run.createdAt, hasPendingOperations: true, operationResults: results },
  }));
  await page.route(url => url.pathname === `${root}/telemetry`, route => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.route(url => url.pathname === `${root}/operations/summary`, route => route.fulfill({ json: results }));
  const pinnedDefinition = `/api/policies/${run.policyIdExact}/revisions/${run.revisionExact}/definition`;
  await page.route(request => request.pathname === pinnedDefinition, route =>
    route.fulfill({ body: 'metadata:\n  name: 执行时的策略', contentType: 'text/plain' }));
  const url = `/console/#/runs/${run.idExact}?operationState=failed&path=one&fid=abc&reason=layout`;
  await page.goto(url);
  const report = page.locator('.rbh-finished-report');
  await expect(report.locator('.rbh-report-metric strong')).toHaveText(['12 个', '3.55 GiB', '5 个']);
  await expect(report.locator('.rbh-report-summary .rbh-report-legend > span')).toHaveText([
    '已迁移6 个', 'Lustre 已接收1 个', '本轮跳过2 个', '失败2 个', '结果待确认1 个',
  ]);
  const segments = report.locator('.rbh-report-bar span');
  expect(await segments.evaluateAll(items => items.map(item => getComputedStyle(item).flexGrow))).toEqual(['6', '1', '2', '2', '1']);
  await expect(report.getByRole('link', { name: '导出异常报告' })).toHaveAttribute('href', `${root}/reports/exceptions`);
  await expect(report.locator('.rbh-report-exceptions')).not.toContainText('GiB');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await report.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await report.getByRole('button', { name: /结果待确认/ }).press('Enter');
  await expect(page).toHaveURL(/\?operationState=unknown&tab=operations$/);
  await page.goto(url + '&tab=report');
  await expect(page.locator('.rbh-run-detail-drawer').getByRole('tab')).toHaveText(['总览', '迁移记录']);
  const download = page.getByRole('link', { name: '导出运行报告' });
  await expect(download).toHaveAttribute('href', /reports\/run\?.*state=failed/);
  await expect(page.getByText('策略原文', { exact: true })).toBeVisible();
  await expect(page.locator('.rbh-run-details pre')).toContainText('name: 执行时的策略');
  await page.getByRole('button', { name: '返回总览' }).click();
  await expect(report).toBeVisible();
  await expect(page.getByRole('tab', { name: '报告', exact: true })).toHaveCount(0);
  await page.locator('.rbh-run-detail-drawer').getByRole('button', { name: '下载 JSON 报告' }).click();
  const rawReport = page.getByRole('link', { name: '运行报告 JSON', exact: true });
  await expect(rawReport).toHaveAttribute('href', `${root}/reports/run`);
  await expect(page.getByRole('link', { name: '异常报告 JSON', exact: true })).toHaveAttribute('href', `${root}/reports/exceptions`);
  const filename = `run-${run.idExact}.json`;
  await page.context().route(u => u.pathname === `${root}/reports/run` && !u.search, route => route.fulfill({
    headers: { 'Content-Disposition': `attachment; filename="${filename}"` },
    json: { operations: [] },
  }));
  const directDownload = page.waitForEvent('download');
  await rawReport.click();
  expect((await directDownload).suggestedFilename()).toBe(filename);
});

for (const activationMode of ['enforced', 'preview']) {
  test(`finished archive shows reports with completed file labels (${activationMode})`, async ({ page }) => {
    const root = `/api/runs/${run.idExact}`;
    await page.route(u => u.pathname === root, route => route.fulfill({ json: {
      ...run, activationMode, startedAt: run.createdAt, isPoolMigration: false,
      operationResults: { matchedCount: 3, completedLogicalBytes: '2048', byState: { completed: 2, submitted: 1 } },
    } }));
    await page.route(u => u.pathname === root + '/telemetry', route => route.fulfill({ json: { controls: [], completions: [] } }));
    await page.goto(`/console/#/runs/${run.idExact}`);
    const report = page.locator('.rbh-finished-report');
    await expect(report.locator('h2')).toHaveText(['运行报告', '异常报告']);
    await expect(report).toContainText('已完成文件总大小');
    await expect(report.locator('.rbh-report-summary .rbh-report-legend')).toContainText('已完成2 个');
    await expect(report).not.toContainText('已迁移');
    const legend = report.locator('.rbh-report-summary .rbh-report-legend');
    await expect(legend.getByRole('button')).toHaveText(['已完成2 个', '处理中0 个', 'Lustre 已接收1 个']);
    await expect(report.locator('.rbh-report-bar span')).toHaveCount(2);
    await legend.getByRole('button', { name: /已完成/ }).click();
    await expect(page).toHaveURL(/operationState=completed/);
  });
}

test('overview exception cards open their operation tags on click only, including zero matches', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  const results = {
    matchedCount: 2, byState: { deferred: 1, failed: 1 }, completedLogicalBytes: '0', pendingCount: 0,
    byReason: [{ reason: 'layout_swap_failed', count: 2, byState: { deferred: 1, failed: 1 } }],
  };
  await page.route(url => url.pathname === root, route => route.fulfill({
    json: {
      ...run, startedAt: run.createdAt, operationResults: results,
      directoryScope: { excludedByReason: { link_outside_scope: 1 }, deferredByReason: {} },
    },
  }));
  await page.route(url => url.pathname === `${root}/telemetry`, route => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.route(url => url.pathname === `${root}/operations/summary`, route => route.fulfill({ json: results }));
  await page.route(url => url.pathname === `${root}/operations`, route => {
    const state = new URL(route.request().url()).searchParams.get('state');
    const items = ['deferred', 'failed'].filter(value => !state || value === state)
      .map((value, i) => ({ ...file, idExact: String(i + 1), state: value, paths: [`/data/${value}.bin`] }));
    return route.fulfill({ json: { items, nextCursor: null } });
  });
  await page.goto(`/console/#/runs/${run.idExact}`);
  const overview = page.getByRole('tab', { name: '总览', exact: true });
  const stats = page.getByRole('group', { name: '文件处理统计' });
  const rows = page.locator('.rbh-operation-table tr[data-row-key]');
  const summary = page.locator('.rbh-report-summary');
  const exceptions = page.locator('.rbh-report-exceptions');
  await expect(summary).toHaveCSS('height', '122px');
  await expect(exceptions).toHaveCSS('height', '76px');
  await expect(exceptions.getByRole('button')).toHaveText(['本轮跳过1 个', '失败1 个', '结果待确认0 个']);
  for (const state of ['deferred', 'failed', 'unknown']) {
    const card = page.locator(`.rbh-overview-result-link[data-state="${state}"]`);
    await card.hover();
    await expect(card).toHaveCSS('cursor', 'pointer');
    await expect(overview).toHaveAttribute('aria-selected', 'true');
    await card.click();
    const count = state === 'unknown' ? 0 : 1;
    await expect(stats.locator(`button[data-state="${state}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(stats.locator('[aria-live]')).toHaveText(`总计 ${count} 个`);
    await expect(rows).toHaveCount(count);
    if (count) await expect(rows).toContainText(`${state}.bin`);
    else await expect(page.getByText('没有符合筛选条件的操作')).toBeVisible();
    await overview.click();
  }
  const legacyFilters = new URLSearchParams({
    tab: 'exceptions', exceptionState: 'failed', fid: file.fid, path: '/data', reason: 'layout_swap',
  });
  await page.goto(`/console/#/runs/${run.idExact}?${legacyFilters}`);
  await expect.poll(() => Object.fromEntries(new URLSearchParams(new URL(page.url()).hash.split('?')[1])))
    .toEqual({ tab: 'operations', operationState: 'failed', fid: file.fid, path: '/data', reason: 'layout_swap' });
  await expect(page.getByText('目录范围初始评估', { exact: true })).toBeVisible();
  await expect(page.getByText('原因汇总', { exact: true })).toBeVisible();
  const summaryRow = page.getByRole('table').filter({ has: page.getByRole('columnheader', { name: '操作数' }) })
    .getByRole('row').filter({ hasText: 'layout_swap_failed' });
  await expect(summaryRow).toHaveCount(1);
  await expect(summaryRow.getByRole('cell').last()).toHaveText('1');
  await expect(summaryRow).not.toContainText('本轮跳过');
});

test('file records retain rows on refresh failure and hide inconsistent ranges until retry', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  let finished = false;
  let fail = true;
  await page.route(u => u.pathname === root, route => route.fulfill({ json: {
    ...run, startedAt: run.createdAt, hasPendingOperations: !finished,
  } }));
  await page.route(u => u.pathname === `${root}/operations/summary`, route => {
    const count = finished ? 1 : 2;
    return route.fulfill({ json: { matchedCount: count, byState: { submitting: count }, completedLogicalBytes: '0' } });
  });
  await page.route(u => u.pathname === `${root}/operations`, route => finished && fail
    ? route.fulfill({ status: 503, json: { error: '稍后再试' } })
    : route.fulfill({ json: { items: [{ ...file, state: 'submitting' }], nextCursor: null } }));
  await page.goto(`/console/#/runs/${run.idExact}?tab=operations&operationState=processing`);
  const operations = page.locator('.rbh-run-operations');
  const pager = operations.locator('.ant-pagination-total-text');
  await expect(operations.locator('.rbh-operation-file-name')).toBeVisible();
  await expect(operations.locator('[aria-live="polite"]').first()).toContainText('总计 2 个');
  await expect(pager).toHaveText('第 1 页');
  finished = true;
  await expect(operations.getByText('刷新文件记录失败')).toBeVisible({ timeout: 12_000 });
  const fileName = operations.locator('.rbh-operation-file-name');
  const dialog = page.getByRole('dialog', { name: '文件结果' });
  await fileName.click();
  await expect(dialog).toContainText('以下为上次读取的结果');
  await dialog.press('Escape');
  await expect(dialog).toBeHidden();
  fail = false;
  await operations.getByRole('button', { name: '重试' }).click();
  await expect(pager).toHaveText('第 1-1 条/总共 1 条');
  await expect(operations.getByText('刷新文件记录失败')).toHaveCount(0);
  await fileName.click();
  await expect(dialog).toBeVisible();
  await expect(dialog).not.toContainText('以下为上次读取的结果');
});

test('file records can use a known cursor and retain a slow summary during background refresh', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  await page.clock.install();
  let holdFirstPage = false;
  let secondPageEmpty = false;
  let releaseRefresh = () => {};
  const refreshGate = new Promise<void>(resolve => { releaseRefresh = resolve; });
  let summaryReads = 0;
  let releaseSummary = () => {};
  let releaseQueuedSummary = () => {};
  const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
  const queuedSummaryGate = new Promise<void>(resolve => { releaseQueuedSummary = resolve; });
  await page.route(u => u.pathname === root, route => route.fulfill({
    json: { ...run, startedAt: run.createdAt, hasPendingOperations: true },
  }));
  await page.route(u => u.pathname === `${root}/operations/summary`, async route => {
    await (++summaryReads === 1 ? summaryGate : queuedSummaryGate);
    await route.fulfill({ json: { matchedCount: 2, byState: { submitting: 2 }, completedLogicalBytes: '0' } }).catch(() => {});
  });
  await page.route(u => u.pathname === `${root}/operations`, async route => {
    const after = new URL(route.request().url()).searchParams.get('afterId');
    const row = { ...file, idExact: after ? '2' : '1', state: 'submitting', paths: [after ? '/data/second' : '/data/first'] };
    if (after && secondPageEmpty) return route.fulfill({ json: { items: [], nextCursor: null } });
    if (!after && holdFirstPage) {
      holdFirstPage = false;
      await refreshGate;
      // Changing cursors can abort the superseded first-page request.
      await route.fulfill({ json: { items: [row], nextCursor: '1' } }).catch(() => {});
      return;
    }
    return route.fulfill({ json: { items: [row], nextCursor: after || secondPageEmpty ? null : '1' } });
  });

  await page.goto(`/console/#/runs/${run.idExact}?tab=operations&operationState=processing`);
  const operations = page.locator('.rbh-run-operations');
  await expect(operations.getByRole('button', { name: 'first', exact: true })).toBeVisible();
  holdFirstPage = true;
  const refresh = page.waitForRequest(request => {
    const url = new URL(request.url());
    return url.pathname === `${root}/operations` && !url.searchParams.has('afterId');
  });
  try {
    await page.clock.fastForward(5_100);
    await refresh;
    // The first request must complete despite the queued refresh. The queued request is still held.
    releaseSummary();
    await expect(operations.getByText('总计 2 个', { exact: true })).toBeVisible();
    const next = operations.getByRole('button', { name: '下一页' });
    await expect(next).toBeEnabled();
    await next.click();
    await expect(operations.getByRole('button', { name: 'second', exact: true })).toBeVisible();
    secondPageEmpty = true;
    await page.clock.fastForward(5_100);
    await expect(operations.getByRole('button', { name: 'first', exact: true })).toBeVisible();
    await expect(operations.getByRole('button', { name: '上一页' })).toBeDisabled();
  } finally {
    releaseRefresh();
    releaseSummary();
    releaseQueuedSummary();
  }
});

test('filtered cursor pages discard the old offset when processing files finish', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  let settled = false;
  await page.route(/\/api\/runs(?:\?|$)/, route => route.fulfill({ json: { items: [], total: '0', nextCursor: null } }));
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 0, running: 0, paused: 0, ended: 0, exceptionRuns: 0 } }));
  await page.route(u => u.pathname === root, route => route.fulfill({ json: { ...run, startedAt: run.createdAt, hasPendingOperations: true } }));
  await page.route(u => u.pathname === `${root}/operations/summary`, route => {
    const count = settled ? 2 : 3;
    return route.fulfill({ json: { matchedCount: count, byState: { submitting: count }, completedLogicalBytes: '0' } });
  });
  await page.route(u => u.pathname === `${root}/operations`, route => {
    const q = new URL(route.request().url()).searchParams;
    expect(q.get('processingOnly')).toBe('true');
    const after = Number(q.get('afterId'));
    const id = Math.max(settled ? 2 : 1, after + 1);
    return route.fulfill({ json: { items: [{ ...file, idExact: String(id), state: 'submitting' }],
      nextCursor: id < 3 ? String(id) : null } });
  });
  await page.goto(`/console/#/runs/${run.idExact}?tab=operations&operationState=processing`);
  const pagination = page.locator('.rbh-run-operations .console-pagination');
  await pagination.getByRole('button', { name: '下一页' }).click();
  await expect(pagination).toContainText('第 2-2 条/总共 3 条');
  await pagination.getByRole('button', { name: '下一页' }).click();
  await expect(pagination).toContainText('第 3-3 条/总共 3 条');
  await page.locator('.rbh-operation-file-name').click();
  await page.waitForResponse(r => r.url().includes(root + '/operations?') && new URL(r.url()).searchParams.has('afterId'));
  await expect(pagination).toContainText('第 3-3 条/总共 3 条');
  await expect(page.getByRole('dialog', { name: '文件结果' })).toBeVisible();
  settled = true;
  await expect(pagination).toContainText('第 1-1 条/总共 2 条', { timeout: 12_000 });
  await expect(pagination.getByRole('button', { name: '上一页' })).toBeDisabled();
  const dialog = page.getByRole('dialog', { name: '文件结果' });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('以下为上次读取的结果');
  await dialog.press('Escape');
  await pagination.getByRole('button', { name: '下一页' }).click();
  await expect(pagination).toContainText('第 2-2 条/总共 2 条');
  await expect(dialog).toBeHidden();
});

test('migration file names open the correct result with pointer and keyboard across numbered cursor pages', async ({ page }) => {
  const url = `/api/runs/${run.idExact}`;
  const fullName = '包含中文与空格的很长文件名称-用于检查表格截断与展示.nc';
  const items = [
    { ...file, idExact: '9007199254740994', paths: [`/research/${fullName}`], sizeExact: '36700160', state: 'completed' },
    { ...file, idExact: '9007199254740995', paths: ['/research/data.bin'], state: 'completed' },
    { ...file, idExact: '9007199254740996', paths: null, state: 'failed' },
  ];
  await page.route(u => u.pathname === url, route => route.fulfill({
    json: { ...run, startedAt: run.createdAt, isPoolMigration: true, hasPendingOperations: false },
  }));
  await page.route(u => u.pathname === `${url}/telemetry`, route => route.fulfill({ json: { controls: [], completions: [] } }));
  await page.route(u => u.pathname === `${url}/operations/summary`, route => route.fulfill({
    json: { matchedCount: 3, completedLogicalBytes: '9007199254740993', byState: { completed: 2, failed: 1 } },
  }));
  const requests: (string | null)[] = [];
  await page.route(u => u.pathname === `${url}/operations`, route => {
    const query = new URL(route.request().url()).searchParams;
    const after = query.get('afterId');
    requests.push(after);
    const filtered = query.has('state') ? items.filter(row => row.state === query.get('state')) : items;
    const offset = filtered.findIndex(row => row.idExact === after) + 1;
    return route.fulfill({ json: {
      items: filtered.slice(offset, offset + 2), nextCursor: filtered.length > offset + 2 ? filtered[offset + 1].idExact : null,
    } });
  });
  await page.goto(`/console/#/runs/${run.idExact}?tab=operations`);
  const ops = page.locator('.rbh-run-operations');
  const pager = ops.locator('.ant-pagination');
  const result = page.getByRole('dialog', { name: '文件结果' });
  await expect(pager).toContainText('第 1-2 条/总共 3 条');
  await ops.locator('button[data-state="completed"]').focus();
  await expect(page.getByRole('tooltip')).toHaveText('9,007,199,254,740,993 B');
  await expect(ops.getByRole('columnheader')).toHaveText([
    '文件', '文件大小', '路径', '处理方式', '处理结果', '原因', 'FID / 文件系统',
  ]);
  await expect(ops.getByText('查看文件结果')).toHaveCount(0);
  await expect(ops.getByRole('columnheader', { name: '文件大小' })).toHaveCSS('width', '96px');
  const name = ops.getByRole('button', { name: fullName, exact: true });
  await expect(ops.getByRole('row').filter({ hasText: fullName }).getByRole('cell').nth(1)).toHaveText('35 MiB');
  await name.hover();
  await expect(page.getByRole('tooltip').filter({ hasText: fullName })).toBeVisible();
  await name.click();
  await expect(result).toContainText(`/research/${fullName}`);
  await result.press('Escape');
  await expect(result).toBeHidden();
  await ops.getByRole('button', { name: 'data.bin' }).press('Enter');
  await expect(result).toContainText('/research/data.bin');
  await result.press('Escape');
  await expect(result).toBeHidden();
  await pager.getByText('2', { exact: true }).click();
  await expect(pager).toContainText('第 3-3 条/总共 3 条');
  await expect(pager.getByRole('button', { name: '下一页' })).toBeDisabled();
  await ops.getByRole('button', { name: file.fid, exact: true }).press('Space');
  await expect(result).toContainText(file.fid);
  await result.press('Escape');
  await expect(result).toBeHidden();
  await pager.getByRole('button', { name: '上一页' }).click();
  await expect(pager).toContainText('第 1-2 条/总共 3 条');
  await pager.getByRole('button', { name: '下一页' }).click();
  await expect(pager).toContainText('第 3-3 条/总共 3 条');
  await ops.getByRole('button', { name: /失败 1/ }).click();
  await expect(pager).toContainText('第 1-1 条/总共 1 条');
  await expect(pager.locator('.ant-pagination-item-active')).toHaveText('1');
  expect(requests).toEqual([null, items[1].idExact, null, items[1].idExact, null]);
});

test('operation tags toggle the status filter and retain the path filter and other counts', async ({ page }) => {
  const items = [
    { ...file, idExact: '101', paths: ['/data/a.bin'], state: 'completed' },
    { ...file, idExact: '102', paths: ['/data/b.bin'], state: 'submitted' },
    { ...file, idExact: '103', paths: ['/archive/c.bin'], state: 'submitted' },
  ];
  const operationPath = `/api/runs/${run.idExact}/operations`;
  await page.route((url) => url.pathname === `/api/runs/${run.idExact}`, route => route.fulfill({
    json: { ...run, startedAt: run.createdAt, isPoolMigration: true, hasPendingOperations: false },
  }));
  await page.route((url) => url.pathname === `/api/runs/${run.idExact}/telemetry`, route => route.fulfill({
    json: { controls: [], completions: [] },
  }));
  const filterItems = (url: URL) => items.filter(row =>
    row.paths[0].includes(url.searchParams.get('path') ?? '')
    && (!url.searchParams.has('state') || row.state === url.searchParams.get('state')));
  const summaryFilters: URLSearchParams[] = [];
  await page.route((url) => url.pathname === `${operationPath}/summary`, route => {
    const url = new URL(route.request().url());
    summaryFilters.push(url.searchParams);
    const rows = filterItems(url);
    return route.fulfill({ json: {
      matchedCount: rows.length, completedLogicalBytes: '1024',
      byState: {
        completed: rows.filter(row => row.state === 'completed').length,
        submitted: rows.filter(row => row.state === 'submitted').length,
        failed: rows.filter(row => row.state === 'failed').length,
      },
    } });
  });
  await page.route((url) => url.pathname === operationPath, route => route.fulfill({
    json: { items: filterItems(new URL(route.request().url())), nextCursor: null },
  }));
  await page.goto(`/console/#/runs/${run.idExact}?tab=operations`);

  const detail = page.locator('.rbh-run-detail-drawer');
  const stats = detail.getByRole('group', { name: '文件处理统计' });
  const accepted = stats.getByRole('button', { name: /Lustre 已接收/ });
  const total = stats.locator('[aria-live]');
  const pathDraft = detail.getByRole('textbox', { name: '路径包含' });
  const search = detail.getByRole('button', { name: '查询', exact: true });
  const deferred = stats.getByRole('button', { name: /本轮跳过/ });
  const runReport = detail.getByRole('link', { name: '导出运行报告', exact: true });
  const exceptionReport = detail.getByRole('link', { name: '导出异常报告', exact: true });
  const exportPath = detail.getByRole('button', { name: /^导出路径包含：/ });
  const allPaths = detail.getByText('导出路径：全部路径', { exact: true });
  const reportPath = `/api/runs/${run.idExact}/reports`;
  await expect(total).toHaveText('总计 3 个');
  await expect(detail.getByText('第 1-3 条/总共 3 条')).toBeVisible();
  await pathDraft.fill('/data/');
  await expect(runReport).toHaveCount(0);
  await expect(allPaths).toHaveCount(0);
  await deferred.click();
  await expect(allPaths).toBeVisible();
  await expect(runReport).toHaveAttribute('href', `${reportPath}/run?state=deferred`);
  await expect(exceptionReport).toHaveAttribute('href', `${reportPath}/exceptions?state=deferred`);
  await search.click();
  await expect(allPaths).toHaveCount(0);
  await expect(exportPath).toHaveCount(0);
  const scopedReport = new URLSearchParams({ state: 'deferred', path: '/data/' });
  await expect(runReport).toHaveAttribute('href', `${reportPath}/run?${scopedReport}`);
  await expect(exceptionReport).toHaveAttribute('href', `${reportPath}/exceptions?${scopedReport}`);
  await deferred.click();
  await expect(total).toHaveText('总计 2 个');
  await expect(detail.getByText('a.bin', { exact: true })).toBeVisible();
  await accepted.click();
  await expect(accepted).toHaveAttribute('aria-pressed', 'true');
  await expect(accepted.locator('.rbh-operation-filter-icon')).toBeVisible();
  await expect(total).toHaveText('总计 1 个');
  await expect(detail.getByText('第 1-1 条/总共 1 条')).toBeVisible();
  await expect(detail.getByText('a.bin', { exact: true })).toHaveCount(0);
  await expect(detail.getByText('b.bin', { exact: true })).toBeVisible();
  await expect(stats.getByRole('button', { name: /已迁移 1 个/ })).toBeVisible();
  await accepted.press('Enter');
  await expect(accepted).toHaveAttribute('aria-pressed', 'false');
  await expect(total).toHaveText('总计 2 个');
  await expect(detail.getByText('a.bin', { exact: true })).toBeVisible();
  await expect(pathDraft).toHaveValue('/data/');
  await expect(stats.locator('.rbh-operation-state')).toHaveText(['已迁移', '处理中', 'Lustre 已接收', '本轮跳过', '失败', '结果待确认']);
  await expect(stats.locator('strong')).toHaveText(['1 个 / 1 KiB', '0', '1', '0', '0', '0']);
  await deferred.click();
  await expect(total).toHaveText('总计 0 个');
  await expect(detail.getByText('没有符合筛选条件的操作')).toBeVisible();
  await expect(detail.getByText('第 0-0 条/总共 0 条')).toBeVisible();
  await expect(stats.locator('strong')).toHaveText(['1 个 / 1 KiB', '0', '1', '0', '0', '0']);
  await expect(stats.locator('[aria-pressed="true"] .rbh-operation-filter-icon')).toHaveCount(1);

  await pathDraft.fill('/archive/');
  items[1].state = 'failed';
  await stats.getByRole('button', { name: /失败 0/ }).click();
  await expect(pathDraft).toHaveValue('/archive/');
  await expect(total).toHaveText('总计 1 个');
  await expect(detail.getByText('b.bin', { exact: true })).toBeVisible();
  await expect(exportPath).toHaveText('导出路径包含：/data/');
  const failedReport = new URLSearchParams({ state: 'failed', path: '/data/' });
  await expect(exceptionReport).toHaveAttribute('href', `${reportPath}/exceptions?${failedReport}`);
  await expect(runReport).toHaveAttribute('href', `${reportPath}/run?${failedReport}`);

  await accepted.click();
  await expect(total).toHaveText('总计 0 个');
  await expect(pathDraft).toHaveValue('/archive/');
  await search.click();
  await expect(total).toHaveText('总计 1 个');
  await expect(detail.getByText('c.bin', { exact: true })).toBeVisible();
  await expect(exportPath).toHaveCount(0);
  await pathDraft.fill('/unapplied/');
  await page.goBack();
  await expect(pathDraft).toHaveValue('/data/');
  await expect(total).toHaveText('总计 0 个');
  items[1].state = 'completed';
  await page.goBack();
  await expect(page).toHaveURL(/[#?&]operationState=failed(?:&|$)/);
  await expect(total).toHaveText('总计 0 个');
  await expect(detail.getByText('b.bin', { exact: true })).toHaveCount(0);
  items[1].state = 'submitted';
  await page.goForward();
  await expect(total).toHaveText('总计 1 个');
  await expect(detail.getByText('b.bin', { exact: true })).toBeVisible();
  await page.goForward();
  await expect(pathDraft).toHaveValue('/archive/');
  const longPath = `/${'deep-directory/'.repeat(32)}`;
  await pathDraft.fill(longPath);
  await search.click();
  await expect(exportPath).toHaveCount(0);
  await pathDraft.fill('/discard/');
  await expect(exportPath).toHaveText(`导出路径包含：${longPath}`);
  await exportPath.press('Enter');
  await expect(page.locator('.rbh-operation-export-path-full')).toHaveText(longPath);
  await detail.getByRole('button', { name: '重置筛选', exact: true }).click();
  await expect(pathDraft).toHaveValue('');
  await expect(total).toHaveText('总计 3 个');
  expect(summaryFilters.every(query => !query.has('state'))).toBeTruthy();
});

test('operation tags keep FID and reason and switch away from the combined processing filter', async ({ page }) => {
  const root = `/api/runs/${run.idExact}`;
  await page.route(url => url.pathname === root, route => route.fulfill({ json: { ...run, startedAt: run.createdAt } }));
  const params = new URLSearchParams({ tab: 'operations', operationState: 'processing', fid: file.fid, reason: 'pending', path: '/data' });
  const requests: URLSearchParams[] = [];
  await page.route(url => url.pathname === `${root}/operations/summary`, route => {
    const query = new URL(route.request().url()).searchParams;
    expect(query.get('fid')).toBe(file.fid);
    expect(query.get('reason')).toBe('pending');
    expect(query.has('processingOnly') || query.has('state')).toBeFalsy();
    return route.fulfill({ json: { matchedCount: 4, completedLogicalBytes: '0', byState: { submitted: 1, submitting: 2, unknown: 1 } } });
  });
  await page.route(url => url.pathname === `${root}/operations`, route => {
    requests.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });
  await page.goto(`/console/#/runs/${run.idExact}?${params}`);
  const stats = page.getByRole('group', { name: '文件处理统计' });
  const total = stats.locator('[aria-live]');
  await expect(total).toHaveText('总计 3 个');
  const group = stats.getByRole('group', { name: '处理中明细' });
  const combined = group.getByRole('button', { name: '处理中合计 3', exact: true, pressed: true });
  const search = page.locator('.rbh-operation-filters');
  await expect(search.getByText('处理中（含 Lustre 已接收）')).toHaveCount(0);
  await expect(search).toContainText(`FID：${file.fid}`);
  await expect(search).toContainText('原因包含：pending');
  await expect(combined.locator('.rbh-operation-filter-icon')).toBeVisible();
  await expect(group).toHaveAttribute('data-filtered', 'true');
  await expect(group).not.toHaveCSS('box-shadow', 'none');
  await expect(group.locator('.rbh-operation-stat-tag').first()).toHaveCSS('box-shadow', 'none');
  await expect(stats.locator('.rbh-operation-filter-icon')).toHaveCount(1);
  await expect.poll(() => requests.at(-1)?.get('processingOnly')).toBe('true');
  await combined.press('Enter');
  await expect(total).toHaveText('总计 4 个');
  await expect(group.getByRole('button')).toHaveCount(2);
  await expect(stats.locator('.rbh-operation-filter-icon')).toHaveCount(0);
  await expect(search.getByRole('textbox', { name: '路径包含' })).toHaveValue('/data');
  await expect.poll(() => requests.at(-1)?.has('processingOnly')).toBeFalsy();
  await page.goBack();
  await expect(combined).toBeVisible();
  const tag = group.getByRole('button', { name: /处理中 2/ });
  await tag.click();
  await expect(total).toHaveText('总计 2 个');
  await expect(combined).toHaveCount(0);
  await expect(group).toHaveAttribute('data-filtered', 'false');
  await expect(tag.locator('.rbh-operation-filter-icon')).toBeVisible();
  await expect.poll(() => requests.at(-1)?.get('state')).toBe('submitting');
  expect(requests.at(-1)?.has('processingOnly')).toBeFalsy();
  await tag.click();
  await expect(total).toHaveText('总计 4 个');
  await expect.poll(() => requests.at(-1)?.has('state')).toBeFalsy();
  const accepted = group.getByRole('button', { name: /Lustre 已接收 1/ });
  await accepted.click();
  await expect(total).toHaveText('总计 1 个');
  await expect(group).toHaveCSS('box-shadow', 'none');
  await expect(accepted).not.toHaveCSS('box-shadow', 'none');
  await expect(accepted.locator('.rbh-operation-filter-icon')).toBeVisible();
  await expect.poll(() => requests.at(-1)?.get('state')).toBe('submitted');
  await accepted.click();
  await expect(total).toHaveText('总计 4 个');
  await stats.getByRole('button', { name: /失败 0/ }).click();
  await expect(total).toHaveText('总计 0 个');
  const filteredReport = search.getByRole('link', { name: '导出异常报告' });
  await expect(filteredReport).toHaveAttribute('href', root + '/reports/exceptions?' +
    new URLSearchParams({ state: 'failed', reason: 'pending', fid: file.fid, path: '/data' }));
  await expect(search.getByRole('link', { name: '导出运行报告' })).toHaveAttribute('href', root + '/reports/run?' +
    new URLSearchParams({ state: 'failed', reason: 'pending', fid: file.fid, path: '/data' }));
  await expect(accepted).toHaveCSS('box-shadow', 'none');
  await expect(stats.getByRole('button', { name: /失败 0/ })).not.toHaveCSS('box-shadow', 'none');
  await expect(group.getByText('处理中合计 3', { exact: true })).toBeVisible();
  await expect(group.locator('strong')).toHaveText(['2', '1']);
  expect(requests.every(q => q.get('fid') === file.fid && q.get('reason') === 'pending' && q.get('path') === '/data')).toBeTruthy();

  // 旧异常页签的筛选独立于普通文件状态，不能误查成功记录。
  params.set('tab', 'exceptions');
  params.set('operationState', 'completed');
  await page.goto(`/console/#/runs/${run.idExact}?${params}`);
  await expect.poll(() => requests.at(-1)?.get('exceptionsOnly')).toBe('true');
  expect(requests.at(-1)?.has('state')).toBeFalsy();
  await expect(total).toHaveText('总计 1 个');
  await page.getByRole('button', { name: '清除异常文件筛选' }).click();
  await expect(total).toHaveText('总计 4 个');
  params.set('exceptionState', 'unknown');
  await page.goto(`/console/#/runs/${run.idExact}?${params}`);
  await expect.poll(() => requests.at(-1)?.get('state')).toBe('unknown');
  await expect(total).toHaveText('总计 1 个');
});

test('run statistics and unified search filter across cursor pages with removable toolbar tags', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 4, running: 1, queued: 0, paused: 1, ended: 2, exceptionRuns: 1,
    completedObjects: 0, failedObjects: 1, completedLastDay: 0, completedLogicalBytes: '0',
  } }));
  const records = [
    { ...run, idExact: '4', policyName: '冷数据归档', revisionExact: '1', state: 'finished' },
    { ...run, idExact: '3', policyName: '热数据迁移', revisionExact: '7', state: 'paused' },
    { ...run, idExact: '2', policyName: '运行中策略', revisionExact: '2', state: 'running' },
    { ...run, idExact: '1', policyName: '失败对象策略', revisionExact: '8', state: 'finished',
      operationResults: { matchedCount: 1, pendingCount: 0, completedLogicalBytes: '0', byState: { failed: 1 } } },
  ];
  const reads: string[] = [];
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const cursor = params.get('beforeId');
    reads.push(cursor ?? 'first');
    const search = params.get('policyName')?.toLowerCase();
    const filtered = records.filter(row => {
      const group = params.get('group');
      if (group === 'running' && row.state !== 'running') return false;
      if (group === 'paused' && row.state !== 'paused') return false;
      if (group === 'ended' && ['queued', 'running', 'paused'].includes(row.state)) return false;
      if (group === 'exceptions' && !('operationResults' in row && row.operationResults.byState.failed)) return false;
      if (search && !row.policyName.toLowerCase().includes(search) && row.revisionExact !== search) return false;
      return true;
    });
    const index = (Number(params.get('page') ?? 1) - 1) * 10;
    return route.fulfill({ json: { items: filtered.slice(index, index + 10), total: String(filtered.length), nextCursor: null } });
  });
  await page.goto('/console/#/runs');
  for (const [title, icon] of [
    ['处理中', 'loading'], ['已暂停', 'pause-circle'], ['已结束', 'check-circle'], ['有失败、跳过或待确认', 'exclamation-circle'],
  ]) await expect(page.getByRole('button', { name: `筛选${title}`, exact: true }).locator(`.anticon-${icon}`)).toBeVisible();
  await expect(page.getByLabel('策略 ID', { exact: true })).toHaveCount(0);
  await expect(page.getByLabel('运行 ID', { exact: true })).toHaveCount(0);
  const beforeSearch = await page.getByLabel('策略名称或修订版本').boundingBox();
  await page.getByRole('button', { name: '筛选已暂停', exact: true }).click();
  await expect(page).toHaveURL(/runGroup=paused/);
  await expect(page.getByRole('row').filter({ hasText: '热数据迁移' })).toBeVisible();
  const tag = page.locator('.ant-pro-table-list-toolbar .ant-tag').filter({ hasText: '已暂停' });
  await expect(tag).toBeVisible();
  const afterSearch = await page.getByLabel('策略名称或修订版本').boundingBox();
  expect(Math.abs(afterSearch!.x - beforeSearch!.x)).toBeLessThanOrEqual(1);
  expect((await tag.boundingBox())!.x).toBeLessThan(afterSearch!.x);
  const selectedMetric = page.getByRole('button', { name: '筛选已暂停', exact: true });
  await expect(selectedMetric).toHaveCSS('background-color', 'rgb(247, 250, 255)');
  await expect(selectedMetric.locator('.rbh-stat-selected-badge')).toHaveText('已筛选');
  await expect(selectedMetric.locator('.rbh-stat-selected-badge .anticon-filter')).toBeVisible();
  await expect(tag).toHaveCSS('border-radius', '2px');
  await expect(tag).toHaveCSS('border-top-width', '0px');
  await expect(tag.locator('.anticon-close-circle')).toBeVisible();
  await tag.locator('.ant-tag-close-icon').click();
  await expect(page).not.toHaveURL(/runGroup=/);
  await page.getByRole('button', { name: '筛选处理中', exact: true }).press('Enter');
  await expect(page.getByRole('row').filter({ hasText: '运行中策略' })).toBeVisible();
  await page.getByRole('button', { name: '筛选处理中', exact: true }).click();
  await page.getByRole('button', { name: '筛选有失败、跳过或待确认', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: '失败对象策略' })).toBeVisible();
  await page.getByRole('button', { name: '重置筛选', exact: true }).click();
  await page.getByLabel('策略名称或修订版本').fill('7');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: '热数据迁移' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '冷数据归档' })).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('策略名称或修订版本')).toHaveValue('7');
  await expect(page.getByRole('row').filter({ hasText: '热数据迁移' })).toBeVisible();
  expect(reads.every(cursor => cursor === 'first')).toBe(true);
});


test('policy run search keeps its scope until the removable policy tag is cleared', async ({ page }) => {
  const sendPolicyEvent = await controlPolicyEvents(page);
  let currentName = '当前策略';
  let policyUnavailable = false;
  await page.route('**/api/policies/42', route => policyUnavailable
    ? route.fulfill({ status: 503, json: { error: '读取策略失败' } })
    : route.fulfill({ json: { definition: { metadata: { name: currentName } } } }));
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 0 } }));
  const queries: URLSearchParams[] = [];
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    queries.push(params);
    return route.fulfill({ json: { items: params.get('policyName') === 'v7' ? [{ ...run, idExact: '7', revisionExact: '7' }] : [], nextCursor: null } });
  });
  await page.goto('/console/#/runs?policyId=0042');
  const scopeTag = (name: string) => page.getByRole('button', { name: `清除${name}筛选`, exact: true });
  const historicalRow = page.getByRole('row').filter({ has: page.getByRole('cell', { name: '7', exact: true }) });
  const refreshRuns = page.getByRole('button', { name: '刷新', exact: true });
  await expect(page.getByText('没有符合筛选条件的运行', { exact: true })).toBeVisible();
  await expect(scopeTag(currentName)).toBeVisible();
  await page.getByLabel('策略名称或修订版本').fill('v7');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByRole('cell', { name: '7', exact: true })).toBeVisible();
  expect(queries.at(-1)?.get('policyId')).toBe('0042');
  expect(queries.at(-1)?.get('policyName')).toBe('v7');
  await expect(page).toHaveURL(/policyId=0042.*policyName=v7/);
  currentName = '手动刷新后的策略';
  const beforeRefresh = queries.length;
  await refreshRuns.click();
  await expect(scopeTag(currentName)).toBeVisible();
  await expect.poll(() => queries.length).toBeGreaterThan(beforeRefresh);
  await expect(historicalRow).toContainText(run.policyName);
  expect(queries.at(-1)?.get('policyId')).toBe('0042');
  expect(queries.at(-1)?.get('policyName')).toBe('v7');
  await expect(page).toHaveURL(/policyId=0042.*policyName=v7/);
  currentName = '事件更新后的策略';
  await sendPolicyEvent('policy', '42');
  await expect(scopeTag(currentName)).toBeVisible();
  await expect(historicalRow).toContainText(run.policyName);
  policyUnavailable = true;
  await refreshRuns.click();
  await expect(scopeTag(run.policyName)).toBeVisible();
  await expect(historicalRow).toContainText(run.policyName);
  const before = queries.length;
  await page.getByLabel('策略名称或修订版本').fill('missing');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByText('没有符合筛选条件的运行', { exact: true })).toBeVisible();
  expect(queries.length - before).toBe(1);
  expect(queries.at(-1)?.get('policyId')).toBe('0042');
  await expect(scopeTag('策略 #42')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  policyUnavailable = false;
  currentName = `${'policy-'.repeat(36)}x`;
  await sendPolicyEvent('policy', '42');
  const clearLongScope = scopeTag(currentName);
  await expect(clearLongScope).toBeInViewport({ ratio: 1 });
  const scopeName = page.locator('.rbh-statistic-filter-label');
  await expect.poll(() => scopeName.evaluate(element => element.scrollWidth > element.clientWidth)).toBe(true);
  await scopeName.focus();
  await expect(page.getByRole('tooltip')).toHaveText(currentName);
  await clearLongScope.press('Enter');
  await expect(page).not.toHaveURL(/policyId=/);
  await expect(page).toHaveURL(/policyName=missing/);
  await expect.poll(() => queries.at(-1)?.has('policyId')).toBe(false);
  await page.getByRole('button', { name: '重置筛选', exact: true }).click();
  await expect(page).toHaveURL(/#\/runs$/);
});

for (const scenario of [
  { group: 'running', state: 'paused', stateLabel: '已暂停', groupLabel: '处理中', row: '1', groupRow: '2' },
  { group: 'ended', state: 'running', stateLabel: '处理中', groupLabel: '已结束', row: '2', groupRow: '3' },
]) {
  test(`run group ${scenario.group} and state ${scenario.state} remain compatible in both selection orders`, async ({ page }) => {
    await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 3, running: 1, queued: 0, paused: 1, ended: 1, exceptionRuns: 0 } }));
    await page.route(/\/api\/runs(?:\?|$)/, route => {
      const params = new URL(route.request().url()).searchParams;
      const group = params.get('group');
      const rows = [{ ...run, idExact: '3', state: 'finished' }, { ...run, idExact: '2', state: 'running' }, { ...run, idExact: '1', state: 'paused' }]
        .filter(row => (!params.get('state') || row.state === params.get('state'))
          && (!group || (group === 'ended' ? !['queued', 'running', 'paused'].includes(row.state) : row.state === group)));
      return route.fulfill({ json: { items: rows, nextCursor: null } });
    });
    await page.goto(`/console/#/runs?runGroup=${scenario.group}`);
    await expect(page.getByRole('cell', { name: scenario.groupRow, exact: true })).toBeVisible();
    await page.getByRole('columnheader', { name: '运行状态' }).locator('.ant-table-filter-trigger').click();
    const dropdown = page.locator('.ant-table-filter-dropdown:visible');
    await dropdown.getByText(scenario.stateLabel, { exact: true }).click();
    await dropdown.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`runState=${scenario.state}`));
    await expect(page).not.toHaveURL(/runGroup=/);
    await expect(page.getByRole('cell', { name: scenario.row, exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: scenario.groupRow, exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: new RegExp(`^筛选${scenario.groupLabel}(?:的运行)?$`) }).click();
    await expect(page).toHaveURL(new RegExp(`runGroup=${scenario.group}`));
    await expect(page).not.toHaveURL(/runState=/);
    await expect(page.getByRole('cell', { name: scenario.groupRow, exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: scenario.row, exact: true })).toHaveCount(0);
  });
}

test('run group and state column filters clear incompatible conditions in both orders', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 2, running: 1, queued: 0, paused: 1, ended: 0, exceptionRuns: 0 } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const rows = [{ ...run, idExact: '2', state: 'running' }, { ...run, idExact: '1', state: 'paused' }]
      .filter(row => (!params.get('state') || row.state === params.get('state'))
        && (!params.get('group') || row.state === params.get('group')));
    return route.fulfill({ json: { items: rows, nextCursor: null } });
  });
  await page.goto('/console/#/runs?runGroup=paused');
  await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await page.getByRole('columnheader', { name: '运行状态' }).locator('.ant-table-filter-trigger').click();
  const dropdown = page.locator('.ant-table-filter-dropdown:visible');
  await dropdown.getByText('处理中', { exact: true }).click();
  await dropdown.getByRole('button', { name: '确定', exact: true }).click();
  await expect(page).toHaveURL(/runState=running/);
  await expect(page).not.toHaveURL(/runGroup=/);
  await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '筛选已暂停', exact: true }).click();
  await expect(page).toHaveURL(/runGroup=paused/);
  await expect(page).not.toHaveURL(/runState=/);
  await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '2', exact: true })).toHaveCount(0);
});


test('numbered run pagination shows exact totals, jumps pages, and resets filtered pages', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 21, running: 0, paused: 0, ended: 21, exceptionRuns: 0 } }));
  const reads: number[] = [];
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    const current = Number(params.get('page') ?? 1);
    reads.push(current);
    const total = params.get('policyName') ? 7 : 21;
    return route.fulfill({ json: { total: String(total), nextCursor: null,
      items: Array.from({ length: Math.max(0, Math.min(10, total - (current - 1) * 10)) }, (_, i) => ({ ...run, idExact: String(total - (current - 1) * 10 - i) })),
    } });
  });
  await page.goto('/console/#/runs');
  await expect(page.getByText('第 1-10 条/总共 21 条', { exact: true })).toBeVisible();
  await page.locator('.ant-pagination-item-3').click();
  await expect(page.getByText('第 21-21 条/总共 21 条', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
  await page.getByLabel('策略名称或修订版本').fill('sample');
  await page.getByRole('button', { name: '查询', exact: true }).click();
  await expect(page.getByText('第 1-7 条/总共 7 条', { exact: true })).toBeVisible();
  await expect(page.locator('.ant-pagination-item-active')).toHaveText('1');
  expect(reads).toEqual([1, 3, 1]);
});

for (const numbered of [true]) {
  test(`execution modes use exclusive radio selection, reload, and reset (${numbered ? 'numbered' : 'legacy'} API)`, async ({ page }) => {
    const records = [{ ...run, idExact: '2', activationMode: 'preview' }, { ...run, idExact: '1', activationMode: 'enforced' }];
    const reads: URLSearchParams[] = [];
    await page.route('**/api/runs/summary', route => route.fulfill({ json: {
      total: 2, running: 0, paused: 0, ended: 2, exceptionRuns: 0,
    } }));
    await page.route(/\/api\/runs(?:\?|$)/, route => {
      const params = new URL(route.request().url()).searchParams;
      reads.push(params);
      expect(params.get('state')).toBe('finished');
      const mode = params.get('activationMode');
      expect([null, 'preview', 'enforced']).toContain(mode);
      const items = records.filter(row => !mode || row.activationMode === mode);
      return route.fulfill({ json: { items, nextCursor: null, ...(numbered ? { total: String(items.length) } : {}) } });
    });
    await page.goto('/console/#/runs?runState=finished');
    const open = async () => {
      await page.getByRole('columnheader', { name: '执行模式' }).locator('.ant-table-filter-trigger').click();
      return page.locator('.ant-table-filter-dropdown:visible');
    };
    let dropdown = await open();
    await dropdown.getByText('实际执行（含迁移）', { exact: true }).click();
    await dropdown.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '2', exact: true })).toHaveCount(0);
    await expect(page.getByText('第 1-1 条/总共 1 条', { exact: true })).toBeVisible();
    dropdown = await open();
    await dropdown.getByText('只评估', { exact: true }).click();
    await dropdown.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page).toHaveURL(/activationMode=preview/);
    await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '1', exact: true })).toHaveCount(0);
    expect(reads.at(-1)?.get('activationMode')).toBe('preview');
    await page.reload();
    await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
    dropdown = await open();
    await expect(dropdown.getByRole('checkbox')).toHaveCount(0);
    await expect(dropdown.getByRole('radio')).toHaveCount(2);
    await expect(dropdown.getByRole('radio').nth(0)).toBeChecked();
    await expect(dropdown.getByRole('radio').nth(1)).not.toBeChecked();
    await dropdown.getByRole('button', { name: '重置', exact: true }).click();
    await dropdown.getByRole('button', { name: '确定', exact: true }).click();
    await expect(page).not.toHaveURL(/activationMode=/);
    await expect(page).toHaveURL(/runState=finished/);
    await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
    await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible();
  });
}

test('trigger source is display only and legacy links still filter by state and execution mode', async ({ page }) => {
  const records = [
    { ...run, idExact: '11', activationMode: 'enforced', triggerSource: 'manual' },
    { ...run, idExact: '12', activationMode: 'enforced', triggerSource: 'scheduled' },
    { ...run, idExact: '13', activationMode: 'preview', triggerSource: 'scheduled' },
    { ...run, idExact: '14', activationMode: 'preview', triggerSource: 'manual' },
  ];
  const reads: URLSearchParams[] = [];
  await page.route('**/api/runs/summary', route => route.fulfill({ json: {
    total: 4, running: 0, paused: 0, ended: 4, exceptionRuns: 0,
  } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    reads.push(params);
    expect(params.get('state')).toBe('finished');
    expect(params.get('policyName')).toBe('执行时');
    const rows = records.filter(row => !params.has('activationMode') || row.activationMode === params.get('activationMode'));
    return route.fulfill({ json: { items: rows, total: String(rows.length), nextCursor: null } });
  });
  await page.goto('/console/#/runs?runState=finished&policyName=执行时&triggerSource=scheduled');
  const rows = page.locator('.rbh-runs-table tbody tr[data-row-key]');
  await expect(rows).toHaveCount(4);
  const source = page.getByRole('columnheader', { name: '触发方式' }).first();
  await expect(source).toBeVisible();
  await expect(source.locator('.ant-table-filter-trigger')).toHaveCount(0);
  await expect(rows.first()).toContainText('手动触发');
  await expect(rows.nth(1)).toContainText('自动触发');
  const mode = page.getByRole('columnheader', { name: '执行模式' }).first().locator('.ant-table-filter-trigger');
  const popup = page.locator('.ant-table-filter-dropdown:visible');
  await mode.click();
  await expect(popup.getByRole('radio')).toHaveCount(2);
  await popup.getByText('实际执行（含迁移）', { exact: true }).click();
  await popup.getByRole('button', { name: '确定', exact: true }).click();
  await expect(rows).toHaveCount(2);
  await expect(page).not.toHaveURL(/triggerSource=/);
  await expect(page).toHaveURL(/activationMode=enforced/);
  expect(reads.at(-1)?.get('activationMode')).toBe('enforced');
  await page.reload();
  await expect(rows).toHaveCount(2);
  await mode.click();
  await popup.getByRole('button', { name: '重置', exact: true }).click();
  await popup.getByRole('button', { name: '确定', exact: true }).click();
  await expect(page).not.toHaveURL(/activationMode=/);
  await expect(rows).toHaveCount(4);
  expect(reads.every(params => !params.has('triggerSource'))).toBe(true);
});

test('numbered history rejects unknown multi-page totals without scanning history', async ({ page }) => {
  let reads = 0;
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 1 } }));
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    reads++;
    return route.fulfill({ json: { items: [run], nextCursor: run.idExact } });
  });
  await page.goto('/console/#/runs');
  await expect(page.getByRole('alert')).toContainText('执行记录接口未返回准确总数，请更新后端后重试');
  await settle();
  expect(reads).toBe(1);
});

test('failed numbered page navigation does not claim an accurate range or total', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 21 } }));
  let fail = true;
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const current = Number(new URL(route.request().url()).searchParams.get('page'));
    if (current === 3 && fail) return route.fulfill({ status: 503, json: { error: 'page unavailable' } });
    return route.fulfill({ json: { total: '21', nextCursor: null,
      items: [{ ...run, idExact: current === 3 ? '1' : '21' }] } });
  });
  await page.goto('/console/#/runs');
  await expect(page.getByText('第 1-10 条/总共 21 条', { exact: true })).toBeVisible();
  await page.locator('.ant-pagination-item-3').click();
  const alert = page.getByRole('alert').filter({ hasText: '读取失败' });
  await expect(alert).toContainText('page unavailable');
  await expect(page.getByText('当前页未读取成功，总数待确认', { exact: true })).toBeVisible();
  await expect(page.getByText('第 21-21 条/总共 21 条', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('cell', { name: '21', exact: true })).toHaveCount(0);
  fail = false;
  await alert.getByRole('button', { name: /^重\s*试$/ }).click();
  await expect(page.getByText('第 21-21 条/总共 21 条', { exact: true })).toBeVisible();
  await expect(page.getByRole('cell', { name: '1', exact: true })).toBeVisible();
});

test('changed pagination membership resets navigation instead of showing shifted rows', async ({ page }) => {
  await page.route('**/api/runs/summary', route => route.fulfill({ json: { total: 21 } }));
  const tokens: (string | null)[] = [];
  let changed = false;
  await page.route(/\/api\/runs(?:\?|$)/, route => {
    const params = new URL(route.request().url()).searchParams;
    tokens.push(params.get('paginationToken'));
    if (tokens.length > 2) return route.fulfill({ status: 503, json: { error: 'redundant reset request' } });
    const requested = Number(params.get('page'));
    const reset = changed && params.get('paginationToken') === 'before';
    const current = reset ? 1 : requested;
    return route.fulfill({ json: { total: changed ? '22' : '21', nextCursor: null,
      paginationToken: changed ? 'after' : 'before', page: current,
      items: [{ ...run, idExact: changed ? '22' : '21' }] } });
  });
  await page.goto('/console/#/runs');
  await expect(page.getByRole('cell', { name: '21', exact: true })).toBeVisible();
  changed = true;
  await page.locator('.ant-pagination-item-2').click();
  await expect(page.getByRole('alert')).toContainText('执行记录已变化，已返回第一页');
  await expect(page.locator('.ant-pagination-item-active')).toHaveText('1');
  await expect(page.getByRole('cell', { name: '22', exact: true })).toBeVisible();
  await expect(page.getByText('第 1-10 条/总共 22 条', { exact: true })).toBeVisible();
  await settle();
  expect(tokens).toEqual([null, 'before']);
  await expect(page.getByRole('cell', { name: '22', exact: true })).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: '读取失败' })).toHaveCount(0);
});
