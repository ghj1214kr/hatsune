import { useState } from "react";
import { Divider, ListSubheader, MenuItem, Typography } from "@mui/material";
import { useAtomValue, useSetAtom } from "jotai";
import { enqueueSnackbar } from "notistack";

import { addToPlaylistAtom, createPlaylistAtom, removeFromPlaylistAtom } from "../../store/actions";
import { playlistsAtom } from "../../store/atoms";
import { ContextMenu, MenuPosition } from "../ContextMenu";
import { PlaylistNameDialog } from "./PlaylistNameDialog";

export type TrackMenuTarget = {
  /** 곡 하나 또는 폴더의 경로. */
  path: string;
  position: MenuPosition;
};

type Props = {
  target: TrackMenuTarget | null;
  onClose: () => void;
  /** 플레이리스트 안에서 열었으면 그 플레이리스트. */
  playlistUid?: string;
};

/** 곡이나 폴더를 오른쪽 클릭했을 때의 메뉴. */
export const TrackMenu: React.FC<Props> = ({ target, onClose, playlistUid }: Props) => {
  const playlists = useAtomValue(playlistsAtom);
  const createPlaylist = useSetAtom(createPlaylistAtom);
  const addToPlaylist = useSetAtom(addToPlaylistAtom);
  const removeFromPlaylist = useSetAtom(removeFromPlaylistAtom);

  // 새 플레이리스트의 이름을 묻는 동안 넣을 항목을 기억한다.
  const [newPlaylistPath, setNewPlaylistPath] = useState<string | null>(null);

  const add = async (uid: string, name: string, path: string) => {
    const added = await addToPlaylist(uid, path);
    if (added > 0) {
      enqueueSnackbar(`‘${name}’ 플레이리스트에 ${added}곡을 추가했습니다.`, {
        variant: "success",
      });
    } else {
      enqueueSnackbar(`‘${name}’ 플레이리스트에 이미 있는 곡입니다.`, { variant: "info" });
    }
  };
  const showError = (error: unknown) => {
    enqueueSnackbar(`플레이리스트를 바꾸지 못했습니다: ${error}`, { variant: "error" });
  };
  /** 메뉴를 닫고, 메뉴를 연 항목으로 `action`을 실행한다. */
  const run = (action: (path: string) => Promise<void> | void) => async () => {
    onClose();
    if (target) {
      await Promise.resolve(action(target.path)).catch(showError);
    }
  };

  return (
    <>
      <ContextMenu position={target?.position ?? null} onClose={onClose}>
        <ListSubheader sx={{ lineHeight: "32px" }}>플레이리스트에 추가</ListSubheader>
        {playlists
          .filter(({ uid }) => uid !== "library" && uid !== playlistUid)
          .map(({ uid, name }) => (
            <MenuItem key={uid} onClick={run((path) => add(uid, name, path))}>
              <Typography variant={"inherit"} noWrap>
                {name}
              </Typography>
            </MenuItem>
          ))}
        <MenuItem onClick={run(setNewPlaylistPath)}>새 플레이리스트…</MenuItem>
        {playlistUid !== undefined && <Divider />}
        {playlistUid !== undefined && (
          <MenuItem onClick={run((path) => removeFromPlaylist(playlistUid, path))}>
            이 플레이리스트에서 빼기
          </MenuItem>
        )}
      </ContextMenu>
      <PlaylistNameDialog
        open={newPlaylistPath !== null}
        title={"플레이리스트 추가"}
        confirmLabel={"추가"}
        onClose={() => setNewPlaylistPath(null)}
        onConfirm={async (name) => {
          setNewPlaylistPath(null);
          try {
            await add(await createPlaylist(name), name, newPlaylistPath!);
          } catch (error) {
            showError(error);
          }
        }}
      />
    </>
  );
};
