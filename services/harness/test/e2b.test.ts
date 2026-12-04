// 真的在 E2B 上开一个沙箱，验证执行器：起 dsh 握手、放文件、列清单、取文件、歇下再叫醒、收掉后工作目录
// 还在、删会话；再租一台标准的云端机器：传文件、跑命令（输出边跑边给、停得下来）、取回、歇下再连上。
// 平时跳过；要跑：先 pnpm sandbox:e2b（和 --machines）建好模板，再带上 OASIS_E2B_TEST=1 和 E2B_API_KEY
// （模板名不是默认的就给 E2B_TEMPLATE、E2B_MACHINE_TEMPLATE_PREFIX）。模型地址指向沙箱里一个没人听的端口，
// 不花模型的钱；E2B 按开着的时长收，一次几分钱。
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { onlyFile, packFiles } from '@oasis/service-kit';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  connectAgent,
  guideFiles,
  SANDBOX_PATHS,
  sandboxEnv,
  sessionFiles,
  workspaceFiles,
} from '../src/adapter/dsh.ts';
import { createE2bExecutor } from '../src/executor/e2b.ts';
import { createE2bMachines } from '../src/executor/machine-e2b.ts';

describe.skipIf(!process.env.OASIS_E2B_TEST)('E2B 上的沙箱（真的开一个）', () => {
  it('起 dsh、文件进出、歇下叫醒、收掉后接着用、删会话', async () => {
    const executor = createE2bExecutor({
      apiKey: process.env.E2B_API_KEY!,
      template: process.env.E2B_TEMPLATE ?? 'oasis-harness-sandbox',
      timeoutMs: 300_000,
      allowOut: [],
      workdir: SANDBOX_PATHS.workdir,
      home: SANDBOX_PATHS.dshHome,
      logger: pino({ level: 'silent' }),
    });
    const session = randomUUID();
    const model = 'test/primary';
    const models = [
      {
        id: model,
        name: model,
        contextWindow: 1048576,
        maxTokens: 131072,
        input: ['text'] as 'text'[],
        reasoning: false,
      },
    ];
    const spec = (restore: boolean) => ({
      runId: randomUUID(),
      workspaceId: session,
      restore,
      env: sandboxEnv({
        runKey: 'oasis_run_test',
        model,
        place: {
          modelBaseUrl: 'http://127.0.0.1:9/v1',
          packages: {
            egressProxy: undefined,
            npmRegistry: 'https://registry.npmjs.org/',
            pipIndexUrl: 'https://pypi.org/simple',
          },
        },
      }),
      files: [] as { dir: string; tar: Buffer }[],
    });
    const fresh = spec(false);
    fresh.files = [
      {
        dir: SANDBOX_PATHS.workdir,
        tar: await packFiles([
          ...workspaceFiles({}),
          { path: 'out/成果.md', content: Buffer.from('# 成果') },
        ]),
      },
      {
        dir: SANDBOX_PATHS.dshHome,
        tar: await packFiles([
          ...guideFiles({ rules: '# 测试\n', device: '', skills: [] }, ''),
          ...sessionFiles({ models, sessionId: session }),
        ]),
      },
    ];
    try {
      expect(await executor.workspaceExists(session)).toBe(false);
      const sandbox = await executor.start(fresh);
      let stderr = '';
      sandbox.stderr.on('data', (text: Buffer) => (stderr += String(text)));
      const agent = connectAgent({
        stdin: sandbox.stdin,
        stdout: sandbox.stdout,
        sessionId: session,
        onEvent: () => undefined,
      });
      await agent.initialize(model, SANDBOX_PATHS.workdir).catch((err: unknown) => {
        throw new Error(`dsh 握手失败：${String(err)}；stderr：${stderr.slice(-800)}`);
      });

      // 放文件、跑命令、列清单、取文件
      await sandbox.put(
        SANDBOX_PATHS.workdir,
        await packFiles([{ path: 'materials/照片.txt', content: Buffer.from('photo') }]),
      );
      expect(await sandbox.run!(['sh', '-c', 'cat materials/照片.txt; id -un; exit 3'])).toBe(
        'photonode\n',
      );
      await expect(sandbox.exec(['false'])).rejects.toThrow(/退出码 1/);
      const listed = await executor.listWorkspace!(session, SANDBOX_PATHS.outputs);
      expect(listed.map((f) => [f.path, f.size])).toContainEqual(['成果.md', 8]);
      const read = await executor.readWorkspace(session, `${SANDBOX_PATHS.outputs}/成果.md`);
      const file = await onlyFile(read!, 1024);
      expect(Buffer.concat(await file.content.toArray()).toString()).toBe('# 成果');
      expect(
        await executor.readWorkspace(session, `${SANDBOX_PATHS.outputs}/没有.md`),
      ).toBeUndefined();

      // 歇下再叫醒：还是那个 dsh，能接着收话（模型连不上，这一轮以出错结束）
      await sandbox.sleep!();
      await sandbox.wake!();
      expect(agent.alive()).toBe(true);
      await agent.prompt('在吗');
      expect(typeof (await agent.waitIdle())).toBe('string');

      // 收掉：dsh 结束，沙箱暂停，工作目录还在；下一轮在同一个沙箱里重起
      await sandbox.destroy();
      expect(agent.alive()).toBe(false);
      expect(await executor.workspaceExists(session)).toBe(true);
      const again = await executor.start(spec(true));
      expect(again.id).toBe(sandbox.id);
      expect(await again.run!(['cat', 'out/成果.md'])).toBe('# 成果');
      await again.destroy();
    } finally {
      await executor.purgeWorkspace(session);
    }
    expect(await executor.workspaceExists(session)).toBe(false);
  }, 600_000);

  it('群里两份会话共用一个沙箱：各起各的 dsh、看得到同一个工作目录、都空着才暂停、只删一份会话', async () => {
    const executor = createE2bExecutor({
      apiKey: process.env.E2B_API_KEY!,
      template: process.env.E2B_TEMPLATE ?? 'oasis-harness-sandbox',
      timeoutMs: 300_000,
      allowOut: [],
      workdir: SANDBOX_PATHS.workdir,
      home: SANDBOX_PATHS.dshHome,
      logger: pino({ level: 'silent' }),
    });
    const group = randomUUID();
    const [first, second] = [randomUUID(), randomUUID()];
    const model = 'test/primary';
    const models = [
      {
        id: model,
        name: model,
        contextWindow: 1048576,
        maxTokens: 131072,
        input: ['text'] as 'text'[],
        reasoning: false,
      },
    ];
    const env = sandboxEnv({
      runKey: 'oasis_run_test',
      model,
      place: {
        modelBaseUrl: 'http://127.0.0.1:9/v1',
        packages: {
          egressProxy: undefined,
          npmRegistry: 'https://registry.npmjs.org/',
          pipIndexUrl: 'https://pypi.org/simple',
        },
      },
    });
    const open = async (sessionId: string, persona: string) => {
      const sandbox = await executor.start({
        runId: randomUUID(),
        workspaceId: group,
        sessionId,
        env,
        files: [
          { dir: SANDBOX_PATHS.workdir, tar: await packFiles(workspaceFiles({})) },
          {
            dir: SANDBOX_PATHS.dshHome,
            tar: await packFiles([
              ...guideFiles({ rules: '# 测试\n', device: '', skills: [] }, persona),
              ...sessionFiles({ models, sessionId }),
            ]),
          },
        ],
      });
      let stderr = '';
      sandbox.stderr.on('data', (text: Buffer) => (stderr += String(text)));
      const agent = connectAgent({
        stdin: sandbox.stdin,
        stdout: sandbox.stdout,
        sessionId,
        onEvent: () => undefined,
      });
      await agent.initialize(model, SANDBOX_PATHS.workdir).catch((err: unknown) => {
        throw new Error(`dsh 握手失败：${String(err)}；stderr：${stderr.slice(-800)}`);
      });
      return { sandbox, agent };
    };
    try {
      const a = await open(first, '我是甲');
      const b = await open(second, '我是乙');
      // 同一个沙箱、同一个工作目录；各自的家目录、说明和插件文件
      expect(b.sandbox.id).toBe(a.sandbox.id);
      await a.sandbox.put(
        SANDBOX_PATHS.workdir,
        await packFiles([{ path: 'out/甲写的.md', content: Buffer.from('甲') }]),
      );
      expect(await b.sandbox.run!(['cat', 'out/甲写的.md'])).toBe('甲');
      expect(
        await a.sandbox.run!(['sh', '-c', 'echo "$DSH_HOME"; cat "$DSH_HOME/AGENTS.md" | head -1']),
      ).toContain('我是甲');
      expect(await b.sandbox.run!(['sh', '-c', 'cat "$OASIS_IN/.oasis-execution.json"'])).toContain(
        second,
      );
      // 一份空着、一份还在用：沙箱不暂停，在用的照样能跑命令
      await a.sandbox.sleep!();
      expect(await b.sandbox.run!(['echo', '还在'])).toBe('还在\n');
      // 都空着：整个沙箱暂停；叫醒一份，它的 dsh 接得上
      await b.sandbox.sleep!();
      await a.sandbox.wake!();
      expect(a.agent.alive()).toBe(true);
      await b.sandbox.wake!();
      expect(b.agent.alive()).toBe(true);
      // 收掉一份：另一份的 dsh 还在
      await a.sandbox.destroy();
      expect(a.agent.alive()).toBe(false);
      expect(b.agent.alive()).toBe(true);
      expect(await executor.workspaceExists(group, first)).toBe(true);
      // 删一份会话：只删它的家目录，工作目录和另一份都在
      await executor.purgeWorkspace(group, first);
      expect(await executor.workspaceExists(group, first)).toBe(false);
      expect(await executor.workspaceExists(group, second)).toBe(true);
      await b.sandbox.destroy();
      const listed = await executor.listWorkspace!(group, SANDBOX_PATHS.outputs, second);
      expect(listed.map((f) => f.path)).toContain('甲写的.md');
    } finally {
      await executor.purgeWorkspace(group);
    }
    expect(await executor.workspaceExists(group)).toBe(false);
  }, 600_000);
});

describe.skipIf(!process.env.OASIS_E2B_TEST)('E2B 上的云端机器（真的租一台）', () => {
  it('传文件、跑命令、停命令、取回、歇下再连上接着用', async () => {
    const prefix = process.env.E2B_MACHINE_TEMPLATE_PREFIX ?? 'oasis-machine';
    const machines = createE2bMachines({
      apiKey: process.env.E2B_API_KEY!,
      templates: {
        standard: `${prefix}-standard`,
        medium: `${prefix}-medium`,
        large: `${prefix}-large`,
      },
      timeoutMs: 300_000,
      allowOut: [],
    });
    const id = await machines.create('standard', randomUUID());
    try {
      const box = await machines.open(id);
      await box.write('材料/名单.txt', 9, Readable.from([Buffer.from('a\nb\nc\n')]));
      let output = '';
      const counted = await box.start(
        'wc -l < 材料/名单.txt > 人数.txt && nproc && id -un',
        (t) => {
          output += t;
        },
      );
      expect(await counted.done).toBe(0);
      expect(output).toBe('2\nnode\n');
      expect(await box.list('.')).toContainEqual({ path: '人数.txt', size: 2 });
      const read = await box.read('人数.txt');
      expect(Buffer.concat(await read!.content.toArray()).toString()).toBe('3\n');
      expect(await box.read('没有.txt')).toBeUndefined();
      // 停得下来：连同它起的子进程
      const slow = await box.start('sleep 300 & sleep 300', () => undefined);
      await slow.kill();
      expect(await slow.done).not.toBe(0);
      // 歇下再连上：文件还在
      await machines.pause(id);
      const again = await machines.open(id);
      const kept = await again.read('材料/名单.txt');
      expect(Buffer.concat(await kept!.content.toArray()).toString()).toBe('a\nb\nc\n');
    } finally {
      await machines.destroy(id);
    }
  }, 300_000);
});
