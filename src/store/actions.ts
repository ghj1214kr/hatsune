import { atom } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { v4 as uuidv4 } from "uuid";
import {
  audioAtom,
  basePlayingListAtom,
  coverArtAtom,
  libraryAtom,
  loopAtom,
  mutedAtom,
  playingAtom,
  playingIndexAtom,
  playingIndexListAtom,
  playingListAtom,
  playingPlaylistUidAtom,
  playlistsAtom,
  positionAtom,
  positionInMsAtom,
  selectedLibraryNodeAtom,
  selectedPlaylistUidAtom,
  shuffleAtom,
  volumeAtom,
} from "./atoms";
import { getPlayingTrackAtom } from "./getters";

import { LibraryTree, Playlist, PlaylistItem } from "../types";

import { shuffleIndexList, updatePlayingOrder } from "../utils/playingOrder";

const isSame = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const setTrackListAtom = atom(null, (get, set, uid: string, trackList: PlaylistItem[]) => {
  set(
    playlistsAtom,
    get(playlistsAtom).map((playlist) =>
      playlist.uid === uid ? { ...playlist, trackList } : playlist,
    ),
  );
});

/** 라이브러리 트리의 항목을 골라 그 안의 곡을 라이브러리 탭에 띄운다. */
export const selectLibraryNodeAtom = atom(null, async (get, set, path: string) => {
  set(selectedLibraryNodeAtom, path);
  set(selectedPlaylistUidAtom, "library");
  const trackList = await invoke<PlaylistItem[]>("get_selected_library", { path });
  if (get(selectedLibraryNodeAtom) === path) {
    set(setTrackListAtom, "library", trackList);
  }
});

// 라이브러리가 바뀌면 트리, 선택된 목록, 플레이리스트의 곡 정보를 다시 읽는다.
export const refreshLibraryAtom = atom(null, async (get, set) => {
  set(libraryAtom, await invoke<LibraryTree[]>("get_library"));

  const path = get(selectedLibraryNodeAtom);
  if (path.length > 0) {
    const trackList = await invoke<PlaylistItem[]>("get_selected_library", { path });
    if (
      get(selectedLibraryNodeAtom) === path &&
      !isSame(get(playlistsAtom)[0].trackList, trackList)
    ) {
      set(setTrackListAtom, "library", trackList);
    }
  }

  let before: Playlist[];
  let playlists: Playlist[];
  do {
    // 읽는 동안 플레이리스트를 편집했다면 읽은 내용이 낡았을 수 있으므로 다시 읽는다.
    before = get(playlistsAtom);
    playlists = await invoke<Playlist[]>("get_playlists");
  } while (get(playlistsAtom) !== before);
  if (!isSame(before.slice(1), playlists)) {
    set(playlistsAtom, [before[0], ...playlists]);
    set(syncPlayingListAtom);
  }
});

/** 만든 플레이리스트의 uid를 반환한다. */
export const createPlaylistAtom = atom(null, async (get, set, name: string) => {
  const uid = uuidv4();
  await invoke("create_playlist", { uid, name });
  set(playlistsAtom, [...get(playlistsAtom), { name, uid, trackList: [] }]);
  return uid;
});

export const renamePlaylistAtom = atom(null, async (get, set, uid: string, name: string) => {
  await invoke("rename_playlist", { uid, name });
  set(
    playlistsAtom,
    get(playlistsAtom).map((playlist) => (playlist.uid === uid ? { ...playlist, name } : playlist)),
  );
});

export const deletePlaylistAtom = atom(null, async (get, set, uid: string) => {
  await invoke("delete_playlist", { uid });
  if (get(playingPlaylistUidAtom) === uid) {
    set(stopPlayingAtom);
  }
  const playlists = get(playlistsAtom);
  if (get(selectedPlaylistUidAtom) === uid) {
    const index = playlists.findIndex((playlist) => playlist.uid === uid);
    set(selectedPlaylistUidAtom, playlists[index - 1].uid);
  }
  set(
    playlistsAtom,
    playlists.filter((playlist) => playlist.uid !== uid),
  );
});

/** 파일 하나 또는 폴더 안의 모든 곡을 넣고, 새로 들어간 곡의 수를 반환한다. */
export const addToPlaylistAtom = atom(null, async (get, set, uid: string, path: string) => {
  const trackList = await invoke<PlaylistItem[]>("add_to_playlist", { uid, path });
  const before = get(playlistsAtom).find((playlist) => playlist.uid === uid);
  set(setTrackListAtom, uid, trackList);
  set(syncPlayingListAtom);
  return trackList.length - (before?.trackList.length ?? 0);
});

export const removeFromPlaylistAtom = atom(null, async (_get, set, uid: string, path: string) => {
  const trackList = await invoke<PlaylistItem[]>("remove_from_playlist", { uid, path });
  set(setTrackListAtom, uid, trackList);
  set(syncPlayingListAtom);
});

/** 곡을 `before` 앞으로 옮긴다. `before`가 null이면 맨 뒤로 옮긴다. */
export const movePlaylistTrackAtom = atom(
  null,
  async (_get, set, uid: string, path: string, before: string | null) => {
    const trackList = await invoke<PlaylistItem[]>("move_in_playlist", { uid, path, before });
    set(setTrackListAtom, uid, trackList);
    set(syncPlayingListAtom);
  },
);

/** 플레이리스트의 탭을 `before` 앞으로 옮긴다. `before`가 null이면 맨 뒤로 옮긴다. */
export const movePlaylistAtom = atom(null, async (get, set, uid: string, before: string | null) => {
  await invoke("move_playlist", { uid, before });
  const moved = get(playlistsAtom).filter((playlist) => playlist.uid === uid);
  const others = get(playlistsAtom).filter((playlist) => playlist.uid !== uid);
  const index = others.findIndex((playlist) => playlist.uid === before);
  others.splice(index === -1 ? others.length : index, 0, ...moved);
  set(playlistsAtom, others);
});

/** 재생 중인 플레이리스트의 바뀐 내용을 재생 순서에 반영한다. */
const syncPlayingListAtom = atom(null, (get, set) => {
  const uid = get(playingPlaylistUidAtom);
  const playlist = get(playlistsAtom).find((playlist) => playlist.uid === uid);
  // 라이브러리는 재생을 시작할 때 고른 폴더를 계속 재생한다.
  if (uid === "library" || !playlist) {
    return;
  }
  const { tracks, indexList, position } = updatePlayingOrder(
    get(playingListAtom),
    { indexList: get(playingIndexListAtom), position: get(playingIndexAtom) },
    playlist.trackList,
    get(shuffleAtom),
  );
  set(basePlayingListAtom, tracks);
  set(playingIndexListAtom, indexList);
  set(playingIndexAtom, position);
});

/** 재생 중인 곡이 플레이리스트에서 빠졌는지. 빠진 곡은 끝까지만 재생한다. */
const isPlayingTrackRemovedAtom = atom((get) => {
  const uid = get(playingPlaylistUidAtom);
  const { path } = get(getPlayingTrackAtom);
  const playlist = get(playlistsAtom).find((playlist) => playlist.uid === uid);
  return (
    uid !== "library" &&
    playlist !== undefined &&
    !playlist.trackList.some((track) => track.path === path)
  );
});

const stopPlayingAtom = atom(null, (get, set) => {
  const audio = get(audioAtom);
  set(playingAtom, false);
  set(positionAtom, { newPosition: 0, mode: "seeked" });
  set(positionInMsAtom, 0);
  audio.removeAttribute("src");
  audio.load();
  set(coverArtAtom, "");
  set(playingListAtom, "library", [], 0);
});

export const toPreviousTrackAtom = atom(null, (get, set) => {
  const playingListLength = get(playingListAtom).length;
  if (get(positionAtom).time > 3 || playingListLength <= 1) {
    get(audioAtom).currentTime = 0;
    return;
  }
  const playingIndex = get(playingIndexAtom);
  if (playingIndex <= 0) {
    const playingIndexList = get(playingIndexListAtom);
    if (get(shuffleAtom)) {
      const tempArray1 = playingIndexList.slice();
      const tempArray2 = [...Array(playingListLength).keys()].filter(
        (index) => index !== playingIndexList[0],
      );
      tempArray1.splice(-playingListLength + 1, playingListLength - 1);
      tempArray1.unshift(...shuffleIndexList(tempArray2));
      set(playingIndexListAtom, tempArray1);
      // 현재 곡은 (playingListLength - 1)번째로 밀려났으므로 그 바로 앞이 이전 곡이다.
      set(playingIndexAtom, playingListLength - 2);
    } else {
      set(playingIndexAtom, playingIndexList.length - 1);
    }
  } else {
    set(playingIndexAtom, playingIndex - 1);
  }
  // 방금까지 재생한 곡이 플레이리스트에서 빠진 곡이면 이제 재생 목록에서도 사라진다.
  set(syncPlayingListAtom);
});

export const toNextTrackAtom = atom(null, (get, set) => {
  const playingListLength = get(playingListAtom).length;
  if (playingListLength === 0) {
    return;
  }
  if (playingListLength === 1) {
    if (get(isPlayingTrackRemovedAtom)) {
      set(stopPlayingAtom);
      return;
    }
    const audio = get(audioAtom);
    audio.currentTime = 0;
    audio.play();
    return;
  }
  const playingIndexListLength = get(playingIndexListAtom).length;
  const playingIndex = get(playingIndexAtom);
  if (playingIndex >= playingIndexListLength - 1) {
    if (get(shuffleAtom)) {
      const playingIndexList = get(playingIndexListAtom);
      const tempArray1 = playingIndexList.slice();
      const tempArray2 = [...Array(playingListLength).keys()].filter(
        (index) => index !== playingIndexList[playingIndexListLength - 1],
      );
      tempArray1.splice(0, playingListLength - 1);
      tempArray1.push(...shuffleIndexList(tempArray2));
      set(playingIndexListAtom, tempArray1);
      set(playingIndexAtom, playingListLength);
    } else {
      set(playingIndexAtom, 0);
    }
  } else {
    set(playingIndexAtom, playingIndex + 1);
  }
  set(syncPlayingListAtom);
});

/** 곡이 끝났을 때. 한 곡 반복 중이면 같은 곡을 다시 재생한다. */
export const trackEndedAtom = atom(null, (get, set) => {
  if (get(loopAtom) && !get(isPlayingTrackRemovedAtom)) {
    const audio = get(audioAtom);
    audio.currentTime = 0;
    audio.play();
  } else {
    set(toNextTrackAtom);
  }
});

/** 볼륨을 `delta`만큼 바꾼다. 음소거 중이면 음소거를 풀고 0에서 시작한다. */
export const changeVolumeAtom = atom(null, (get, set, delta: number) => {
  const volume = get(mutedAtom) ? 0 : get(volumeAtom);
  if (get(mutedAtom)) {
    set(mutedAtom, false);
  }
  set(volumeAtom, Math.max(0, Math.min(volume + delta, 1)));
});

// export const refreshTrackMetadataAtom = atom(null, (get, set, newMetadata: Metadata) => {
//   const playingTrack = get(playingTrackAtom)
//   // TODO: 정보를 별도의 atom으로 분리시켜야 함
//   playingTrack.title = newMetadata.title;
//   playingTrack.artist = newMetadata.artist;
//   playingTrack.album = newMetadata.album;
//   // this.commit("toggleInfoChanged");
//   for (const playlist of get(playlistsAtom)) {
//     const track = playlist.trackList.find(
//       (track) => track.path === newMetadata.path
//     );
//     if (track === undefined) {
//       continue;
//     }
//     track.title = newMetadata.title;
//     track.artist = newMetadata.artist;
//     track.album = newMetadata.album;
//   }
// });
