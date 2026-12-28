import { net, protocol, session } from "electron";
import { streamingLog } from "@main/utils/logger";
import { MAIN_PARTITION } from "@main/utils/protocol";
import { withStreamingAdapter } from "./connection";
import { StreamingRequestError } from "./errors";

const SCHEME = "streaming-cover";
const MAX_REDIRECTS = 3;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * 校验请求地址是否使用 HTTP(S) 协议
 * @param targetUrl - 目标请求地址
 * @returns 是否为 http 或 https 协议
 */
const isHttpUrl = (targetUrl: string): boolean => {
  try {
    const protocol = new URL(targetUrl).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
};

/**
 * 校验请求地址是否与配置的服务器同源，防止鉴权头泄露到第三方外链
 * @param targetUrl - 实际请求地址
 * @param serverUrl - 服务器配置根地址
 * @returns 是否同源
 */
const isSameOrigin = (targetUrl: string, serverUrl: string): boolean => {
  try {
    return new URL(targetUrl).origin === new URL(serverUrl).origin;
  } catch {
    return false;
  }
};

/**
 * 代理流媒体封面并在主进程附加鉴权
 * @param request - 封面协议请求
 * @returns 封面响应
 */
export const handleCover = async (request: Request): Promise<Response> => {
  try {
    const url = new URL(request.url);
    const serverId = url.searchParams.get("serverId");
    const coverId = url.searchParams.get("coverId");
    const size = Math.min(2000, Math.max(32, Number(url.searchParams.get("size")) || 300));
    if (!serverId || !coverId) return new Response(null, { status: 400 });
    const response = await withStreamingAdapter(serverId, async (config, adapter) => {
      const coverUrl = await adapter.getCoverUrl(
        config,
        coverId,
        size,
        url.searchParams.get("tag") ?? undefined,
        url.searchParams.get("imageType") ?? undefined,
      );
      if (!isHttpUrl(coverUrl)) {
        return new Response(null, { status: 502 });
      }
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(15_000)]);
      let currentUrl = coverUrl;
      for (let redirects = 0; ; redirects++) {
        const headers = isSameOrigin(currentUrl, config.url)
          ? adapter.getCoverHeaders?.(config, currentUrl)
          : undefined;
        const result = await net.fetch(currentUrl, {
          ...(headers ? { headers } : {}),
          redirect: "manual",
          signal,
        });
        if (result.status === 401 || result.status === 403) {
          await result.body?.cancel();
          throw new StreamingRequestError(`HTTP ${result.status}`, result.status);
        }
        if (!REDIRECT_STATUSES.has(result.status)) {
          return result;
        }
        const location = result.headers.get("location");
        await result.body?.cancel();
        if (!location || redirects >= MAX_REDIRECTS) {
          return new Response(null, { status: 502 });
        }
        let nextUrl: URL;
        try {
          nextUrl = new URL(location, currentUrl);
        } catch {
          return new Response(null, { status: 502 });
        }
        if (nextUrl.protocol !== "http:" && nextUrl.protocol !== "https:") {
          return new Response(null, { status: 502 });
        }
        currentUrl = nextUrl.href;
      }
    });
    if (response.status === 404) {
      return new Response(null, { status: 204 });
    }
    if (!response.ok) {
      streamingLog.warn(`流媒体封面请求失败: HTTP ${response.status}`);
      return new Response(null, { status: 502 });
    }
    return response;
  } catch (error) {
    streamingLog.warn("流媒体封面加载失败:", error);
    return new Response(null, { status: 502 });
  }
};

/** 注册流媒体封面协议 */
export const registerStreamingCoverProtocol = (): void => {
  protocol.handle(SCHEME, handleCover);
  session.fromPartition(MAIN_PARTITION).protocol.handle(SCHEME, handleCover);
};
