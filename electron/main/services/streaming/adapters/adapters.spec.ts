// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StreamingRuntimeConfig } from "@shared/types/streaming";
import type { Track } from "@shared/types/player";
import type { StreamingAdapter } from "./types";

const mocks = vi.hoisted(() => ({
  netFetch: vi.fn(),
  connectionConfig: null as StreamingRuntimeConfig | null,
  connectionAdapter: null as StreamingAdapter | null,
  staged: new Map<string, unknown[]>(),
  notify: vi.fn(),
}));

vi.mock("electron", () => ({
  net: { fetch: mocks.netFetch },
  protocol: { handle: vi.fn() },
  session: { fromPartition: () => ({ protocol: { handle: vi.fn() } }) },
}));
vi.mock("@main/database", () => ({ isDbOpen: () => true }));
vi.mock("@main/utils/logger", () => ({
  streamingLog: { info: vi.fn(), warn: vi.fn() },
}));
vi.mock("@main/utils/broadcast", () => ({ sendToMain: mocks.notify }));
vi.mock("@main/utils/protocol", () => ({ MAIN_PARTITION: "persist:main" }));
vi.mock("../connection", () => ({
  withStreamingAdapter: async (
    _serverId: string,
    request: (config: StreamingRuntimeConfig, adapter: StreamingAdapter) => Promise<unknown>,
    signal?: AbortSignal,
  ) => request({ ...mocks.connectionConfig!, signal }, mocks.connectionAdapter!),
}));
vi.mock("../snapshot", () => ({
  resetStreamingStage: vi.fn(() => mocks.staged.clear()),
  clearStreamingStage: vi.fn(),
  publishStreamingStage: vi.fn(),
  stageStreamingPage: vi.fn((_serverId: string, kind: string, entries: unknown[]) => {
    const existing = mocks.staged.get(kind) ?? [];
    mocks.staged.set(kind, [...existing, ...entries]);
  }),
}));

import { subsonicAdapter } from "./subsonic";
import { jellyfinAdapter } from "./jellyfin";
import { handleCover } from "../coverProtocol";
import { cancelStreamingSync, queueStreamingSync } from "../sync";
import { StreamingRequestError } from "../errors";

const config: StreamingRuntimeConfig = {
  id: "server",
  name: "测试服务器",
  type: "jellyfin",
  url: "https://server/prefix",
  username: "user",
  password: "password",
  hasPassword: true,
  userId: "user-id",
  accessToken: "token",
};
const fetchMock = vi.fn();
beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  mocks.netFetch.mockReset();
  mocks.staged.clear();
  mocks.notify.mockClear();
  mocks.connectionConfig = config;
  mocks.connectionAdapter = jellyfinAdapter;
  cancelStreamingSync("server");
});

/**
 * 生成协议测试响应
 * @param body - JSON 响应内容
 * @returns HTTP 成功响应
 */
const response = (body: unknown): Response => new Response(JSON.stringify(body), { status: 200 });

describe("流媒体协议契约", () => {
  it.each(["jellyfin", "emby"] as const)(
    "%s 歌单按条目 ID 分页，保留重复歌曲和原顺序",
    async (type) => {
      fetchMock.mockImplementation(async (source: string) => {
        const url = new URL(source);
        const offset = Number(url.searchParams.get("StartIndex"));
        const items = [
          { Id: "song", PlaylistItemId: "first", Name: "同一首歌" },
          { Id: "song", PlaylistItemId: "second", Name: "同一首歌" },
          { Id: "other", PlaylistItemId: "third", Name: "另一首歌" },
        ];
        return response({ Items: items.slice(offset, offset + 1) });
      });
      const tracks = await jellyfinAdapter.getPlaylistSongs({ ...config, type }, "playlist");
      expect(tracks.map((track) => track.originalId)).toEqual(["song", "song", "other"]);
      expect(
        fetchMock.mock.calls.map(([url]) => new URL(url).searchParams.get("StartIndex")),
      ).toEqual(["0", "1", "2", "3"]);
    },
  );

  it("空媒体库的歌手错误 70 视为空列表，鉴权错误仍然失败", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": {
          status: "failed",
          error: { code: 70, message: "Library not found or empty" },
        },
      }),
    );
    expect(await subsonicAdapter.listArtists(config)).toEqual([]);
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": { status: "failed", error: { code: 40, message: "Wrong password" } },
      }),
    );
    await expect(subsonicAdapter.listArtists(config)).rejects.toMatchObject({ code: 40 });
  });
  it("下载使用原文件端点，不附带转码参数或播放会话", async () => {
    const subsonic = new URL(
      await subsonicAdapter.getDownloadUrl({ ...config, type: "navidrome" }, "song"),
    );
    expect(subsonic.pathname).toBe("/prefix/rest/download");
    expect(subsonic.searchParams.get("v")).toBe("1.13.0");
    expect(subsonic.searchParams.has("format")).toBe(false);
    expect(subsonic.searchParams.has("maxBitRate")).toBe(false);
    const jellyfin = new URL(await jellyfinAdapter.getDownloadUrl(config, "song/id"));
    const emby = new URL(
      await jellyfinAdapter.getDownloadUrl({ ...config, type: "emby" }, "song/id"),
    );
    expect(jellyfin.pathname).toBe("/prefix/Items/song%2Fid/Download");
    expect(jellyfin.searchParams.get("ApiKey")).toBe("token");
    expect(emby.searchParams.get("api_key")).toBe("token");
    expect(jellyfin.searchParams.has("PlaySessionId")).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("旧 Subsonic 目录遍历保留无专辑歌曲并去除重复目录", async () => {
    fetchMock.mockImplementation(async (source: string) => {
      const url = new URL(source);
      let body: object = {};
      if (url.pathname.endsWith("getMusicFolders"))
        body = { musicFolders: { musicFolder: [{ id: 1 }] } };
      if (url.pathname.endsWith("getIndexes"))
        body = {
          indexes: {
            index: [{ artist: [{ id: "dir" }] }],
            child: [
              { id: "root-song", title: "散曲" },
              { id: "dir", isDir: true },
            ],
          },
        };
      if (url.pathname.endsWith("getMusicDirectory"))
        body = {
          directory: {
            child: [
              { id: "dir", isDir: true },
              { id: "root-song", title: "散曲" },
              { id: "nested-song", title: "目录歌曲" },
            ],
          },
        };
      return response({ "subsonic-response": { status: "ok", ...body } });
    });
    const songs: Track[] = [];
    for await (const page of subsonicAdapter.scanSongs!({ ...config, type: "subsonic" }))
      songs.push(...page);
    expect(songs.map((song) => song.originalId)).toEqual(["root-song", "nested-song"]);
    expect(
      fetchMock.mock.calls.filter(([url]) => String(url).includes("getMusicDirectory")),
    ).toHaveLength(1);
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("search3"))).toBe(false);
  });

  it("Jellyfin 使用现代鉴权，Emby 保留其协议参数", async () => {
    const jelly = new URL(await jellyfinAdapter.getStreamUrl(config, "song", "play"));
    const emby = new URL(
      await jellyfinAdapter.getStreamUrl({ ...config, type: "emby" }, "song", "play"),
    );
    expect(jelly.searchParams.get("ApiKey")).toBe("token");
    expect(jelly.searchParams.has("api_key")).toBe(false);
    expect(emby.searchParams.get("api_key")).toBe("token");
    expect(emby.pathname).toBe("/prefix/Audio/song/stream");
    expect(jelly.searchParams.get("PlaySessionId")).toBe("play");
  });

  it("Jellyfin 映射收藏、专辑封面和空 ArtistItems 的文本歌手", async () => {
    fetchMock.mockResolvedValue(
      response({
        Items: [
          {
            Id: "song",
            Name: "歌曲",
            Artists: ["组合 A / B"],
            ArtistItems: [],
            AlbumId: "album",
            Album: "专辑",
            AlbumPrimaryImageTag: "tag",
            UserData: { IsFavorite: true },
          },
        ],
      }),
    );
    const [track] = await jellyfinAdapter.listSongs(config);
    expect(track.favorite).toBe(true);
    expect(track.artists).toEqual([{ name: "组合 A / B" }]);
    expect(track.cover).toContain("coverId=album");
    expect(track.cover).toContain("tag=tag");
    expect(track.album?.serverId).toBe("server");
    expect(String(fetchMock.mock.calls[0][0])).toContain("/Items?UserId=user-id");
  });

  it("收藏更新使用服务器返回的状态，不乐观假定成功", async () => {
    fetchMock.mockResolvedValue(response({ IsFavorite: false }));
    expect(await jellyfinAdapter.setFavorite(config, "song", true)).toBe(false);
    expect(fetchMock.mock.calls[0][0]).toContain("/UserFavoriteItems/song?");
    expect(fetchMock.mock.calls[0][1].method).toBe("POST");
  });

  it("Subsonic 保留非同步文本并应用结构化歌词偏移", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": {
          status: "ok",
          lyricsList: {
            structuredLyrics: [
              { synced: false, line: [{ value: "文本" }] },
              { synced: true, offset: 500, line: [{ start: 1000, value: "歌词" }] },
            ],
          },
        },
      }),
    );
    expect(await subsonicAdapter.getLyrics({ ...config, type: "navidrome" }, "song")).toBe(
      "[00:00.500]歌词",
    );
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": {
          status: "ok",
          lyricsList: { structuredLyrics: [{ synced: false, line: [{ value: "纯文本" }] }] },
        },
      }),
    );
    expect(await subsonicAdapter.getLyrics(config, "song")).toBe("纯文本");
  });

  it("歌词鉴权失败不能降级成无歌词", async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    await expect(jellyfinAdapter.getLyrics(config, "song")).rejects.toBeInstanceOf(
      StreamingRequestError,
    );
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": { status: "failed", error: { code: 40, message: "wrong password" } },
      }),
    );
    await expect(
      subsonicAdapter.getLyrics(config, "song", { title: "歌曲" }),
    ).rejects.toMatchObject({ code: 40 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("Emby 从字幕媒体流读取 LRC，时间单位转换为毫秒", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        Id: "song",
        MediaSources: [{ Id: "source" }],
        MediaStreams: [{ Type: "Subtitle", Codec: "lrc", Index: 2 }],
      }),
    );
    fetchMock.mockResolvedValueOnce(
      response({ TrackEvents: [{ StartPositionTicks: 12340000, Text: "歌词" }] }),
    );
    expect(await jellyfinAdapter.getLyrics({ ...config, type: "emby" }, "song")).toBe(
      "[00:01.234]歌词",
    );
    expect(fetchMock.mock.calls[1][0]).toContain("Items/song/source/Subtitles/2/Stream.js");
  });

  it("服务器播放上报使用对应媒体源和 ticks", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    await jellyfinAdapter.reportPlayback(config, {
      event: "progress",
      reason: "Pause",
      trackId: "song",
      sessionId: "play",
      mediaSourceId: "source",
      positionMs: 1234,
      paused: true,
      startedAt: 1,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({
      PositionTicks: 12340000,
      MediaSourceId: "source",
      PlaySessionId: "play",
      IsPaused: true,
      EventName: "Pause",
    });
  });

  it("Subsonic 正式打卡与正在播放使用不同 submission", async () => {
    fetchMock.mockImplementation(async () => response({ "subsonic-response": { status: "ok" } }));
    const report = {
      trackId: "song",
      sessionId: "play",
      positionMs: 10000,
      paused: false,
      startedAt: 123456,
    };
    await subsonicAdapter.reportPlayback(config, { ...report, event: "start" });
    await subsonicAdapter.reportPlayback(config, { ...report, event: "scrobble" });
    expect(new URL(fetchMock.mock.calls[0][0]).searchParams.get("submission")).toBe("false");
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("submission")).toBe("true");
    expect(new URL(fetchMock.mock.calls[1][0]).searchParams.get("time")).toBe("123456");
  });

  it("Navidrome 歌手头像按 coverArt 优先、过滤占位图后的外链 artistImageUrl 次之", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        "subsonic-response": {
          status: "ok",
          artists: {
            index: [
              {
                artist: [
                  {
                    id: "ar-1",
                    name: "自有封面歌手",
                    coverArt: "ar-1",
                    artistImageUrl: "https://cdn.example.com/artist-1.jpg",
                  },
                  {
                    id: "ar-2",
                    name: "有效外链歌手",
                    artistImageUrl: "https://cdn.example.com/artist-2.jpg",
                  },
                  {
                    id: "ar-3",
                    name: "Lastfm占位歌手",
                    artistImageUrl:
                      "https://lastfm.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png",
                  },
                  {
                    id: "ar-4",
                    name: "空哈希占位歌手",
                    artistImageUrl:
                      "https://navidrome.example.com/img/d41d8cd98f00b204e9800998ecf8427e.png",
                  },
                  {
                    id: "ar-5",
                    name: "内置占位歌手",
                    artistImageUrl: "https://navidrome.example.com/app/artist-placeholder.webp",
                  },
                  {
                    id: "ar-6",
                    name: "非法协议歌手",
                    artistImageUrl: "/app/artist-placeholder.webp",
                  },
                ],
              },
            ],
          },
        },
      }),
    );

    const artists = await subsonicAdapter.listArtists({ ...config, type: "navidrome" });
    expect(artists.map((artist) => artist.avatar)).toEqual([
      "streaming-cover://image?serverId=server&coverId=ar-1&size=300",
      "https://cdn.example.com/artist-2.jpg",
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(artists[1].avatar).not.toContain("subsonic-cover://");
  });

  it("Navidrome 同步后对无头像歌手本地零请求兜底首张含封面专辑", async () => {
    const navidromeConfig: StreamingRuntimeConfig = { ...config, type: "navidrome" };
    mocks.connectionConfig = navidromeConfig;
    mocks.connectionAdapter = subsonicAdapter;

    fetchMock.mockImplementation(async (source: string) => {
      const url = new URL(source);
      if (url.pathname.endsWith("/rest/ping")) {
        return response({ "subsonic-response": { status: "ok", openSubsonic: true } });
      }
      if (url.pathname.endsWith("/rest/search3")) {
        const offset = Number(url.searchParams.get("songOffset"));
        const songs =
          offset === 0
            ? [
                {
                  id: "tr-1",
                  title: "合辑歌曲",
                  album: "合辑",
                  albumId: "al-comp",
                  artists: [{ id: "ar-comp", name: "参与歌手" }],
                },
              ]
            : [];
        return response({ "subsonic-response": { status: "ok", searchResult3: { song: songs } } });
      }
      if (url.pathname.endsWith("/rest/getAlbumList2")) {
        const offset = Number(url.searchParams.get("offset"));
        const albums =
          offset === 0
            ? [
                { id: "al-empty", name: "无封面专辑", artist: "专辑歌手" },
                { id: "al-cover", name: "有封面专辑", artist: "专辑歌手", coverArt: "al-cover" },
                { id: "al-comp", name: "合辑", artist: "Various Artists", coverArt: "al-comp" },
              ]
            : [];
        return response({ "subsonic-response": { status: "ok", albumList2: { album: albums } } });
      }
      if (url.pathname.endsWith("/rest/getArtists")) {
        return response({
          "subsonic-response": {
            status: "ok",
            artists: {
              index: [
                {
                  artist: [
                    {
                      id: "ar-keep",
                      name: "保留外链歌手",
                      artistImageUrl: "https://cdn.example.com/keep.jpg",
                    },
                    {
                      id: "ar-album",
                      name: "专辑歌手",
                      artistImageUrl:
                        "https://lastfm.freetls.fastly.net/i/u/300x300/2a96cbd8b46e442fc41c2b86b821562f.png",
                    },
                    { id: "ar-comp", name: "参与歌手" },
                    { id: "ar-none", name: "纯空歌手" },
                  ],
                },
              ],
            },
          },
        });
      }
      if (url.pathname.endsWith("/rest/getPlaylists")) {
        return response({ "subsonic-response": { status: "ok", playlists: { playlist: [] } } });
      }
      throw new Error(`未预期的网络请求: ${url.pathname}`);
    });

    expect(queueStreamingSync(navidromeConfig, true)).toBe(true);
    await vi.waitFor(() =>
      expect(mocks.notify).toHaveBeenCalledWith("streaming:syncState", {
        serverId: "server",
        state: "completed",
      }),
    );

    const stagedArtists = mocks.staged.get("artists") as { id: string; avatar?: string }[];
    expect(stagedArtists).toEqual([
      expect.objectContaining({ id: "ar-keep", avatar: "https://cdn.example.com/keep.jpg" }),
      expect.objectContaining({
        id: "ar-album",
        avatar: "streaming-cover://image?serverId=server&coverId=al-cover&size=300",
      }),
      expect.objectContaining({
        id: "ar-comp",
        avatar: "streaming-cover://image?serverId=server&coverId=al-comp&size=300",
      }),
      expect.objectContaining({ id: "ar-none", avatar: undefined }),
    ]);

    const requestedPaths = fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);
    expect(requestedPaths.some((path) => path.includes("getArtistInfo"))).toBe(false);
    expect(requestedPaths.some((path) => path.endsWith("/rest/getArtist"))).toBe(false);
  });

  it("Emby/Jellyfin 歌曲、专辑与歌手按完整回退链解析封面并请求 ParentId 字段", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        Items: [
          {
            Id: "song-1",
            Name: "自有主图",
            ImageTags: { Primary: "tag-self" },
            PrimaryImageItemId: "item-primary",
            AlbumId: "alb-1",
            AlbumPrimaryImageTag: "tag-alb",
          },
          {
            Id: "song-2",
            Name: "继承主图条目",
            PrimaryImageItemId: "item-primary",
            AlbumId: "alb-2",
            AlbumPrimaryImageTag: "tag-alb2",
            ParentThumbItemId: "thumb-2",
          },
          {
            Id: "song-3",
            Name: "专辑主图回退",
            AlbumId: "alb-3",
            AlbumPrimaryImageTag: "tag-alb3",
            ParentThumbItemId: "thumb-3",
          },
          {
            Id: "song-4",
            Name: "父缩略图回退",
            ParentThumbItemId: "thumb-4",
            ParentThumbImageTag: "tag-thumb4",
            ParentId: "parent-4",
          },
          {
            Id: "song-5",
            Name: "父节点回退",
            ParentId: "parent-5",
          },
          {
            Id: "song-6",
            Name: "无封面",
          },
        ],
      }),
    );

    const embyConfig: StreamingRuntimeConfig = { ...config, type: "emby" };
    const songs = await jellyfinAdapter.listSongs(embyConfig);
    expect(songs.map((track) => track.cover)).toEqual([
      "streaming-cover://image?serverId=server&coverId=song-1&size=300&tag=tag-self",
      "streaming-cover://image?serverId=server&coverId=item-primary&size=300",
      "streaming-cover://image?serverId=server&coverId=alb-3&size=300&tag=tag-alb3",
      "streaming-cover://image?serverId=server&coverId=thumb-4&size=300&tag=tag-thumb4&imageType=Thumb",
      "streaming-cover://image?serverId=server&coverId=parent-5&size=300",
      undefined,
    ]);
    const listUrl = new URL(String(fetchMock.mock.calls[0][0]));
    expect(listUrl.searchParams.get("Fields")?.split(",")).toContain("ParentId");

    fetchMock.mockResolvedValueOnce(
      response({
        Items: [
          { Id: "alb-1", Name: "专辑一", PrimaryImageItemId: "alb-img-1" },
          { Id: "alb-2", Name: "无图专辑", ParentId: "library-root" },
        ],
      }),
    );
    const albums = await jellyfinAdapter.listAlbums(embyConfig);
    expect(albums.map((album) => album.cover)).toEqual([
      "streaming-cover://image?serverId=server&coverId=alb-img-1&size=300",
      undefined,
    ]);
    expect(new URL(String(fetchMock.mock.calls[1][0])).searchParams.get("Fields")).toContain(
      "ParentId",
    );

    fetchMock
      .mockResolvedValueOnce(
        response({
          Items: [
            { Id: "art-1", Name: "歌手一", ParentThumbItemId: "art-thumb-1" },
            { Id: "art-2", Name: "歌手二", BackdropImageTags: ["bd-tag"] },
            { Id: "art-3", Name: "无图歌手", ParentId: "library-root" },
          ],
        }),
      )
      .mockResolvedValueOnce(response({ Items: [] }));
    const artists = await jellyfinAdapter.listArtists(embyConfig);
    expect(artists.map((artist) => artist.avatar)).toEqual([
      "streaming-cover://image?serverId=server&coverId=art-thumb-1&size=300&imageType=Thumb",
      "streaming-cover://image?serverId=server&coverId=art-2&size=300&tag=bd-tag&imageType=Backdrop",
      undefined,
    ]);
    expect(new URL(String(fetchMock.mock.calls[2][0])).searchParams.get("Fields")).toContain(
      "ParentId",
    );
  });

  it("coverProtocol 为同源 Emby/Jellyfin 封面请求透传鉴权头且不泄露给第三方主机", async () => {
    mocks.connectionConfig = { ...config, type: "emby" };
    mocks.connectionAdapter = jellyfinAdapter;
    mocks.netFetch.mockResolvedValueOnce(new Response("img", { status: 200 }));

    const embyRes = await handleCover(
      new Request(
        "streaming-cover://image?serverId=server&coverId=item-1&size=300&imageType=Thumb",
      ),
    );
    expect(embyRes.status).toBe(200);
    const [fetchedUrl, fetchInit] = mocks.netFetch.mock.calls[0] as [string, RequestInit];
    expect(fetchedUrl).toContain("/prefix/Items/item-1/Images/Thumb");
    expect(fetchInit.headers).toMatchObject({
      "X-Emby-Token": "token",
      "X-Emby-Authorization": expect.stringContaining('Token="token"'),
    });

    mocks.connectionConfig = { ...config, type: "jellyfin" };
    mocks.netFetch.mockResolvedValueOnce(new Response("img", { status: 200 }));
    await handleCover(
      new Request("streaming-cover://image?serverId=server&coverId=item-2&size=300"),
    );
    const [, jellyInit] = mocks.netFetch.mock.calls[1] as [string, RequestInit];
    expect(jellyInit.headers).toMatchObject({
      Authorization: expect.stringContaining('Token="token"'),
      "X-Emby-Authorization": expect.stringContaining('Token="token"'),
      "X-Emby-Token": "token",
    });

    // 目标地址指向非服务器源站的第三方主机时，禁止附带任何鉴权头
    mocks.connectionConfig = { ...config, type: "emby" };
    mocks.connectionAdapter = {
      ...jellyfinAdapter,
      getCoverUrl: async () => "https://evil.example.com/cover.jpg",
    };
    mocks.netFetch.mockResolvedValueOnce(new Response("img", { status: 200 }));
    await handleCover(
      new Request("streaming-cover://image?serverId=server&coverId=item-3&size=300"),
    );
    const [thirdPartyUrl, thirdPartyInit] = mocks.netFetch.mock.calls[2] as [string, RequestInit];
    expect(thirdPartyUrl).toBe("https://evil.example.com/cover.jpg");
    expect(thirdPartyInit.headers).toBeUndefined();
  });

  it("coverProtocol 手动处理同源/跨源 302 重定向并拦截非 http(s) 协议跳转", async () => {
    mocks.connectionConfig = { ...config, type: "emby" };
    mocks.connectionAdapter = jellyfinAdapter;

    // 1. 同源 302 重定向：保留鉴权头并释放中间响应体
    const sameOriginCancel = vi.fn().mockResolvedValue(undefined);
    mocks.netFetch
      .mockResolvedValueOnce({
        status: 302,
        ok: false,
        headers: new Headers({ location: "/prefix/Items/item-1/Images/Primary?tag=next" }),
        body: { cancel: sameOriginCancel },
      } as unknown as Response)
      .mockResolvedValueOnce(new Response("img", { status: 200 }));

    const sameOriginRes = await handleCover(
      new Request("streaming-cover://image?serverId=server&coverId=item-1&size=300"),
    );
    expect(sameOriginRes.status).toBe(200);
    expect(sameOriginCancel).toHaveBeenCalledOnce();
    const [, firstInit] = mocks.netFetch.mock.calls[0] as [string, RequestInit];
    expect(firstInit.redirect).toBe("manual");
    const [redirectedSameUrl, redirectedSameInit] = mocks.netFetch.mock.calls[1] as [
      string,
      RequestInit,
    ];
    expect(redirectedSameUrl).toBe("https://server/prefix/Items/item-1/Images/Primary?tag=next");
    expect(redirectedSameInit.headers).toMatchObject({
      "X-Emby-Token": "token",
      "X-Emby-Authorization": expect.stringContaining('Token="token"'),
    });

    // 2. 跨源 302 重定向：剥离鉴权头并释放中间响应体
    const crossOriginCancel = vi.fn().mockResolvedValue(undefined);
    mocks.netFetch
      .mockResolvedValueOnce({
        status: 302,
        ok: false,
        headers: new Headers({ location: "https://cdn.third-party.example.com/cover.jpg" }),
        body: { cancel: crossOriginCancel },
      } as unknown as Response)
      .mockResolvedValueOnce(new Response("img", { status: 200 }));

    const crossOriginRes = await handleCover(
      new Request("streaming-cover://image?serverId=server&coverId=item-2&size=300"),
    );
    expect(crossOriginRes.status).toBe(200);
    expect(crossOriginCancel).toHaveBeenCalledOnce();
    const [redirectedCrossUrl, redirectedCrossInit] = mocks.netFetch.mock.calls[3] as [
      string,
      RequestInit,
    ];
    expect(redirectedCrossUrl).toBe("https://cdn.third-party.example.com/cover.jpg");
    expect(redirectedCrossInit.headers).toBeUndefined();

    // 3. 非 http(s) 协议跳转：直接阻断并返回 502
    const invalidSchemeCancel = vi.fn().mockResolvedValue(undefined);
    mocks.netFetch.mockResolvedValueOnce({
      status: 302,
      ok: false,
      headers: new Headers({ location: "file:///etc/passwd" }),
      body: { cancel: invalidSchemeCancel },
    } as unknown as Response);

    const invalidSchemeRes = await handleCover(
      new Request("streaming-cover://image?serverId=server&coverId=item-3&size=300"),
    );
    expect(invalidSchemeRes.status).toBe(502);
    expect(invalidSchemeCancel).toHaveBeenCalledOnce();
    expect(mocks.netFetch).toHaveBeenCalledTimes(5);
  });

  it("sync 对同名不同 ID 歌手隔离封面兜底，优先按 ID 关联专辑匹配且不串台", async () => {
    const navidromeConfig: StreamingRuntimeConfig = { ...config, type: "navidrome" };
    mocks.connectionConfig = navidromeConfig;
    mocks.connectionAdapter = subsonicAdapter;

    fetchMock.mockImplementation(async (source: string) => {
      const url = new URL(source);
      if (url.pathname.endsWith("/rest/ping")) {
        return response({ "subsonic-response": { status: "ok", openSubsonic: true } });
      }
      if (url.pathname.endsWith("/rest/search3")) {
        const offset = Number(url.searchParams.get("songOffset"));
        const songs =
          offset === 0
            ? [
                {
                  id: "tr-a",
                  title: "同名A歌曲",
                  album: "专辑A",
                  albumId: "al-a",
                  artists: [{ id: "ar-a", name: "同名歌手" }],
                },
                {
                  id: "tr-b",
                  title: "同名B无封面歌曲",
                  album: "无封面专辑B",
                  albumId: "al-b-empty",
                  artists: [{ id: "ar-b", name: "同名歌手" }],
                },
                {
                  id: "tr-c",
                  title: "ID优先歌曲",
                  album: "真实专辑",
                  albumId: "al-id-real",
                  artists: [{ id: "ar-priority", name: "唯一歌手" }],
                },
              ]
            : [];
        return response({ "subsonic-response": { status: "ok", searchResult3: { song: songs } } });
      }
      if (url.pathname.endsWith("/rest/getAlbumList2")) {
        const offset = Number(url.searchParams.get("offset"));
        const albums =
          offset === 0
            ? [
                { id: "al-a", name: "专辑A", artist: "同名歌手", coverArt: "al-a" },
                { id: "al-b-empty", name: "无封面专辑B", artist: "同名歌手" },
                {
                  id: "al-name-only",
                  name: "同名误匹配",
                  artist: "唯一歌手",
                  coverArt: "al-wrong",
                },
                { id: "al-id-real", name: "真实专辑", artist: "合辑主创", coverArt: "al-id-real" },
              ]
            : [];
        return response({ "subsonic-response": { status: "ok", albumList2: { album: albums } } });
      }
      if (url.pathname.endsWith("/rest/getArtists")) {
        return response({
          "subsonic-response": {
            status: "ok",
            artists: {
              index: [
                {
                  artist: [
                    { id: "ar-a", name: "同名歌手" },
                    { id: "ar-b", name: "同名歌手" },
                    { id: "ar-c", name: "同名歌手" },
                    { id: "ar-priority", name: "唯一歌手" },
                  ],
                },
              ],
            },
          },
        });
      }
      if (url.pathname.endsWith("/rest/getPlaylists")) {
        return response({ "subsonic-response": { status: "ok", playlists: { playlist: [] } } });
      }
      throw new Error(`未预期的网络请求: ${url.pathname}`);
    });

    expect(queueStreamingSync(navidromeConfig, true)).toBe(true);
    await vi.waitFor(() =>
      expect(mocks.notify).toHaveBeenCalledWith("streaming:syncState", {
        serverId: "server",
        state: "completed",
      }),
    );

    const stagedArtists = mocks.staged.get("artists") as { id: string; avatar?: string }[];
    expect(stagedArtists).toEqual([
      expect.objectContaining({
        id: "ar-a",
        avatar: "streaming-cover://image?serverId=server&coverId=al-a&size=300",
      }),
      expect.objectContaining({ id: "ar-b", avatar: undefined }),
      expect.objectContaining({ id: "ar-c", avatar: undefined }),
      expect.objectContaining({
        id: "ar-priority",
        avatar: "streaming-cover://image?serverId=server&coverId=al-id-real&size=300",
      }),
    ]);
  });

  it("Emby/Jellyfin 支持 ParentBackdropItemId 回退并在缺少 accessToken 时省略鉴权参数", async () => {
    fetchMock.mockResolvedValueOnce(
      response({
        Items: [
          {
            Id: "song-backdrop",
            Name: "背景图回退歌曲",
            ParentBackdropItemId: "bd-parent-1",
            ParentBackdropImageTags: ["bd-tag-1"],
            ParentId: "parent-fallback",
          },
        ],
      }),
    );

    const [track] = await jellyfinAdapter.listSongs({ ...config, type: "emby" });
    expect(track.cover).toBe(
      "streaming-cover://image?serverId=server&coverId=bd-parent-1&size=300&tag=bd-tag-1&imageType=Backdrop",
    );

    const noTokenEmbyUrl = new URL(
      await jellyfinAdapter.getCoverUrl(
        { ...config, type: "emby", accessToken: undefined },
        "item-1",
        300,
        "tag-1",
        "Backdrop",
      ),
    );
    expect(noTokenEmbyUrl.pathname).toBe("/prefix/Items/item-1/Images/Backdrop/0");
    expect(noTokenEmbyUrl.searchParams.has("api_key")).toBe(false);
    expect(noTokenEmbyUrl.searchParams.has("ApiKey")).toBe(false);
  });
});
