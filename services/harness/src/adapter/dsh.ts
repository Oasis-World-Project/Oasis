// dsh 的适配层：全仓只有这里认识 DeepSeek Harness（AGENTS.md B.3）。
// 对外只暴露 Oasis 自己的概念：沙箱里的目录约定、环境变量、一次 agent 会话、翻译后的运行事件（events.ts）。
// dsh 升级（SDK 协议、事件格式变化）只改这个目录和 profile/ 下的组合。
import type { Readable, Writable } from 'node:stream';
import { DEVICE_ROOTS } from '@oasis/contracts/device';
import {
  asksBefore,
  type ExecutionEnvironment,
  type Permissions,
  type Workplace,
} from '@oasis/contracts/harness';
import type { ModelCapabilities } from '@oasis/contracts/model-gateway';
import { ApplicationSpec } from '@oasis/contracts/canvas';
import { BrowserTestPlan } from '@oasis/contracts/ui-test';
import { MODEL_PREVIEW_LIMITS, ModelPreviewSpec } from '@oasis/contracts/model-preview';
import { translateNotification, type AgentEvent } from './events.ts';
import { createJsonRpcClient } from './jsonrpc.ts';

/** 沙箱镜像里的目录约定（与 infra/images/harness-sandbox-base/Dockerfile 一致） */
export const SANDBOX_PATHS = {
  workdir: '/workspace',
  inputs: '/workspace/in',
  outputs: '/workspace/out',
  /** dsh 的用户目录：每轮开沙箱时放进平台说明（AGENTS.md）、技能（skills/）和 dsh 组合（profiles/oasis/） */
  dshHome: '/home/node/.dsh',
  /** dsh 的会话存储（含附件），和 /workspace 一起挂在这个会话的持久卷上：下一轮接着原会话 */
  sessions: '/home/node/.dsh/sessions',
  /** Oasis 自己的命令（oasis-tool、oasis-op）：每轮开沙箱时放进当前版本，改了不用重建镜像 */
  tools: '/opt/oasis',
  /** 这个人的缓存卷：下载下来的包、用时再装的工具链，换话题、换私聊都还在（镜像里把 bin 目录放进了 PATH） */
  cache: '/cache',
} as const;

/** 用户电脑上的项目文件夹本身（只读：一轮里改了的文件取去画布）；云端沙箱里没有 */
export const PROJECT_DIR = '/project';

/**
 * 在用户电脑上，沙箱里的这些目录对应哪里（{project}、{home} 由桌面版换成实际的）：平台放的文件在项目里的
 * .oasis/ 下；dsh 的家目录（说明、技能、组合、会话）和 Oasis 的命令在桌面版自己的数据目录里，按会话分开。
 */
export const DEVICE_PATHS: [sandbox: string, device: string][] = [
  [SANDBOX_PATHS.dshHome, DEVICE_ROOTS.home],
  [SANDBOX_PATHS.tools, `${DEVICE_ROOTS.home}/tools`],
  [SANDBOX_PATHS.workdir, `${DEVICE_ROOTS.project}/.oasis`],
  [PROJECT_DIR, DEVICE_ROOTS.project],
];

/** 给沙箱里 AI 的平台说明和技能（技能是各类活的经验，AI 需要时自己读） */
export interface AgentGuide {
  rules: string;
  /** 在用户电脑上干活时换掉说明里的「## 环境」一节 */
  device: string;
  /** 群里的一轮换掉说明的开头（第一个二级标题之前）：不是一对一聊天，是群里的一个 AI */
  group?: string;
  skills: { name: string; description: string; content: string }[];
}

/** 说明里和 section 同一标题的一节（到下一个二级标题为止）换成 section */
function replaceSection(rules: string, section: string): string {
  const heading = section.trim().split('\n')[0] ?? '';
  const start = rules.indexOf(`${heading}\n`);
  if (!heading.startsWith('## ') || start < 0) return `${rules.trim()}\n\n${section.trim()}\n`;
  const next = rules.indexOf('\n## ', start + heading.length);
  return `${rules.slice(0, start)}${section.trim()}\n${next < 0 ? '' : rules.slice(next)}`;
}

/** 用户关了这段对话的联网搜索时，说明最后加的一段（只写事实） */
const WEB_OFF =
  '\n\n## 联网搜索现在关着\n\n用户在输入框里关了这段对话的联网搜索：`oasis-tool` 的 `web.search` 和 `web.fetch` 现在用不了，`oasis-tool list` 里也没有。用户可以随时再打开，下一轮起生效。\n';

/** 说明的开头（第一个二级标题之前）换成 intro */
function replaceIntro(rules: string, intro: string): string {
  const next = rules.indexOf('\n## ');
  return `${intro.trim()}\n${next < 0 ? '' : rules.slice(next)}`;
}

/**
 * 放进 dsh 用户目录的文件（路径相对 {@link SANDBOX_PATHS.dshHome}）：dsh 把 AGENTS.md 当作用户的
 * 全局说明放进系统提示，把 skills/ 下的技能列给 AI（2026-11-14 用镜像里的 dsh 实测两处都会读）。
 * 这个 AI 的人设放在说明最前面；在用户电脑上干活时「环境」一节换成电脑上的；群里的一轮开头换成群里的；
 * 用户关了联网搜索时，说明最后加一段写明这件事。
 */
export function guideFiles(
  guide: AgentGuide,
  persona: string,
  workplace: Workplace = { kind: 'cloud' },
  scene: 'dm' | 'group' = 'dm',
  web = true,
) {
  const who = persona.trim() ? `# 你是谁\n\n${persona.trim()}\n\n` : '';
  const placed =
    workplace.kind === 'device' ? replaceSection(guide.rules, guide.device) : guide.rules;
  const rules = scene === 'group' && guide.group ? replaceIntro(placed, guide.group) : placed;
  return [
    { path: 'AGENTS.md', content: Buffer.from(who + rules + (web ? '' : WEB_OFF)) },
    ...guide.skills.map((skill) => ({
      path: `skills/${skill.name}/SKILL.md`,
      content: Buffer.from(
        `---\nname: ${skill.name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${skill.content.trim()}\n`,
      ),
    })),
  ];
}

/** dsh 里指向 model-gateway 的模型路由名（profile/cordis.patch.yml 里定义） */
const PROVIDER = 'openrouter';

/**
 * 原生持久文件只在适配层识别；缺失与损坏必须区分。dsh 按工作目录分开存：沙箱里是 --workspace--，
 * 用户电脑上是项目文件夹的路径（如 --D-proj--）。
 */
export const isSessionArchive = (path: string, sessionId?: string) => {
  const parts = path.split('/');
  return (
    /^--.+--$/.test(parts[0] ?? '') &&
    (sessionId === undefined || parts[1] === sessionId) &&
    /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/.test(parts[2] ?? '')
  );
};

/** 沙箱装软件包的通路：出口代理和仓库地址 */
export interface SandboxPackages {
  /** 出口代理；没有时沙箱完全不能出站 */
  egressProxy: string | undefined;
  npmRegistry: string;
  pipIndexUrl: string;
}

/**
 * 用户电脑上这一轮的权限 → dsh 的权限档（profile/cordis.patch.yml 里配的两个预设）和 approval.mjs 怎么答：
 * 手动是「可改项目文件夹」，要做出文件夹的事时问用户（点过「以后都允许」的由插件直接答允许）；
 * 自动是「完全访问」，不问。
 */
export function permissionEnv(
  workplace: Workplace,
  permissions: Permissions,
): Record<string, string> {
  return {
    DSH_PERMISSION_MODE: permissions.mode === 'auto' ? 'danger-full-access' : 'workspace-write',
    OASIS_APPROVAL: asksBefore('command', workplace, permissions) ? 'ask' : 'allow',
  };
}

/**
 * 沙箱的环境变量。runKey 是密钥，调用方不得记进日志。place：云端沙箱给入口代理地址和装软件包的通路；
 * 用户电脑上给这一轮的权限，地方相关的路径写成 {project}、{home}、{origin}，桌面版换成实际的
 * （平台放的文件在项目里的 .oasis/ 下，dsh 的家目录在桌面版自己的数据目录里，调模型和工具经网页地址上的 gateway）。
 */
export function sandboxEnv(input: {
  runKey: string;
  model: string;
  place:
    | { modelBaseUrl: string; packages: SandboxPackages }
    | { workplace: Workplace; permissions: Permissions };
}): Record<string, string> {
  const { place } = input;
  const modelBaseUrl =
    'permissions' in place ? `${DEVICE_ROOTS.origin}/api/run/v1` : place.modelBaseUrl;
  const base = {
    OASIS_MODEL_BASE_URL: modelBaseUrl,
    OASIS_RUN_KEY: input.runKey,
    // dsh 运行命令时会去掉名字像密钥的环境变量（含 KEY、TOKEN……），oasis-tool 拿不到 OASIS_RUN_KEY；
    // 这把临时 Key 本来就是给这次运行里的 AI 用工具的，所以用一个不会被去掉的名字再给一份
    OASIS_TOOL_AUTH: input.runKey,
    OASIS_MODEL: input.model,
    DSH_MAX_TOKENS_AS_SUCCESS: 'false',
  };
  if ('permissions' in place) {
    const oasis = `${DEVICE_ROOTS.project}/.oasis`;
    return {
      ...base,
      DSH_HOME: DEVICE_ROOTS.home,
      OASIS_IN: `${DEVICE_ROOTS.home}/in`,
      OASIS_OUT_DIR: `${oasis}/out`,
      OASIS_TOOL_STATE_DIR: `${oasis}/out/.oasis-tools`,
      ...permissionEnv(place.workplace, place.permissions),
    };
  }
  const { egressProxy, npmRegistry, pipIndexUrl } = place.packages;
  // 调模型、工具的入口代理不走出口代理
  const noProxy = [new URL(modelBaseUrl).hostname, 'localhost', '127.0.0.1'].join(',');
  return {
    ...base,
    // dsh 插件读的型号目录、授权在这份会话的家目录里（sessionFiles）；E2B 上共用的沙箱里换家目录时一起换
    OASIS_IN: `${SANDBOX_PATHS.dshHome}/in`,
    // 交付目录写成绝对路径：AI 在别的目录里跑 oasis-tool，生成的文件也只能存进 out/（做好一个就进画布）
    OASIS_OUT_DIR: SANDBOX_PATHS.outputs,
    OASIS_TOOL_STATE_DIR: `${SANDBOX_PATHS.outputs}/.oasis-tools`,
    // 各语言下载下来的包都放进这个人的缓存卷：同一个包只下一次
    npm_config_cache: `${SANDBOX_PATHS.cache}/npm`,
    PIP_CACHE_DIR: `${SANDBOX_PATHS.cache}/pip`,
    UV_CACHE_DIR: `${SANDBOX_PATHS.cache}/uv`,
    CARGO_HOME: `${SANDBOX_PATHS.cache}/cargo`,
    RUSTUP_HOME: `${SANDBOX_PATHS.cache}/rustup`,
    GOPATH: `${SANDBOX_PATHS.cache}/go`,
    GOCACHE: `${SANDBOX_PATHS.cache}/go-build`,
    GRADLE_USER_HOME: `${SANDBOX_PATHS.cache}/gradle`,
    MAVEN_OPTS: `-Dmaven.repo.local=${SANDBOX_PATHS.cache}/m2`,
    BUNDLE_PATH: `${SANDBOX_PATHS.cache}/bundle`,
    COMPOSER_HOME: `${SANDBOX_PATHS.cache}/composer`,
    ...(egressProxy
      ? {
          HTTP_PROXY: egressProxy,
          HTTPS_PROXY: egressProxy,
          http_proxy: egressProxy,
          https_proxy: egressProxy,
          NO_PROXY: noProxy,
          no_proxy: noProxy,
          npm_config_registry: npmRegistry,
          PIP_INDEX_URL: pipIndexUrl,
          UV_DEFAULT_INDEX: pipIndexUrl,
        }
      : {}),
  };
}

/**
 * 元数据用文件传入，避免 Linux 单个环境变量的长度边界。放在工作目录 in/ 下、AI 自己读的（文件格式、沙箱里
 * 装了什么）：同一个工作目录里的会话都一样
 */
export function workspaceFiles(input: { environment?: ExecutionEnvironment | undefined }) {
  return [
    {
      path: 'in/.oasis-formats.json',
      content: Buffer.from(
        JSON.stringify({
          application: {
            schema: ApplicationSpec.toJSONSchema(),
            example: ApplicationSpec.parse({
              version: 1,
              kind: 'static',
              root: 'site',
              entry: 'index.html',
            }),
            location: 'out/<root>/oasis-app.json',
            paths: 'root 相对 out/；entry 相对 root，清单必须位于该 root 目录内。',
          },
          browserTest: {
            schema: BrowserTestPlan.toJSONSchema(),
            location: '与 oasis-app.json 同目录的 oasis-test.json',
          },
          // 3D 预览的事实：用到再读
          model3d: {
            interactive:
              '画布直接交互预览自包含的 GLB：不引用外部文件、不用扩展，骨骼/形变/压缩暂不支持。',
            limits: MODEL_PREVIEW_LIMITS,
            otherFormats:
              'blend/obj/fbx/stl/usdz/ply/gltf 不能直接预览；要预览就在同目录放 oasis-model-preview.json，指向同时交付的 GLB、封面图或转台视频。',
            tools:
              '3D 沙箱里：oasis-3d snapshot <模型> --out <目录> 自动取景出视角图；oasis-3d check <模型> 查尺寸、拓扑和能否预览；Blender 脚本里 import oasis_blender（导出可预览 GLB、基础材质）。',
            sidecar: {
              schema: ModelPreviewSpec.toJSONSchema(),
              location: '与原件同目录的 oasis-model-preview.json；路径相对该文件，sha256 填实际值',
            },
          },
        }),
      ),
    },
    ...(input.environment
      ? [
          {
            path: 'in/.oasis-environment.json',
            content: Buffer.from(JSON.stringify(input.environment)),
          },
        ]
      : []),
  ];
}

/**
 * 给 dsh 插件的（型号目录、这一轮的会话和授权）：放在这份会话的 dsh 家目录 in/ 下（$OASIS_IN）。群里几份会话
 * 共用一个工作目录，这些各是各的，放在工作目录里会互相盖掉
 */
export function sessionFiles(input: {
  models: ModelCapabilities[];
  sessionId: string;
  recovering?: boolean;
}) {
  return [
    {
      path: 'in/.oasis-models.json',
      content: Buffer.from(
        JSON.stringify(
          input.models.map(({ reasoning, ...model }) => ({
            ...model,
            // 用户没定档位时 Oasis 插件取最后一档（最高到 high）；定了的在握手时带给 dsh
            reasoningEfforts: reasoning ? { low: 'low', medium: 'medium', high: 'high' } : false,
            compat: {
              thinkingFormat: 'openrouter',
              supportsReasoningEffort: reasoning,
              maxTokensField: 'max_tokens',
            },
          })),
        ),
      ),
    },
    {
      path: 'in/.oasis-execution.json',
      content: Buffer.from(
        JSON.stringify({ sessionId: input.sessionId, recovering: input.recovering ?? false }),
      ),
    },
  ];
}
/** 一个根会话及其原生托管代理树。子会话的终态不参与根会话完成判定。 */
export function connectAgent(io: {
  stdin: Writable;
  stdout: Readable;
  sessionId: string;
  onEvent: (event: AgentEvent) => void;
}) {
  let lastError: string | undefined = '运行未收到正常结束通知';
  /** 最近一次结束是单次回复超过上限被截断 */
  let cutOff = false;
  let pendingTurns = 0;
  /** 有用户消息进了会话、还没等到它所在那一轮的结束通知 */
  let awaitingEnd = false;
  const parents = new Map<string, string>();
  const belongs = (id: string): boolean =>
    id === io.sessionId || (parents.has(id) && belongs(parents.get(id)!));
  const rpc = createJsonRpcClient({
    input: io.stdout,
    output: io.stdin,
    onClose: (error) => {
      lastError = error.message;
    },
    onNotification: (method, params) => {
      const p = (params ?? {}) as {
        sessionId?: string;
        parentSessionId?: string;
        childSessionId?: string;
      };
      if (
        method === 'subagent.started' &&
        p.parentSessionId &&
        p.childSessionId &&
        belongs(p.parentSessionId)
      ) {
        parents.set(p.childSessionId, p.parentSessionId);
        io.onEvent({
          kind: 'status',
          data: {
            status: 'subagent_started',
            sessionId: p.childSessionId,
            parentSessionId: p.parentSessionId,
          },
        });
        return;
      }
      if ((method === 'session.event' || method === 'session.status') && !p.sessionId) {
        rpc.abort(new Error('会话通知缺少 sessionId，不能判断根会话是否完成'));
        return;
      }
      if (p.sessionId && !belongs(p.sessionId)) return;
      const root = !p.sessionId || p.sessionId === io.sessionId;
      const event = translateNotification(method, params);
      if (!event) return;
      if (root) {
        // 发出的每条消息进了会话历史就算处理了：一轮进行中的插话会被插进这一轮的下一步（Oasis 插件），
        // 不再单独开一轮，所以不能按轮次结束来数
        if (event.kind === 'user_message') {
          pendingTurns = Math.max(0, pendingTurns - 1);
          awaitingEnd = true;
        }
        if (event.kind === 'error' || event.kind === 'turn_end') {
          awaitingEnd = false;
          lastError = event.kind === 'error' ? String(event.data.message) : undefined;
          cutOff = event.kind === 'turn_end' && event.data.reason === 'max-tokens';
        }
      }
      io.onEvent({
        ...event,
        data: {
          ...event.data,
          ...(p.sessionId ? { sessionId: p.sessionId } : {}),
          ...(!root && p.sessionId ? { parentSessionId: parents.get(p.sessionId) } : {}),
        },
      });
    },
  });
  const session = { sessionId: io.sessionId };
  return {
    /**
     * effort：用户定的思考档位（这个型号会思考才给）；不给就由 Oasis 插件取最高一档。
     * maxTokens：单次回复的上限（思考加正文）
     */
    initialize: (model: string, cwd: string, effort?: string, maxTokens?: number) =>
      rpc.request(
        'initialize',
        {
          cwd,
          provider: PROVIDER,
          model,
          ...(effort ? { reasoningEffort: effort } : {}),
          ...(maxTokens ? { maxTokens } : {}),
        },
        60_000,
      ),
    /** 接着原会话：从持久卷里的会话记录恢复，修好中断的最后一轮，不发新消息 */
    resume: async () => {
      await rpc.request('session/resume', session, 60_000);
      lastError = undefined;
    },
    prompt: (text: string) => {
      pendingTurns++;
      lastError = '运行未收到正常结束通知';
      return rpc.request(
        'session/prompt',
        { ...session, contentBlocks: [{ type: 'text', text }] },
        30_000,
      );
    },
    /** 刚才那次结束是不是单次回复超过上限被截断（截断不算失败，waitIdle 照样返回 undefined） */
    cutOff: () => cutOff,
    /** 等这一轮做完；返回失败原因（正常结束为 undefined） */
    async waitIdle(): Promise<string | undefined> {
      try {
        await rpc.request('session/wait', session);
        if (lastError) return lastError;
        if (pendingTurns > 0 || awaitingEnd) return '运行未收到正常结束通知';
        return undefined;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    shutdown: () => rpc.request('shutdown', undefined, 10_000),
    /** 和 dsh 的连接还在（进程没退出、没被中止） */
    alive: () => rpc.alive(),
    abort: (error: Error) => {
      lastError = error.message;
      rpc.abort(error);
    },
  };
}
export type AgentConnection = ReturnType<typeof connectAgent>;
