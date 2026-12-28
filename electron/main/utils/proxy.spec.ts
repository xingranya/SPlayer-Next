import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

const mocks = vi.hoisted(() => {
  const sessionListeners: Array<(ses: unknown) => void> = [];
  const partitionSessions = new Map<string, { id: string; setProxy: ReturnType<typeof vi.fn> }>();
  const makeSession = (id: string) => ({
    id,
    setProxy: vi.fn(async () => {}),
  });

  return {
    config: { protocol: "off", host: "127.0.0.1", port: 7890, useSystemCA: false },
    load: vi.fn(),
    fetch: vi.fn(),
    direct: vi.fn(),
    http: vi.fn(),
    socks: vi.fn(),
    env: vi.fn(),
    close: vi.fn(),
    setGlobal: vi.fn(),
    warn: vi.fn(),
    getCACertificates: vi.fn((type?: string) => {
      if (type === "system") return ["system-ca-1", "default-ca-1"];
      return ["default-ca-1", "default-ca-2"];
    }),
    setDefaultCACertificates: vi.fn(),
    sessionListeners,
    defaultSession: makeSession("default"),
    partitionSessions,
    webContentsSessions: [] as Array<{ session: ReturnType<typeof makeSession> }>,
    makeSession,
    fromPartition: vi.fn((partition: string, _options?: unknown) => {
      let ses = partitionSessions.get(partition);
      if (!ses) {
        ses = makeSession(partition);
        partitionSessions.set(partition, ses);
      }
      return ses;
    }),
    appOn: vi.fn((event: string, listener: (ses: unknown) => void) => {
      if (event === "session-created") sessionListeners.push(listener);
    }),
  };
});

vi.mock("@main/store", () => ({ store: { get: () => mocks.config } }));
vi.mock("@main/utils/logger", () => ({ systemLog: { info: vi.fn(), warn: mocks.warn } }));
vi.mock("node:tls", () => ({
  default: {
    getCACertificates: mocks.getCACertificates,
    setDefaultCACertificates: mocks.setDefaultCACertificates,
  },
  getCACertificates: mocks.getCACertificates,
  setDefaultCACertificates: mocks.setDefaultCACertificates,
}));
vi.mock("electron", () => ({
  app: { on: mocks.appOn },
  session: {
    defaultSession: mocks.defaultSession,
    fromPartition: mocks.fromPartition,
  },
  webContents: {
    getAllWebContents: () => mocks.webContentsSessions,
  },
}));
vi.mock("undici", () => {
  mocks.load();
  return {
    fetch: mocks.fetch,
    setGlobalDispatcher: mocks.setGlobal,
    Agent: class {
      kind = "direct";
      close = mocks.close;
      constructor(options?: unknown) {
        mocks.direct(options);
      }
    },
    ProxyAgent: class {
      kind = "http";
      close = mocks.close;
      constructor(options: unknown) {
        mocks.http(options);
      }
    },
    Socks5ProxyAgent: class {
      kind = "socks5";
      close = mocks.close;
      constructor(url: string, options?: unknown) {
        mocks.socks(url, options);
      }
    },
    EnvHttpProxyAgent: class {
      kind = "system";
      close = mocks.close;
      constructor(options?: unknown) {
        mocks.env(options);
      }
    },
  };
});

const ENV_PROXY_KEYS = ["http_proxy", "HTTP_PROXY", "https_proxy", "HTTPS_PROXY"] as const;
const savedEnv: Record<string, string | undefined> = {};

describe("网络代理与系统 CA 管理", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    for (const key of ENV_PROXY_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    mocks.config = { protocol: "off", host: "127.0.0.1", port: 7890, useSystemCA: false };
    mocks.fetch.mockResolvedValue(new Response("ok"));
    mocks.close.mockResolvedValue(undefined);
    mocks.sessionListeners.length = 0;
    mocks.partitionSessions.clear();
    mocks.defaultSession.setProxy = vi.fn(async () => {});
    mocks.webContentsSessions = [];
  });

  afterEach(() => {
    for (const key of ENV_PROXY_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
  });

  it("读取代理配置不加载网络库，在途请求共用直连连接池", async () => {
    const proxy = await import("./proxy");
    expect(proxy.getNetworkProxyUrl()).toBeNull();
    expect(mocks.load).not.toHaveBeenCalled();

    let complete!: (response: Response) => void;
    mocks.fetch.mockReturnValueOnce(
      new Promise<Response>((resolve) => {
        complete = resolve;
      }),
    );
    const first = proxy.fetchWithProxy("https://example.test/a");
    await vi.dynamicImportSettled();
    await proxy.fetchWithProxy("https://example.test/b");
    complete(new Response("ok"));
    await first;

    expect(mocks.direct).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][1].dispatcher).toBe(mocks.fetch.mock.calls[1][1].dispatcher);
  });

  it("代理切换关闭旧连接池，HTTP 和 SOCKS 请求保留请求参数", async () => {
    const proxy = await import("./proxy");
    mocks.config.protocol = "http";
    const signal = new AbortController().signal;
    await proxy.fetchWithProxy("https://example.test", { method: "POST", signal });
    await proxy.fetchWithProxy("https://example.test");
    expect(mocks.http).toHaveBeenCalledOnce();

    mocks.config.protocol = "socks5";
    await proxy.fetchWithProxy("https://example.test");
    expect(mocks.socks).toHaveBeenCalledWith("socks5://127.0.0.1:7890", undefined);
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0][1]).toMatchObject({ method: "POST", signal });
  });

  it("off 模式显式设置直连 Agent，system 模式使用 EnvHttpProxyAgent", async () => {
    const proxy = await import("./proxy");

    // 初始为 off 也必须显式设置直连 Agent，屏蔽 NODE_USE_ENV_PROXY
    await proxy.applyGlobalFetchProxy();
    expect(mocks.direct).toHaveBeenCalledWith(undefined);
    expect(mocks.setGlobal).toHaveBeenCalledTimes(1);

    // 切换到 system，使用 EnvHttpProxyAgent 且关闭旧直连 Agent
    mocks.config.protocol = "system";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.env).toHaveBeenCalledWith(undefined);
    expect(mocks.setGlobal).toHaveBeenCalledTimes(2);
    expect(mocks.close).toHaveBeenCalledTimes(1);

    // fetchWithProxy 在 system 模式下复用 EnvHttpProxyAgent
    await proxy.fetchWithProxy("https://example.test");
    expect(mocks.fetch.mock.calls[0][1].dispatcher).toBe(mocks.setGlobal.mock.calls[1][0]);

    // 切换到手动 HTTP 代理
    mocks.config.protocol = "http";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.http).toHaveBeenCalledWith("http://127.0.0.1:7890");
    expect(mocks.setGlobal).toHaveBeenCalledTimes(3);
    expect(mocks.close).toHaveBeenCalledTimes(2);

    // 切回 off，恢复显式直连 Agent 并关闭旧 ProxyAgent
    mocks.config.protocol = "off";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setGlobal).toHaveBeenCalledTimes(4);
    expect(mocks.direct).toHaveBeenLastCalledWith(undefined);
    expect(mocks.close).toHaveBeenCalledTimes(3);
  });

  it("session 代理映射覆盖 off / system / 手动协议，并同步全部分区与 session-created", async () => {
    const proxy = await import("./proxy");
    const extraWebSession = mocks.makeSession("extra-web");
    mocks.webContentsSessions.push({ session: extraWebSession });

    proxy.initNetworkProxy();
    expect(mocks.appOn).toHaveBeenCalledWith("session-created", expect.any(Function));

    // 默认 off -> direct，同步到 defaultSession、已知 partition 与 webContents 会话
    await proxy.applySessionsProxy();
    expect(mocks.fromPartition).toHaveBeenCalledWith("persist:main", undefined);
    expect(mocks.fromPartition).toHaveBeenCalledWith("netease-web-api", { cache: false });
    expect(mocks.fromPartition).toHaveBeenCalledWith("persist:netease-login", undefined);
    for (const ses of [
      mocks.defaultSession,
      extraWebSession,
      mocks.partitionSessions.get("persist:main")!,
      mocks.partitionSessions.get("netease-web-api")!,
      mocks.partitionSessions.get("persist:netease-login")!,
    ]) {
      expect(ses.setProxy).toHaveBeenLastCalledWith({ mode: "direct" });
    }

    // 新建独立 session 触发 session-created 时立即应用并纳入后续全量同步
    mocks.config.protocol = "system";
    const dynamicSession = mocks.makeSession("dynamic-session");
    for (const listener of mocks.sessionListeners) {
      listener(dynamicSession);
    }
    await vi.waitFor(() => {
      expect(dynamicSession.setProxy).toHaveBeenCalledWith({ mode: "system" });
    });

    // 热切换到手动 socks5 代理后，全部已知分区与动态会话统一同步
    mocks.config.protocol = "socks5";
    await proxy.applySessionsProxy();
    const expectedSocks = { mode: "fixed_servers", proxyRules: "socks5://127.0.0.1:7890" };
    for (const ses of [
      mocks.defaultSession,
      extraWebSession,
      dynamicSession,
      mocks.partitionSessions.get("persist:main")!,
      mocks.partitionSessions.get("netease-web-api")!,
      mocks.partitionSessions.get("persist:netease-login")!,
    ]) {
      expect(ses.setProxy).toHaveBeenLastCalledWith(expectedSocks);
    }
  });

  it("initReadyNetworkProxy 等待全部 session 的 setProxy 完成后才 resolve", async () => {
    const proxy = await import("./proxy");
    const deferred = Promise.withResolvers<void>();
    mocks.defaultSession.setProxy = vi.fn(() => deferred.promise);

    let resolved = false;
    const readyPromise = proxy.initReadyNetworkProxy().then(() => {
      resolved = true;
    });

    await vi.waitFor(() => {
      expect(mocks.defaultSession.setProxy).toHaveBeenCalledWith({ mode: "direct" });
      expect(mocks.setGlobal).toHaveBeenCalledOnce();
    });
    expect(resolved).toBe(false);

    deferred.resolve();
    await readyPromise;
    expect(resolved).toBe(true);
  });

  it("useSystemCA 支持热切换开启与关闭并恢复默认根证书，不重复累加且仅在 https 环境代理时传 proxyTls", async () => {
    const proxy = await import("./proxy");
    const expectedMerged = ["default-ca-1", "default-ca-2", "system-ca-1"];
    const expectedBaseline = ["default-ca-1", "default-ca-2"];

    // 初始关闭时不改写默认 CA
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setDefaultCACertificates).not.toHaveBeenCalled();

    // 开启 useSystemCA：合并并去重默认与系统证书，同时重建带 ca 的 Agent
    mocks.config.useSystemCA = true;
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setDefaultCACertificates).toHaveBeenCalledTimes(1);
    expect(mocks.setDefaultCACertificates).toHaveBeenLastCalledWith(expectedMerged);
    expect(mocks.direct).toHaveBeenLastCalledWith({ connect: { ca: expectedMerged } });

    // system + useSystemCA 且环境变量为 socks5:// 时，不向 EnvHttpProxyAgent 错误注入 proxyTls
    process.env.HTTPS_PROXY = "socks5://127.0.0.1:7890";
    mocks.config.protocol = "system";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.env).toHaveBeenLastCalledWith({
      connect: { ca: expectedMerged },
      requestTls: { ca: expectedMerged },
    });

    // 仅当存在 https:// 代理环境变量且非 socks 时才传 proxyTls
    process.env.HTTPS_PROXY = "https://corp-proxy.internal:8443";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.env).toHaveBeenLastCalledWith({
      connect: { ca: expectedMerged },
      requestTls: { ca: expectedMerged },
      proxyTls: { ca: expectedMerged },
    });

    // SOCKS5 手动模式不传 proxyTls
    mocks.config.protocol = "socks5";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.socks).toHaveBeenLastCalledWith("socks5://127.0.0.1:7890", {
      requestTls: { ca: expectedMerged },
    });

    // 关闭 useSystemCA：还原默认证书基线并重建不带系统 CA 的连接池
    mocks.config.useSystemCA = false;
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setDefaultCACertificates).toHaveBeenCalledTimes(2);
    expect(mocks.setDefaultCACertificates).toHaveBeenLastCalledWith(expectedBaseline);
    expect(mocks.socks).toHaveBeenLastCalledWith("socks5://127.0.0.1:7890", undefined);

    // 再次开启不重复累加证书，且缓存系统 CA 避免重复读取
    mocks.config.useSystemCA = true;
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setDefaultCACertificates).toHaveBeenCalledTimes(3);
    expect(mocks.setDefaultCACertificates).toHaveBeenLastCalledWith(expectedMerged);
    await proxy.fetchWithProxy("https://example.test");
    await proxy.fetchWithProxy("https://example.test");
    expect(mocks.getCACertificates.mock.calls.filter(([type]) => type === "system")).toHaveLength(
      2,
    );
  });

  it("off 模式下切换 useSystemCA 会关闭并重建 defaultDispatcher", async () => {
    const proxy = await import("./proxy");
    const expectedMerged = ["default-ca-1", "default-ca-2", "system-ca-1"];

    await proxy.fetchWithProxy("https://example.test/1");
    expect(mocks.direct).toHaveBeenLastCalledWith({
      connect: { secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT },
    });

    // 开启 useSystemCA 后立即关闭旧直连池并重建带 ca 的连接池
    mocks.config.useSystemCA = true;
    await proxy.applyGlobalFetchProxy();
    expect(mocks.close).toHaveBeenCalledTimes(1);

    await proxy.fetchWithProxy("https://example.test/2");
    expect(mocks.direct).toHaveBeenLastCalledWith({
      connect: {
        secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT,
        ca: expectedMerged,
      },
    });

    // 关闭 useSystemCA 后再次关闭旧直连池并恢复无 ca 的连接池
    mocks.config.useSystemCA = false;
    await proxy.applyGlobalFetchProxy();
    expect(mocks.close).toHaveBeenCalledTimes(3);

    await proxy.fetchWithProxy("https://example.test/3");
    expect(mocks.direct).toHaveBeenLastCalledWith({
      connect: { secureOptions: crypto.constants.SSL_OP_LEGACY_SERVER_CONNECT },
    });
  });

  it("已初始化状态下快速连切 http -> off 时单调代次隔离，滞后请求不回流覆盖", async () => {
    const proxy = await import("./proxy");

    // 初始已处于 off 状态
    await proxy.applyGlobalFetchProxy();
    expect(mocks.setGlobal).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "direct" }));

    // 连切 http 后立即切回 off，前序滞后的 http 不得覆盖最终 direct 状态
    mocks.config.protocol = "http";
    const staleHttp = proxy.applyGlobalFetchProxy();
    mocks.config.protocol = "off";
    const latestOff = proxy.applyGlobalFetchProxy();
    await Promise.all([staleHttp, latestOff]);

    expect(mocks.http).not.toHaveBeenCalled();
    expect(mocks.direct).toHaveBeenCalledOnce();
    expect(mocks.setGlobal.mock.calls).toHaveLength(1);
    expect(mocks.setGlobal).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "direct" }));
  });

  it("未初始化状态下快速连切 http -> off 最终落到直连", async () => {
    const freshProxy = await import("./proxy");
    mocks.config.protocol = "http";
    const first = freshProxy.applyGlobalFetchProxy();
    mocks.config.protocol = "off";
    const second = freshProxy.applyGlobalFetchProxy();
    await Promise.all([first, second]);

    expect(mocks.http).not.toHaveBeenCalled();
    expect(mocks.direct).toHaveBeenCalledOnce();
    expect(mocks.setGlobal.mock.calls).toHaveLength(1);
    expect(mocks.setGlobal).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "direct" }));
  });

  it("非法 host 时记录告警并降级直连，不抛出 ERR_INVALID_URL", async () => {
    const proxy = await import("./proxy");
    mocks.config.protocol = "http";
    await proxy.applyGlobalFetchProxy();
    expect(mocks.http).toHaveBeenCalledOnce();

    // 非法 host（含额外端口/空格/路径）时安全降级到 direct 且清理旧代理连接池
    for (const badHost of ["127.0.0.1:8080", "bad host", "127.0.0.1/path"]) {
      mocks.config.host = badHost;
      expect(proxy.getNetworkProxyUrl()).toBeNull();
    }
    expect(mocks.warn).toHaveBeenCalledTimes(3);

    await expect(proxy.applyGlobalFetchProxy()).resolves.toBeUndefined();
    expect(mocks.setGlobal).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "direct" }));
    expect(mocks.close).toHaveBeenCalledOnce();

    await proxy.applySessionsProxy();
    expect(mocks.defaultSession.setProxy).toHaveBeenLastCalledWith({ mode: "direct" });
  });
});
