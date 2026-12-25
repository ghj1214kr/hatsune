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
const selectedLibrary =
  selectedNode.length > 0
    ? await invoke<PlaylistItem[]>("get_selected_library", {
        path: selectedNode,
      })
    : [];
const savedPlayingUid = await store.get<string>("playingPlaylistUid");
// 재생하던 플레이리스트가 없어졌거나 비었으면 라이브러리에서 시작한다.
const playingPlaylist = playlists.find(
  ({ uid, trackList }) => uid === savedPlayingUid && trackList.length > 0,
);
const playingList = playingPlaylist?.trackList ?? selectedLibrary;
const shuffle = (await store.get<boolean>("shuffle")) || false;
const playingOrder = buildPlayingOrder(
  playingList.length,
  playingPlaylist || !savedPlayingUid || savedPlayingUid === "library"
    ? ((await store.get<number>("playingIndex")) ?? 0)
    : 0,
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

const basePlayingNodeAtom = atom((await store.get<string>("playingNode")) || "");
export const playingNodeAtom = atom(
  (get) => get(basePlayingNodeAtom),
  (_get, set, playingNode: string) => {
    set(basePlayingNodeAtom, playingNode);
    store.set("playingNode", playingNode);
  },
);
const basePlayingPlaylistUidAtom = atom(playingPlaylist?.uid ?? "library");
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
    store.set("playingIndex", get(playingIndexListAtom)[playingIndex] ?? 0);
  },
);

export const basePlayingListAtom = atom<PlaylistItem[]>(playingList);
export const playingListAtom = atom(
  (get) => get(basePlayingListAtom),
  (get, set, playlistUid: string, playingList: PlaylistItem[], index: number) => {
    set(basePlayingListAtom, playingList);
    set(playingPlaylistUidAtom, playlistUid);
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

// export const trackPropertiesDialogAtom = atom(false);
// export const trackPropertiesAtom = atom<TrackProperties>(undefined);
