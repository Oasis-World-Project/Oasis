// 登录校验与防跨站：在转发之前，为每个 /api 请求确定「当前用户是谁」。
import { createHash } from 'node:crypto';
import { IntrospectResult, SESSION_COOKIE } from '@oasis/contracts/identity';
import { HttpError, readCookie, type ServiceApp, type ServiceClient } from '@oasis/service-kit';
import type { FastifyRequest } from 'fastify';

declare module 'fastify' {
  interface FastifyRequest {
    /** gateway 校验会话后得到的用户；未登录为 null */
    oasisUserId: string | null;
  }
}

/** 不需要登录就能调用的接口 */
const PUBLIC_ROUTES = new Set([
  'POST /api/identity/v1/auth/email-code',
  'POST /api/identity/v1/auth/verify',
  'POST /api/identity/v1/auth/logout',
]);
const LOGOUT_ROUTE = 'POST /api/identity/v1/auth/logout';
/** 用户电脑上的 dsh 调模型和工具：只认这一轮的临时 Key（model-gateway 校验），不看登录、不查来源 */
export const RUN_PREFIX = '/api/run/v1';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const CACHE_LIMIT = 10_000;

/** 一条还开着的推送连接：登录是不是还有效（不看缓存，每次都问 identity） */
export type StillSignedIn = (
  request: Pick<FastifyRequest, 'id' | 'oasisUserId' | 'headers'>,
) => Promise<boolean>;

export function registerAuth(
  app: ServiceApp,
  options: { identity: ServiceClient; allowedOrigins: Set<string>; cacheTtlMs: number },
): StillSignedIn {
  // 键是令牌的哈希，内存里不留明文令牌
  const cache = new Map<string, { userId: string; expiresAt: number }>();

  async function resolveUser(
    token: string,
    requestId: string,
    fresh = false,
  ): Promise<string | null> {
    const key = createHash('sha256').update(token).digest('hex');
    const hit = cache.get(key);
    if (!fresh && hit && hit.expiresAt > Date.now()) return hit.userId;
    try {
      const { userId } = await options.identity.json('POST', '/internal/sessions/introspect', {
        body: { token },
        requestId,
        schema: IntrospectResult,
      });
      if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
      cache.set(key, { userId, expiresAt: Date.now() + options.cacheTtlMs });
      return userId;
    } catch (err) {
      if (err instanceof HttpError && err.statusCode === 401) {
        cache.delete(key);
        return null;
      }
      throw err;
    }
  }

  app.decorateRequest('oasisUserId', null);

  app.addHook('onRequest', async (request) => {
    if (!request.url.startsWith('/api/') || request.url.startsWith(`${RUN_PREFIX}/`)) return;
    const route = `${request.method} ${request.url.split('?')[0]}`;

    // 改数据的请求和 WebSocket 升级都要查来源：别的网站也能让浏览器带着 Cookie 发起它们
    const upgrade = request.headers.upgrade?.toLowerCase() === 'websocket';
    if (!SAFE_METHODS.has(request.method) || upgrade) {
      const origin = request.headers.origin;
      if (!origin || !options.allowedOrigins.has(origin)) {
        throw new HttpError(403, 'forbidden_origin', '请求来源不被允许');
      }
    }

    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    request.oasisUserId = token ? await resolveUser(token, request.id) : null;
    if (route === LOGOUT_ROUTE && token)
      cache.delete(createHash('sha256').update(token).digest('hex'));
    if (!request.oasisUserId && !PUBLIC_ROUTES.has(route)) {
      throw new HttpError(401, 'unauthenticated', '请先登录');
    }
  });

  // identity 一时问不到不算退出：只有明确说这个会话无效了才断
  return async (request) => {
    const token = readCookie(request.headers.cookie, SESSION_COOKIE);
    if (!token) return false;
    try {
      return (await resolveUser(token, request.id, true)) === request.oasisUserId;
    } catch {
      return true;
    }
  };
}
