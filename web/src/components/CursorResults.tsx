import { LeftOutlined, ReloadOutlined, RightOutlined } from '@ant-design/icons';
import { Alert, Button, Flex, Pagination, Spin } from 'antd';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { CursorPage } from '@/services/executions';
import { useInventory } from '@/services/useInventory';

export default function CursorResults<T>({
  load, total, refreshable = false, refreshKey, verifyBoundary, totalPending, children,
}: {
  load: (cursor: string | undefined, signal: AbortSignal) => Promise<CursorPage<T>>;
  total?: number;
  refreshable?: boolean;
  /** 当前页补偿刷新：每次变化都重读当前游标页，保留游标栈与页码。 */
  refreshKey?: number;
  /** 状态和原因可能变化，轮询时校验当前页的起始边界。 */
  verifyBoundary?: boolean;
  totalPending?: boolean;
  children: (rows: T[]) => ReactNode;
}) {
  // 只保存翻页边界，不缓存文件数据。首页无需游标，后续页使用服务端给出的精确 ID。
  const [pages, setPages] = useState<{ cursor?: string; offset: number; version?: number }[]>([{ offset: 0 }]);
  const [current, setCurrent] = useState(1);
  const { cursor, offset, version } = pages[current - 1];
  const read = useCallback(async (signal: AbortSignal) => ({
    cursor, page: await load(cursor, signal),
  }), [cursor, load]);
  const coalesced = refreshKey !== undefined;
  const { state, refresh, refreshing } = useInventory(read, read, {
    keepPrevious: coalesced,
    queueRefresh: coalesced,
    refreshKey: refreshKey ?? 0,
  });
  const pageMatched = state.status === 'ready' && state.data.cursor === cursor;
  const loading = state.status === 'loading' || (state.status === 'ready' && !pageMatched);
  const page = pageMatched ? state.data.page : undefined;
  const next = page?.nextCursor;
  const length = page?.items.length ?? 0;
  const end = offset + length;
  // 状态和原因可能变化。轮询后不能通过 afterId 验证前面所有页的匹配数，
  // 中间页只展示页码，末页可用总数核对边界。无须额外读取旧游标页。
  const staleOffset = verifyBoundary && current > 1 && version !== refreshKey;
  // useInventory 在 effect 中开始刷新，首帧的 refreshing 仍属于上一次请求。
  const [requestedVersion, setRequestedVersion] = useState(refreshKey);
  useEffect(() => setRequestedVersion(refreshKey), [refreshKey]);
  const waitingForPair = requestedVersion !== refreshKey || refreshing || totalPending || (pageMatched && Boolean(state.refreshError));
  const inconsistent = total != null && (next == null ? end !== total : end >= total);
  if (page && current > 1 && (!length || (!waitingForPair && staleOffset && inconsistent))) {
    setPages([{ offset: 0 }]);
    setCurrent(1);
  }
  // 接口只支持 afterId。可直达已取得游标的页，不为生成页码遍历全表。
  // 刷新后当前页的边界变动时，后续页的旧游标不再有效。
  const known = !page || (next != null && pages[current]?.cursor === next && pages[current].offset === end
    && (!verifyBoundary || pages[current].version === refreshKey));
  const reachable = known ? pages.length : current + (next != null ? 1 : 0);
  const count = total ?? (current === 1 && page && next == null ? length : undefined);
  function goToPage(target: number) {
    if (loading || target < 1 || target > reachable || target === current) return;
    if (!known) {
      const updated = pages.slice(0, current);
      // 后台刷新时仍可用已读游标翻页。旧游标的偏移量不能视为本轮已校验。
      const nextVersion = current === 1 && !waitingForPair ? refreshKey : version;
      if (next != null) updated.push({ cursor: next, offset: end, version: nextVersion });
      setPages(updated);
    }
    setCurrent(target);
  }

  return (
    <>
      {loading && <div className="console-loading" role="status"><Spin /> <span>正在读取</span></div>}
      {state.status === 'error' && <Alert type="error" showIcon message="读取失败" description={state.message}
        action={<Button onClick={refresh}>重试</Button>} />}
      {pageMatched && state.refreshError && <Alert type="warning" showIcon
        message="刷新文件记录失败" description={state.refreshError}
        action={<Button onClick={refresh} loading={refreshing}>重试</Button>} />}
      {pageMatched && children(state.data.page.items)}
      <Flex className="console-pagination" gap={8} align="center" wrap>
        {refreshable && (
            <Button type="text" icon={<ReloadOutlined aria-hidden />} loading={loading || refreshing}
              onClick={() => current === 1 ? refresh() : goToPage(1)}>
            刷新列表
          </Button>
        )}
        <Pagination current={current} pageSize={1} total={reachable} showSizeChanger={false} disabled={loading}
          showTotal={() => loading ? null : !page ? '当前页未读取成功，总数待确认'
            : waitingForPair || inconsistent ? `第 ${current} 页`
            : staleOffset && (next != null || count == null) ? `第 ${current} 页/总共 ${count ?? '–'} 条`
            : `第 ${length ? offset + 1 : 0}-${length ? end : 0} 条/总共 ${count ?? '–'} 条`}
          onChange={goToPage} itemRender={(_, type, element) => type === 'prev' || type === 'next'
            ? <span><button type="button" className="ant-pagination-item-link" aria-label={type === 'prev' ? '上一页' : '下一页'}
              disabled={loading || (type === 'prev' ? current <= 1 : current >= reachable)}>
              {type === 'prev' ? <LeftOutlined /> : <RightOutlined />}
            </button></span> : element} />
      </Flex>
    </>
  );
}
