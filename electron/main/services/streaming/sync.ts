import type { Album, Artist, Track } from "@shared/types/player";
import type { StreamingRuntimeConfig, StreamingSyncState } from "@shared/types/streaming";
import { isDbOpen } from "@main/database";
import { streamingLog } from "@main/utils/logger";
import { sendToMain } from "@main/utils/broadcast";
import { withStreamingAdapter } from "./connection";
import { streamPages } from "./pagination";
import {
  clearStreamingStage,
  publishStreamingStage,
  resetStreamingStage,
  stageStreamingPage,
} from "./snapshot";

interface ArtistAlbumCoverIndex {
  albumCoverById: Map<string, string>;
  albumCoverByArtistName: Map<string, string>;
  albumIdsByArtistId: Map<string, Set<string>>;
  albumIdsByArtistName: Map<string, Set<string>>;
}

/**
 * 归一化歌手名用于跨表匹配
 * @param name - 原始歌手名
 * @returns 去除首尾空白并转小写后的名称
 */
const normalizeArtistName = (name: string | undefined): string =>
  name?.trim().toLocaleLowerCase() ?? "";

/**
 * 向索引集合追加歌手关联的专辑 ID
 * @param index - 歌手到专辑 ID 集合的映射
 * @param key - 歌手键
 * @param albumId - 专辑 ID
 */
const addArtistAlbumId = (index: Map<string, Set<string>>, key: string, albumId: string): void => {
  if (!key) return;
  let set = index.get(key);
  if (!set) {
    set = new Set();
    index.set(key, set);
  }
  set.add(albumId);
};

/**
 * 按本地同步索引为缺少头像的歌手补充首张含封面专辑的封面，不发起额外请求
 * 优先按歌手 ID 匹配自身专辑；存在同名不同 ID 歧义或 ID 已关联无封面专辑时不按名称借用
 * @param artists - 原始歌手列表
 * @param index - 同步阶段收集的专辑封面索引
 * @returns 补全兜底头像后的歌手列表
 */
const applyArtistAlbumCoverFallback = (
  artists: Artist[],
  index: ArtistAlbumCoverIndex,
): Artist[] => {
  const artistIdsByName = new Map<string, Set<string>>();
  for (const artist of artists) {
    const normalizedName = normalizeArtistName(artist.name);
    if (!normalizedName) continue;
    let ids = artistIdsByName.get(normalizedName);
    if (!ids) {
      ids = new Set();
      artistIdsByName.set(normalizedName, ids);
    }
    ids.add(artist.id ?? "");
  }

  return artists.map((artist) => {
    if (artist.avatar) return artist;
    if (artist.id) {
      const artistAlbumIds = index.albumIdsByArtistId.get(artist.id);
      if (artistAlbumIds?.size) {
        for (const albumId of artistAlbumIds) {
          const cover = index.albumCoverById.get(albumId);
          if (cover) return { ...artist, avatar: cover };
        }
        return artist;
      }
    }
    const normalizedName = normalizeArtistName(artist.name);
    if (!normalizedName) return artist;
    if ((artistIdsByName.get(normalizedName)?.size ?? 0) > 1) return artist;

    let fallback = index.albumCoverByArtistName.get(normalizedName);
    if (!fallback) {
      for (const albumId of index.albumIdsByArtistName.get(normalizedName) ?? []) {
        fallback = index.albumCoverById.get(albumId);
        if (fallback) break;
      }
    }
    return fallback ? { ...artist, avatar: fallback } : artist;
  });
};

/**
 * 记录歌曲页中的歌手与专辑关联，供歌手封面兜底使用
 * @param page - 歌曲分页
 * @param index - 专辑封面索引
 */
const indexSongAlbums = (page: Track[], index: ArtistAlbumCoverIndex): void => {
  for (const track of page) {
    const albumId = track.album?.id;
    if (!albumId) continue;
    for (const artist of track.artists) {
      if (artist.id) addArtistAlbumId(index.albumIdsByArtistId, artist.id, albumId);
      const normalizedName = normalizeArtistName(artist.name);
      if (normalizedName) addArtistAlbumId(index.albumIdsByArtistName, normalizedName, albumId);
    }
  }
};

/**
 * 记录专辑页中的可用封面，供缺少头像的歌手本地兜底
 * @param page - 专辑分页
 * @param index - 专辑封面索引
 */
const indexAlbumCovers = (page: Album[], index: ArtistAlbumCoverIndex): void => {
  for (const album of page) {
    if (!album.cover) continue;
    if (album.id && !index.albumCoverById.has(album.id)) {
      index.albumCoverById.set(album.id, album.cover);
    }
    const normalizedArtist = normalizeArtistName(album.artist);
    if (normalizedArtist && !index.albumCoverByArtistName.has(normalizedArtist)) {
      index.albumCoverByArtistName.set(normalizedArtist, album.cover);
    }
  }
};

const running = new Map<
  string,
  { controller: AbortController; pending?: StreamingRuntimeConfig }
>();
const synced = new Set<string>();

/**
 * 推送低频同步任务状态
 * @param state - 任务状态
 */
const notifyState = (state: StreamingSyncState): void => sendToMain("streaming:syncState", state);

/**
 * 启动可取消的完整快照同步；任务状态只保留已配置服务器
 * @param config - 服务器配置
 * @param force - 是否重新获取服务端状态
 * @returns 是否已启动或仍有任务运行
 */
export const queueStreamingSync = (config: StreamingRuntimeConfig, force = false): boolean => {
  const existing = running.get(config.id);
  if (existing) {
    if (existing.controller.signal.aborted || force) existing.pending = config;
    return true;
  }
  if (!force && synced.has(config.id)) return false;
  if (!isDbOpen()) return false;
  const job = {
    controller: new AbortController(),
    pending: undefined as StreamingRuntimeConfig | undefined,
  };
  const signal = job.controller.signal;
  running.set(config.id, job);
  notifyState({ serverId: config.id, state: "running" });
  void (async () => {
    try {
      await withStreamingAdapter(
        config.id,
        async (authenticated, adapter) => {
          // 重登会从头重建暂存，不能把两次会话的分页混在一起
          resetStreamingStage(config.id);
          const artistCoverIndex: ArtistAlbumCoverIndex = {
            albumCoverById: new Map(),
            albumCoverByArtistName: new Map(),
            albumIdsByArtistId: new Map(),
            albumIdsByArtistName: new Map(),
          };
          let songCount = 0;
          const pages =
            adapter.scanSongs?.(authenticated) ??
            streamPages(
              (params) => adapter.listSongs(authenticated, params),
              (track) => track.originalId,
              signal,
            );
          for await (const page of pages) {
            signal.throwIfAborted();
            indexSongAlbums(page, artistCoverIndex);
            stageStreamingPage(config.id, "songs", page);
            songCount += page.length;
          }
          for await (const page of streamPages(
            (params) => adapter.listAlbums(authenticated, params),
            (album) => album.id,
            signal,
          )) {
            indexAlbumCovers(page, artistCoverIndex);
            stageStreamingPage(config.id, "albums", page);
          }
          const artists = applyArtistAlbumCoverFallback(
            await adapter.listArtists(authenticated),
            artistCoverIndex,
          );
          signal.throwIfAborted();
          stageStreamingPage(config.id, "artists", artists);
          const playlists = await adapter.listPlaylists(authenticated);
          signal.throwIfAborted();
          stageStreamingPage(config.id, "playlists", playlists);
          publishStreamingStage(config.id);
          synced.add(config.id);
          sendToMain("streaming:libraryUpdated", config.id);
          streamingLog.info(`${config.type} 媒体库同步完成 [${config.name}]: 歌曲 ${songCount}`);
        },
        signal,
      );
      notifyState({ serverId: config.id, state: "completed" });
    } catch (error) {
      synced.delete(config.id);
      if (signal.aborted) notifyState({ serverId: config.id, state: "cancelled" });
      else {
        const message = error instanceof Error ? error.message : String(error);
        streamingLog.warn(`${config.type} 媒体库同步失败 [${config.name}]: ${message}`);
        notifyState({ serverId: config.id, state: "failed", error: message });
      }
    } finally {
      if (isDbOpen()) clearStreamingStage(config.id);
      running.delete(config.id);
      if (job.pending) queueStreamingSync(job.pending, true);
    }
  })();
  return true;
};

/**
 * 取消网络请求和发布，并释放服务器成功记录
 * @param serverId - 服务器 ID
 */
export const cancelStreamingSync = (serverId: string): void => {
  const job = running.get(serverId);
  if (job) {
    job.pending = undefined;
    job.controller.abort();
  }
  synced.delete(serverId);
};
