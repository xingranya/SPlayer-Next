import { app, session, webContents, type ProxyConfig, type Session } from "electron";
import crypto from "node:crypto";
import tls from "node:tls";
import type { Dispatcher } from "undici";
import { store } from "@main/store";
import { systemLog } from "@main/utils/logger";

const PROXY_TEST_URL = "https://www.baidu.com";

/** 全仓已知的独立 Electron 会话分区 */
const KNOWN_PARTITIONS: ReadonlyArray<{
  partition: string;
  options?: Electron.FromPartitionOptions;
}> = [
  { partition: "persist:main" },
  { partition: "netease-web-api", options: { cache: false } },
  { partition: "persist:netease-login" },
];

type ProxyMode = "off" | "system" | "manual";

let proxyAgent: Dispatcher | null = null;
let proxyAgentKey = "";
let defaultDispatcher: Dispatcher | null = null;
let defaultDispatcherKey = "";
let globalDirectAgent: Dispatcher | null = null;
let globalDispatcherKey: string | null = null;

/** 首次启用系统 CA 前采集默认根证书基线，保证关闭时能完整还原且不重复叠加 */
let baselineDefaultCAs: string[] | null = null;
let cachedMergedCAs: string[] | null = null;
let appliedUseSystemCA: boolean | null = null;
let globalApplyGeneration = 0;

/** 已创建的 Chromium 会话弱引用集合 */
const trackedSessions = new Set<WeakRef<Session>>();
let sessionListenerRegistered = false;

const isManualProxyProtocol = (value: string): value is "http" | "https" | "socks5" =>
  value === "http" || value === "https" || value === "socks5";

const getEnvProxyValues = (): Array<string | undefined> => [
  process.env.http_proxy,
  process.env.HTTP_PROXY,
  process.env.https_proxy,
  process.env.HTTPS_PROXY,
];

const hasHttpsEnvProxy = (): boolean =>
  getEnvProxyValues().some(
    (value) => typeof value === "string" && value.trim().toLowerCase().startsWith("https://"),
  );

const hasSocksEnvProxy = (): boolean =>
  getEnvProxyValues().some(
    (value) => typeof value === "string" && value.trim().toLowerCase().startsWith("socks"),
  );

const shouldPassEnvProxyTls = (ca: string[] | undefined): boolean =>
  Boolean(ca && hasHttpsEnvProxy() && !hasSocksEnvProxy());

const buildDispatcherKey = (
  mode: ProxyMode,
  url: string | null,
  ca: string[] | undefined,
): string => {
  const envTls = mode === "system" && shouldPassEnvProxyTls(ca) ? 1 : 0;
  return `${mode}:${url ?? ""}:ca=${ca ? 1 : 0}:envTls=${envTls}`;
};

/**
 * 记录已创建的会话弱引用并清理已回收引用
 * @param ses - 目标 Electron 会话
 */
const trackSession = (ses: Session | null | undefined): void => {
  if (!ses) return;
  for (const ref of trackedSessions) {
    const existing = ref.deref();
    if (!existing) {
      trackedSessions.delete(ref);
      continue;
    }
    if (existing === ses) return;
  }
  trackedSessions.add(new WeakRef(ses));
};

/**
 * 收集默认会话、已知分区会话与现存窗口会话
 * @returns 去重后的会话实例列表
 */
const collectAllSessions = (): Session[] => {
  const sessions = new Set<Session>();
  const add = (ses: Session | null | undefined): void => {
    if (!ses) return;
    sessions.add(ses);
    trackSession(ses);
  };

  add(session.defaultSession);
  for (const ref of trackedSessions) {
    const ses = ref.deref();
    if (!ses) {
      trackedSessions.delete(ref);
      continue;
    }
    sessions.add(ses);
  }
  if (typeof webContents?.getAllWebContents === "function") {
    for (const contents of webContents.getAllWebContents()) {
      add(contents.session);
    }
  }
  if (typeof session.fromPartition === "function") {
    for (const { partition, options } of KNOWN_PARTITIONS) {
      add(session.fromPartition(partition, options));
    }
  }
  return [...sessions];
};

/**
 * 当前手动代理地址；关闭、跟随系统或配置无效时返回 null
 * @returns 手动代理 URL 或 null
 */
export const getNetworkProxyUrl = (): string | null => {
  const config = store.get("system.networkProxy");
  if (!isManualProxyProtocol(config.protocol)) return null;
  const host = config.host.trim();
  const port = Number(config.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
  const candidate = `${config.protocol}://${host}:${port}`;
  try {
    const parsed = new URL(candidate);
    const portValid =
      parsed.port === String(port) ||
      (parsed.port === "" &&
        ((config.protocol === "http" && port === 80) ||
          (config.protocol === "https" && port === 443)));
    const pathValid = parsed.pathname === "" || parsed.pathname === "/";
    if (
      parsed.protocol !== `${config.protocol}:` ||
      !parsed.hostname ||
      !portValid ||
      !pathValid ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      systemLog.warn(`[proxy] invalid manual proxy config: ${candidate}`);
      return null;
    }
    return candidate;
  } catch {
    systemLog.warn(`[proxy] invalid manual proxy config: ${candidate}`);
    return null;
  }
};

/**
 * 解析当前生效的代理模式、地址与系统 CA 开关
 * @returns 代理目标描述
 */
const resolveProxyTarget = (): {
  mode: ProxyMode;
  url: string | null;
  useSystemCA: boolean;
} => {
  const config = store.get("system.networkProxy");
  const useSystemCA = Boolean(config.useSystemCA);
  if (config.protocol === "system") {
    return { mode: "system", url: null, useSystemCA };
  }
  const url = getNetworkProxyUrl();
  if (url) {
    return { mode: "manual", url, useSystemCA };
  }
  return { mode: "off", url: null, useSystemCA };
};

/**
 * 生成供 Electron 会话使用的代理配置对象
 * @returns Chromium 代理配置
 */
export const getElectronProxyConfig = (): ProxyConfig => {
  const { mode, url } = resolveProxyTarget();
  if (mode === "system") return { mode: "system" };
  if (mode === "manual" && url) return { mode: "fixed_servers", proxyRules: url };
  return { mode: "direct" };
};

/**
 * 同步 Node 24 默认根证书列表并返回缓存后的合并证书
 * @param useSystemCA - 是否启用系统根证书
 * @returns 启用时返回去重后的合并 PEM 证书列表，关闭时返回 undefined
 */
const syncSystemCACertificates = (useSystemCA: boolean): string[] | undefined => {
  if (
    typeof tls.getCACertificates !== "function" ||
    typeof tls.setDefaultCACertificates !== "function"
  ) {
    return undefined;
  }
  baselineDefaultCAs ??= tls.getCACertificates("default");
  if (!useSystemCA) {
    if (appliedUseSystemCA === true) {
      tls.setDefaultCACertificates(baselineDefaultCAs);
      systemLog.info("[proxy] restored default CA certificates");
    }
    cachedMergedCAs = null;
    appliedUseSystemCA = false;
    return undefined;
  }
  if (appliedUseSystemCA === true && cachedMergedCAs) {
    return cachedMergedCAs;
  }
  const systemCAs = tls.getCACertificates("system");
  cachedMergedCAs = Array.from(new Set([...baselineDefaultCAs, ...systemCAs]));
  tls.setDefaultCACertificates(cachedMergedCAs);
  appliedUseSystemCA = true;
  systemLog.info(`[proxy] enabled system CA certificates (${cachedMergedCAs.length})`);
  return cachedMergedCAs;
};

/**
 * 在切换代理模式或系统 CA 状态时关闭不再匹配的旧直连池
 * @param mode - 当前代理模式
 * @param ca - 当前系统合并根证书
 */
const closeStaleDefaultDispatcher = (mode: ProxyMode, ca: string[] | undefined): void => {
  if (!defaultDispatcher) return;
  const offKey = `off:ca=${ca ? 1 : 0}`;
  if (mode !== "off" || defaultDispatcherKey !== offKey) {
    defaultDispatcher.close().catch(() => {});
    defaultDispatcher = null;
    defaultDispatcherKey = "";
  }
};

/**
 * 构造直连 Agent；off 模式下绝不读取环境代理变量
 * @param AgentClass - undici Agent 构造器
 * @param ca - 可选系统合并根证书
 * @param legacyServerConnect - 是否启用旧服务端 TLS 重协商兼容选项
 * @returns 直连调度器实例
 */
const buildDirectAgent = (
  AgentClass: typeof import("undici").Agent,
  ca: string[] | undefined,
  legacyServerConnect: boolean,
): Dispatcher => {
  const connectOptions: Record<string, unknown> = {};
  if (legacyServerConnect) {
    connectOptions.secureOptions = crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT;
  }
  if (ca) {
    connectOptions.ca = ca;
  }
  return Object.keys(connectOptions).length > 0
    ? new AgentClass({ connect: connectOptions })
    : new AgentClass();
};

/**
 * 获取或重建系统/手动代理连接池，参数或 CA 状态变化时关闭旧连接池
 * @param undici - 已加载的 undici 模块
 * @param mode - 代理模式（system 或 manual）
 * @param url - 手动代理 URL
 * @param ca - 可选系统合并根证书
 * @returns 与全局 fetch 共用的代理调度器
 */
const getOrCreateProxyAgent = (
  undici: typeof import("undici"),
  mode: "system" | "manual",
  url: string | null,
  ca: string[] | undefined,
): Dispatcher => {
  const nextKey = buildDispatcherKey(mode, url, ca);
  const { EnvHttpProxyAgent, ProxyAgent, Socks5ProxyAgent } = undici;
  if (!proxyAgent || proxyAgentKey !== nextKey) {
    proxyAgent?.close().catch(() => {});
    if (mode === "system") {
      // EnvHttpProxyAgent 仅在代理环境变量实际为 https:// 时传 proxyTls，避免向明文 socks5:// 发起 TLS 握手
      proxyAgent = ca
        ? new EnvHttpProxyAgent({
            connect: { ca },
            requestTls: { ca },
            ...(shouldPassEnvProxyTls(ca) ? { proxyTls: { ca } } : {}),
          })
        : new EnvHttpProxyAgent();
      systemLog.info("[proxy] node fetch proxy=system");
    } else if (url?.startsWith("socks5://")) {
      // SOCKS5 代理自身走明文握手，仅对目标 HTTPS 隧道传入 requestTls，避免误用 proxyTls 发起 TLS 握手
      proxyAgent = ca
        ? new Socks5ProxyAgent(url, { requestTls: { ca } })
        : new Socks5ProxyAgent(url);
      systemLog.info(`[proxy] node fetch proxy=${url}`);
    } else if (url) {
      proxyAgent = ca
        ? new ProxyAgent({
            uri: url,
            requestTls: { ca },
            ...(url.startsWith("https://") ? { proxyTls: { ca } } : {}),
          })
        : new ProxyAgent(url);
      systemLog.info(`[proxy] node fetch proxy=${url}`);
    }
    proxyAgentKey = nextKey;
  }
  return proxyAgent!;
};

let undiciPromise: Promise<typeof import("undici")> | null = null;

/** 懒加载并复用同一份 undici 模块实例，避免并发动态导入重复触发 */
const loadUndici = (): Promise<typeof import("undici")> => (undiciPromise ??= import("undici"));

/**
 * Node fetch 包装：按当前代理与系统 CA 配置复用或重建连接池
 * @param input - 请求地址
 * @param init - 请求选项
 * @returns 响应对象
 */
export const fetchWithProxy = async (
  input: string | URL,
  init?: RequestInit,
): Promise<Response> => {
  const { mode, url, useSystemCA } = resolveProxyTarget();
  const ca = syncSystemCACertificates(useSystemCA);
  closeStaleDefaultDispatcher(mode, ca);
  const undici = await loadUndici();
  let dispatcher: Dispatcher;
  if (mode === "off") {
    const key = `off:ca=${ca ? 1 : 0}`;
    if (!defaultDispatcher || defaultDispatcherKey !== key) {
      defaultDispatcher?.close().catch(() => {});
      defaultDispatcher = buildDirectAgent(undici.Agent, ca, true);
      defaultDispatcherKey = key;
    }
    dispatcher = defaultDispatcher;
  } else {
    dispatcher = getOrCreateProxyAgent(undici, mode, url, ca);
  }
  return undici.fetch(input, { ...(init as RequestInit), dispatcher } as Parameters<
    typeof undici.fetch
  >[1]) as unknown as Promise<Response>;
};

/**
 * 同步全局 fetch 调度器与系统 CA 配置
 * 在 off 模式下也显式设置直连 Agent，避免 NODE_USE_ENV_PROXY 等环境变量生效；通过单调代次防止并发切换回流
 */
export const applyGlobalFetchProxy = async (): Promise<void> => {
  const generation = ++globalApplyGeneration;
  const { mode, url, useSystemCA } = resolveProxyTarget();
  const ca = syncSystemCACertificates(useSystemCA);
  closeStaleDefaultDispatcher(mode, ca);
  const nextKey = buildDispatcherKey(mode, url, ca);
  if (nextKey === globalDispatcherKey) return;

  const undici = await loadUndici();
  if (generation !== globalApplyGeneration) return;

  if (mode === "off") {
    const nextDirect = buildDirectAgent(undici.Agent, ca, false);
    undici.setGlobalDispatcher(nextDirect);
    globalDirectAgent?.close().catch(() => {});
    globalDirectAgent = nextDirect;
    proxyAgent?.close().catch(() => {});
    proxyAgent = null;
    proxyAgentKey = "";
  } else {
    const nextProxy = getOrCreateProxyAgent(undici, mode, url, ca);
    undici.setGlobalDispatcher(nextProxy);
    globalDirectAgent?.close().catch(() => {});
    globalDirectAgent = null;
  }
  globalDispatcherKey = nextKey;
};

/**
 * 为单个 Chromium 会话应用当前代理设置并纳入跟踪集合
 * @param ses - 目标 Electron 会话
 * @returns setProxy 完成 Promise
 */
export const applySessionProxy = (ses: Session): Promise<void> => {
  trackSession(ses);
  return ses.setProxy(getElectronProxyConfig());
};

/** 将代理设置同步到默认会话、已知分区与全部已创建的 Chromium 会话 */
export const applySessionsProxy = async (): Promise<void> => {
  const sessions = collectAllSessions();
  await Promise.all(sessions.map(applySessionProxy));
};

/**
 * 注册新建 Chromium 会话的代理监听，可在 app ready 之前调用
 */
export const initNetworkProxy = (): void => {
  if (sessionListenerRegistered) return;
  sessionListenerRegistered = true;
  app.on("session-created", (ses) => {
    trackSession(ses);
    applySessionProxy(ses).catch((err) =>
      systemLog.warn("[proxy] apply session proxy failed", err),
    );
  });
};

/**
 * 等待全局 fetch 与全部 Chromium 会话完成代理与系统 CA 初始化
 * 应在 app.whenReady() 后、创建主窗口及发起首批网络请求前 await 调用
 */
export const initReadyNetworkProxy = async (): Promise<void> => {
  initNetworkProxy();
  await Promise.all([
    applyGlobalFetchProxy().catch((err) => systemLog.warn("[proxy] apply fetch proxy failed", err)),
    applySessionsProxy().catch((err) => systemLog.warn("[proxy] apply sessions proxy failed", err)),
  ]);
};

/**
 * 测试当前手动代理配置是否可用
 * @returns 测试请求是否成功
 */
export const testNetworkProxy = async (): Promise<boolean> => {
  if (!getNetworkProxyUrl()) return false;
  try {
    const res = await fetchWithProxy(PROXY_TEST_URL, { signal: AbortSignal.timeout(8000) });
    return res.ok;
  } catch (err) {
    systemLog.warn("[proxy] test failed", err);
    return false;
  }
};
