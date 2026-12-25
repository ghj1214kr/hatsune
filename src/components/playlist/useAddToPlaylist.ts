import { useCallback } from "react";
import { useSetAtom, useStore } from "jotai";
import { enqueueSnackbar } from "notistack";

import { addToPlaylistAtom } from "../../store/actions";
import { playlistsAtom } from "../../store/atoms";

export const showPlaylistError = (error: unknown) => {
  enqueueSnackbar(`플레이리스트를 바꾸지 못했습니다: ${error}`, { variant: "error" });
};

/** 곡이나 폴더를 플레이리스트에 넣고 결과를 알리는 함수를 반환한다. */
export const useAddToPlaylist = () => {
  const store = useStore();
  const addToPlaylist = useSetAtom(addToPlaylistAtom);

  return useCallback(
    async (uid: string, path: string) => {
      const added = await addToPlaylist(uid, path);
      const playlist = store.get(playlistsAtom).find((playlist) => playlist.uid === uid);
      if (!playlist) {
        return;
      }
      if (added > 0) {
        enqueueSnackbar(`‘${playlist.name}’ 플레이리스트에 ${added}곡을 추가했습니다.`, {
          variant: "success",
        });
      } else if (playlist.trackList.some((track) => track.path.startsWith(path))) {
        enqueueSnackbar(`‘${playlist.name}’ 플레이리스트에 이미 있는 곡입니다.`, {
          variant: "info",
        });
      } else {
        enqueueSnackbar("라이브러리에 없는 곡은 추가할 수 없습니다.", { variant: "warning" });
      }
    },
    [addToPlaylist, store],
  );
};
