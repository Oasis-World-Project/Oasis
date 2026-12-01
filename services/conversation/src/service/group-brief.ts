// 群开一轮前带上的东西：人新传的群文件（group-files.ts），和群里各个 AI 是什么：平台资料里的厂商、型号、档位、
// 标的长处和实测（要不要把一部分活交给别的 AI，得知道对方是谁；只写资料里的事实，不替它判断）。
import { ModelRoute } from '@oasis/contracts/agent';
import { CHAT_AIS, TIER_NAMES } from '@oasis/contracts/lineup';
import type { Logger, ServiceClient } from '@oasis/service-kit';
import type { Conversation } from '../repo/conversation-repo.ts';
import type { GroupSeats } from '../repo/group-seats.ts';
import type { GroupFiles } from './group-files.ts';
import type { SeatBrief } from './group-hearing.ts';

/** 型号多久重新问一次 */
const CACHE_MS = 60_000;

/** 平台资料里的一个 AI 这一档：厂商和型号、档位、标的长处、量过的结果（「AI 们」里写的那句） */
export function profileOf(key: string, model: string): string {
  const ai = CHAT_AIS.find((item) => item.key === key);
  const option = ai?.options.find((item) => item.model === model);
  if (!ai) return model;
  return [
    `${ai.vendor} 的 ${option?.label ?? ai.name}（${model}${option ? `，${TIER_NAMES[option.tier]}档` : ''}）`,
    ai.tags.length ? `标的长处：${ai.tags.join('、')}` : '',
    option?.note ?? '',
  ]
    .filter(Boolean)
    .join('；');
}

export function createGroupBrief(deps: {
  files: Pick<GroupFiles, 'attach'>;
  seats: GroupSeats;
  agent: ServiceClient;
  logger: Logger;
}) {
  const models = new Map<string, { at: number; model: string }>();
  /** 群主给这个 AI 选的型号；问不到返回 undefined（这次不写它） */
  async function modelOf(ownerId: string, key: string): Promise<string | undefined> {
    const id = `${ownerId}:${key}`;
    const cached = models.get(id);
    if (cached && Date.now() - cached.at < CACHE_MS) return cached.model;
    try {
      const route = await deps.agent.json(
        'GET',
        `/internal/models/${encodeURIComponent(key)}/route?userId=${ownerId}`,
        { schema: ModelRoute },
      );
      models.set(id, { at: Date.now(), model: route.providerModel });
      return route.providerModel;
    } catch (err) {
      deps.logger.debug({ err, key }, '没问到这个 AI 的型号');
      return undefined;
    }
  }
  /** 人设后面接上群里各个 AI 的资料（提前备好干活的地方时也用这一份，两边要一字不差） */
  async function persona(group: Conversation, base: string): Promise<string> {
    const lines = await Promise.all(
      (await deps.seats.list(group.id)).map(async (ai) => {
        const model = await modelOf(group.ownerId, ai.model_key);
        return model ? `  - ${ai.title}：${profileOf(ai.model_key, model)}` : undefined;
      }),
    );
    const known = lines.filter((line) => line !== undefined);
    return known.length
      ? `${base}\n- 群里各 AI 背后的型号（平台资料；想多了解可以用 web.search 查）：\n${known.join('\n')}`
      : base;
  }
  return {
    persona,
    async attach(group: Conversation, brief: SeatBrief): Promise<SeatBrief> {
      const withFiles = await deps.files.attach(group, brief);
      return { ...withFiles, persona: await persona(group, withFiles.persona) };
    },
  };
}
