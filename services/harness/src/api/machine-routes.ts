// 云端机器的接口：沙箱里（或用户电脑上）的 `oasis-tool cloud` 经 gateway 的 /api/run/v1/machine（沙箱入口代理
// 的 /run/v1/machine）连过来，凭这一轮的临时 Key。只给用户打开「云端派送」发的事做的那一轮用。
import {
  MachineCommandBody,
  MachinePath,
  MachineStartBody,
  MachineWaitQuery,
} from '@oasis/contracts/machine';
import { parseWith, type ServiceApp } from '@oasis/service-kit';
import type { Readable } from 'node:stream';
import { z } from 'zod';
import type { Machines } from '../service/machines.ts';

const BASE = '/run/v1/machine';
/** 传一个文件最多多大 */
const UPLOAD_MAX_BYTES = 4 * 1024 ** 3;
const PathQuery = z.object({ path: MachinePath });
const UploadQuery = PathQuery.extend({
  size: z.coerce.number().int().nonnegative().max(UPLOAD_MAX_BYTES),
});

export function registerMachineRoutes(app: ServiceApp, machines: Machines): void {
  const caller = (request: { headers: { authorization?: string | undefined } }) =>
    machines.caller(request.headers.authorization);

  app.post(BASE, async (request) => {
    const { size } = parseWith(MachineStartBody, request.body);
    return machines.start(await caller(request), size);
  });
  app.delete(BASE, async (request, reply) => {
    await machines.stop(await caller(request));
    return reply.code(204).send();
  });

  // 文件按原样的字节流传，不经 JSON
  app.register(async (files) => {
    files.addContentTypeParser('application/octet-stream', (_request, payload, done) =>
      done(null, payload),
    );
    files.put(`${BASE}/files`, { bodyLimit: UPLOAD_MAX_BYTES }, async (request, reply) => {
      const { path, size } = parseWith(UploadQuery, request.query);
      await machines.write(await caller(request), path, size, request.body as Readable);
      return reply.code(204).send();
    });
  });
  app.get(`${BASE}/files`, async (request, reply) => {
    const { path } = parseWith(PathQuery, request.query);
    const { size, content } = await machines.read(await caller(request), path);
    return reply.type('application/octet-stream').header('content-length', size).send(content);
  });
  app.get(`${BASE}/list`, async (request) => {
    const { path } = parseWith(PathQuery, request.query);
    return { files: await machines.list(await caller(request), path) };
  });

  app.post(`${BASE}/commands`, async (request) => {
    const { command, wait } = parseWith(MachineCommandBody, request.body);
    return machines.run(await caller(request), command, wait * 1000);
  });
  app.get(`${BASE}/commands/:id`, async (request) => {
    const { id } = parseWith(z.object({ id: z.uuid() }), request.params);
    const { from, wait } = parseWith(MachineWaitQuery, request.query);
    return machines.poll(await caller(request), id, from, wait * 1000);
  });
}
