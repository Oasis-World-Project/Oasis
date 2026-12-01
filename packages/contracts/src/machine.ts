// 云端机器：用户打开「云端派送」发的那件事，做它的那一轮里 AI 用 `oasis-tool cloud` 租一台，把文件传上去、
// 在上面跑命令、把结果取回来（harness 的 /run/v1/machine，凭这一轮的临时 Key）。一段对话最多一台。
import { z } from 'zod';

/** 几档机器，AI 按这件事挑。E2B 上各是一个模板（大小在建模板时就定了） */
export const MACHINE_SIZES = {
  standard: { cores: 2, memoryMb: 4096, label: '标准（2 核 4 GB）' },
  medium: { cores: 4, memoryMb: 8192, label: '中（4 核 8 GB）' },
  large: { cores: 8, memoryMb: 8192, label: '大（8 核 8 GB）' },
} as const;

export const MachineSize = z.enum(['standard', 'medium', 'large']);
export type MachineSize = z.infer<typeof MachineSize>;

/** 租一台（这段对话已经有了就接着用；大小不一样要先退掉） */
export const MachineStartBody = z.object({ size: MachineSize });

export const MachineState = z.object({
  size: MachineSize,
  cores: z.number().int().positive(),
  memoryMb: z.number().int().positive(),
  /** 这次是新租的（上面没有之前的文件） */
  fresh: z.boolean(),
});
export type MachineState = z.infer<typeof MachineState>;

/** 机器上的一个路径：相对它的工作目录，不能跳出去 */
export const MachinePath = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (value) =>
      !value.startsWith('/') && !value.split(/[\\/]/).some((part) => part === '..' || part === ''),
    '路径要相对机器的工作目录，不能有 ..',
  );

export const MachineFiles = z.object({
  files: z.array(z.object({ path: z.string(), size: z.number().int().nonnegative() })),
});

export const MachineCommandBody = z.object({
  command: z.string().min(1).max(20_000),
  /** 最多等多少秒再回话（没跑完就给命令号，之后接着等） */
  wait: z.number().int().min(0).max(120).default(0),
});

export const MachineWaitQuery = z.object({
  /** 从输出的第几个字开始给（上次回话里的 next） */
  from: z.coerce.number().int().nonnegative().default(0),
  wait: z.coerce.number().int().min(0).max(120).default(0),
});

export const MachineCommand = z.object({
  id: z.string(),
  done: z.boolean(),
  /** 跑完了的退出码；被停下的是 null */
  exitCode: z.number().int().nullable(),
  /** 从 from 起的新输出（标准输出和错误输出按先后混在一起） */
  output: z.string(),
  /** 下次从这里接着要 */
  next: z.number().int().nonnegative(),
  /** 太早的输出已经丢了多少字（只留最近的一段） */
  dropped: z.number().int().nonnegative(),
});
export type MachineCommand = z.infer<typeof MachineCommand>;
