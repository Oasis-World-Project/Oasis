// 从任务里删掉一条：任务卡和它交的成果，或分工单里没有自己那张卡的一项；聊天记录留着。
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { deleteTask } from '../../api/queries.ts';
import { useRoom } from '../room.ts';
import type { RoomTask } from './tasks.ts';

/** 返回删掉了没有（出错写在页面上） */
export function useRemoveTask() {
  const room = useRoom();
  const client = useQueryClient();
  return useCallback(
    (task: Pick<RoomTask, 'runId'>) =>
      room.act(async () => {
        await deleteTask(task.runId);
        await room.refresh();
        void client.invalidateQueries({ queryKey: ['tasks'] });
        void client.invalidateQueries({ queryKey: ['artifacts'] });
      }),
    [room, client],
  );
}
