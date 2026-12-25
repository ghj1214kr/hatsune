import { atom } from "jotai";
import { LogicalSize, getCurrentWindow } from "@tauri-apps/api/window";
import { load } from "@tauri-apps/plugin-store";
import { invoke } from "@tauri-apps/api/core";

import { buildPlayingOrder } from "../utils/playingOrder";
import { LibraryTree, Playlist, PlaylistItem } from "../types";

// 값이 바뀌면 잠시 뒤 자동으로 저장되므로, 앱이 강제 종료되어도 마지막 상태가 남는다.
export const store = await load("config.json", { defaults: {} });

await invoke("refresh_allow_directory");

const playlists = await invoke<Playlist[]>("get_playlists");
const selectedNode = (await store.get<string>("selectedLibraryNode")) || "";
const loadLibraryTracks = async (path: string) =>
  path.length > 0 ? await invoke<PlaylistItem[]>("get_selected_library", { path }) : [];
const selectedLibrary = await loadLibraryTracks(selectedNode);

// 재생하던 목록을 복원한다. 플레이리스트나 폴더가 없어졌거나 비었으면 선택된 폴더에서 시작한다.
const playingPlaylistUid = (await store.get<string>("playingPlaylistUid")) || "library";
const playingPath = await store.get<string>("playingPath");
// 예전 버전은 재생하던 폴더를 제대로 저장하지 않았으므로, 곡의 경로가 함께 있을 때만 믿는다.
const playingNode = (playingPath && (await store.get<string>("playingNode"))) || selectedNode;
const savedPlayingList =
  playingPlaylistUid === "library"
    ? await loadLibraryTracks(playingNode)
    : (playlists.find(({ uid }) => uid === playingPlaylistUid)?.trackList ?? []);
const restored = savedPlayingList.length > 0;
const playingList = restored ? savedPlayingList : selectedLibrary;
// 그사이 곡이 추가되거나 빠져 순번이 달라졌을 수 있으므로 경로로 먼저 찾는다.
const playingPathIndex = playingList.findIndex(({ path }) => path === playingPath);
const savedPlayingIndex = restored ? ((await store.get<number>("playingIndex")) ?? 0) : 0;
const shuffle = (await store.get<boolean>("shuffle")) || false;
const playingOrder = buildPlayingOrder(
  playingList.length,
  playingPathIndex !== -1 ? playingPathIndex : savedPlayingIndex,
  shuffle,
);

const basePipAtom = atom(false);
export const pipAtom = atom(
  (get) => get(basePipAtom),
  (_get, set, newPip: boolean) => {
    const appWindow = getCurrentWindow();
    appWindow.setMaximizable(!newPip);
    appWindow.setResizable(!newPip);
    appWindow.setAlwaysOnTop(newPip);
    if (newPip) {
      appWindow.setSize(new LogicalSize(300, 300));
      appWindow.center();
    } else {
      appWindow.setSize(new LogicalSize(1280, 720));
      appWindow.center();
    }
    set(basePipAtom, newPip);
  },
);

export const audio = new Audio();
export const audioAtom = atom<HTMLAudioElement>(audio);

const basePlayingAtom = atom(false);
export const playingAtom = atom(
  (get) => get(basePlayingAtom),
  (get, set, newPlaying: boolean) => {
    const audio = get(audioAtom);
    const isSrcSet = audio.src.length > 0;
    if (!newPlaying) {
      audio.pause();
    } else if (isSrcSet && audio.paused) {
      // 재생에 실패했던 곡은 파일을 다시 읽어 재시도한다.
      if (audio.error) {
        audio.load();
      }
      audio.play().catch(() => set(basePlayingAtom, !audio.paused));
    }
    if (isSrcSet) {
      set(basePlayingAtom, newPlaying);
    }
  },
);
const baseLoopAtom = atom((await store.get<boolean>("loop")) || false);
export const loopAtom = atom(
  (get) => get(baseLoopAtom),
  (_get, set, loop: boolean) => {
    set(baseLoopAtom, loop);
    store.set("loop", loop);
  },
);
export const baseShuffleAtom = atom(shuffle);
export const shuffleAtom = atom(
  (get) => get(baseShuffleAtom),
  (get, set, shuffle: boolean) => {
    set(baseShuffleAtom, shuffle);
    store.set("shuffle", shuffle);

    const order = buildPlayingOrder(
      get(playingListAtom).length,
      get(playingIndexListAtom)[get(playingIndexAtom)],
      shuffle,
    );
    set(playingIndexListAtom, order.indexList);
    set(playingIndexAtom, order.position);
  },
);

const basePositionAtom = atom(0);
const baseSeekingAtom = atom(false);
export const positionAtom = atom(
  (get) => {
    return { time: get(basePositionAtom), seeking: get(baseSeekingAtom) };
  },
  (
    get,
    set,
    { newPosition, mode }: { newPosition: number; mode: "timeupdate" | "seeking" | "seeked" },
  ) => {
    switch (mode) {
      case "timeupdate":
        if (!get(baseSeekingAtom)) {
          set(basePositionAtom, newPosition);
        }
        break;
      case "seeking":
        set(baseSeekingAtom, true);
        set(basePositionAtom, newPosition);
        break;
      case "seeked":
        set(baseSeekingAtom, false);
        set(basePositionAtom, newPosition);
        get(audioAtom).currentTime = newPosition;
        break;
    }
  },
);
audio.volume = (await store.get<number>("volume")) ?? 0.5;
const baseVolumeAtom = atom(audio.volume);
export const volumeAtom = atom(
  (get) => get(baseVolumeAtom),
  (get, set, newVolume: number) => {
    get(audioAtom).volume = newVolume;
    set(baseVolumeAtom, newVolume);
    store.set("volume", newVolume);
  },
);
audio.muted = (await store.get<boolean>("muted")) || false;
const baseMutedAtom = atom(audio.muted);
export const mutedAtom = atom(
  (get) => get(baseMutedAtom),
  (get, set, newMuted: boolean) => {
    get(audioAtom).muted = newMuted;
    set(baseMutedAtom, newMuted);
    store.set("muted", newMuted);
  },
);

export const coverArtAtom = atom("");

/** GitHub에 올라온 새 버전. 없으면 빈 문자열이다. */
export const newVersionAtom = atom("");
const baseDismissedVersionAtom = atom((await store.get<string>("dismissedVersion")) || "");
/** 알림을 닫은 버전. */
export const dismissedVersionAtom = atom(
  (get) => get(baseDismissedVersionAtom),
  (_get, set, dismissedVersion: string) => {
    set(baseDismissedVersionAtom, dismissedVersion);
    store.set("dismissedVersion", dismissedVersion);
  },
);

const basePlayingPlaylistUidAtom = atom(restored ? playingPlaylistUid : "library");
export const playingPlaylistUidAtom = atom(
  (get) => get(basePlayingPlaylistUidAtom),
  (_get, set, playingPlaylistUid: string) => {
    set(basePlayingPlaylistUidAtom, playingPlaylistUid);
    store.set("playingPlaylistUid", playingPlaylistUid);
  },
);

export const playingIndexListAtom = atom(playingOrder.indexList);
const basePlayingIndexAtom = atom(playingOrder.position);
export const playingIndexAtom = atom(
  (get) => get(basePlayingIndexAtom),
  (get, set, playingIndex: number) => {
    set(basePlayingIndexAtom, playingIndex);
    const index = get(playingIndexListAtom)[playingIndex] ?? 0;
    store.set("playingIndex", index);
    store.set("playingPath", get(playingListAtom)[index]?.path ?? "");
  },
);

export const basePlayingListAtom = atom<PlaylistItem[]>(playingList);
export const playingListAtom = atom(
  (get) => get(basePlayingListAtom),
  (get, set, playlistUid: string, playingList: PlaylistItem[], index: number) => {
    set(basePlayingListAtom, playingList);
    set(playingPlaylistUidAtom, playlistUid);
    if (playlistUid === "library") {
      store.set("playingNode", get(selectedLibraryNodeAtom));
    }
    const order = buildPlayingOrder(playingList.length, index, get(shuffleAtom));
    set(playingIndexListAtom, order.indexList);
    set(playingIndexAtom, order.position);
  },
);

export const withLyricAtom = atom(false);

export const libraryAtom = atom(await invoke<LibraryTree[]>("get_library"));
export const libraryLoadedAtom = atom(true);
const baseExpendedLibraryNodesAtom = atom(
  (await store.get<string[]>("expendedLibraryNodes")) || [],
);
export const expendedLibraryNodesAtom = atom(
  (get) => get(baseExpendedLibraryNodesAtom),
  (_get, set, expendedLibraryNodes: string[]) => {
    set(baseExpendedLibraryNodesAtom, expendedLibraryNodes);
    store.set("expendedLibraryNodes", expendedLibraryNodes);
  },
);
const baseSelectedLibraryNodeAtom = atom(selectedNode);
export const selectedLibraryNodeAtom = atom(
  (get) => get(baseSelectedLibraryNodeAtom),
  (_get, set, selectedLibraryNode: string) => {
    set(baseSelectedLibraryNodeAtom, selectedLibraryNode);
    store.set("selectedLibraryNode", selectedLibraryNode);
  },
);

export const playlistsAtom = atom<Playlist[]>([
  {
    name: "라이브러리",
    uid: "library",
    trackList: selectedLibrary,
  },
  ...playlists,
]);

const baseSelectedPlaylistUidAtom = atom(
  (await store.get<string>("selectedPlaylistUid")) || "library",
);
/** 지금 보고 있는 탭. 고른 플레이리스트가 없으면 맨 앞의 라이브러리다. */
export const selectedPlaylistAtom = atom((get) => {
  const playlists = get(playlistsAtom);
  const selectedUid = get(baseSelectedPlaylistUidAtom);
  return playlists.find(({ uid }) => uid === selectedUid) ?? playlists[0];
});
export const selectedPlaylistUidAtom = atom(
  (get) => get(selectedPlaylistAtom).uid,
  (_get, set, selectedPlaylistUid: string) => {
    set(baseSelectedPlaylistUidAtom, selectedPlaylistUid);
    store.set("selectedPlaylistUid", selectedPlaylistUid);
  },
);

export const positionInMsAtom = atom(0);
export const lyricAtom = atom<Map<number, string>>(new Map());

// export const backgroundColorAtom = atom({
//   angle: 0,
//   startColor: "#000000",
//   endColor: "#000000",
// });
