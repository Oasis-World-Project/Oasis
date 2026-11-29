// 打开和 AI 的私聊、打开群，就让 AI 把干活的地方（沙盒和里面的 agent）备好，不等第一句话。
// 备的时候、没备成都写在输入框上面；没备成不挡发话（发话时会自己再起一次）。
import { useQuery } from '@tanstack/react-query';
import { ApiError } from '../api/client.ts';
import { prepareWorkplace } from '../api/queries.ts';

export type WorkplaceState =
  { status: 'preparing' | 'ready' } | { status: 'failed'; reason: string };

/** room：和 AI 的私聊，或者群；人和人的私聊不给 */
export function useWorkplace(room: { kind: 'dm' | 'group'; id: string } | undefined): {
  state: WorkplaceState;
  retry: () => void;
} {
  const id = room?.id;
  const query = useQuery({
    queryKey: ['workplace', id],
    queryFn: () => prepareWorkplace(room!.kind, room!.id).then(() => true),
    enabled: Boolean(id),
    // 每次打开都问一遍（已经备好的马上就回）；没备成不自动重试，让用户看到原因自己点
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const retry = () => void query.refetch();
  if (!id || query.isSuccess) return { state: { status: 'ready' }, retry };
  if (query.isFetching || query.isPending) return { state: { status: 'preparing' }, retry };
  const error: unknown = query.error;
  // 我们这边明确说了原因的（电脑没连上、这个 AI 用不了）照着写；别的只说连不上
  const reason =
    error instanceof ApiError && error.status >= 400 && error.status < 500
      ? error.message
      : '沙盒服务暂时连不上';
  return { state: { status: 'failed', reason }, retry };
}
