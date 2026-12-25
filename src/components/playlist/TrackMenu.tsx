import { useCallback, useState } from "react";
import { Divider, ListSubheader, MenuItem, Typography } from "@mui/material";
import { useAtomValue, useSetAtom } from "jotai";

import { createPlaylistAtom, removeFromPlaylistAtom } from "../../store/actions";
import { playlistsAtom } from "../../store/atoms";
import { revealInFolder } from "../../utils/trackActions";
import { ContextMenu, MenuPosition } from "../ContextMenu";
import { TrackPropertiesDialog } from "../TrackPropertiesDialog";
import { PlaylistNameDialog } from "./PlaylistNameDialog";
import { showPlaylistError, useAddToPlaylist } from "./useAddToPlaylist";

export type TrackMenuTarget = {
  /** 곡 하나 또는 폴더의 경로. */
  path: string;
  isFolder?: boolean;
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
  const addToPlaylist = useAddToPlaylist();
  const removeFromPlaylist = useSetAtom(removeFromPlaylistAtom);

  // 닫히는 동안에도 메뉴의 항목이 바뀌지 않도록 마지막 항목을 기억한다.
  const [lastTarget, setLastTarget] = useState(target);
  if (target && target !== lastTarget) {
    setLastTarget(target);
  }

  // 새 플레이리스트의 이름을 묻는 동안 넣을 항목을 기억한다.
  const [newPlaylistPath, setNewPlaylistPath] = useState<string | null>(null);
  const [propertiesPath, setPropertiesPath] = useState<string | null>(null);
  const closeProperties = useCallback(() => setPropertiesPath(null), []);

  /** 메뉴를 닫고, 메뉴를 연 항목으로 `action`을 실행한다. */
  const run = (action: (path: string) => Promise<void> | void) => async () => {
    onClose();
    if (target) {
      await Promise.resolve(action(target.path)).catch(showPlaylistError);
    }
  };

  return (
    <>
      <ContextMenu position={target?.position ?? null} onClose={onClose}>
        <ListSubheader sx={{ lineHeight: "32px" }}>플레이리스트에 추가</ListSubheader>
        {playlists
          .filter(({ uid }) => uid !== "library" && uid !== playlistUid)
          .map(({ uid, name }) => (
            <MenuItem key={uid} onClick={run((path) => addToPlaylist(uid, path))}>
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
        <Divider />
        <MenuItem onClick={run(revealInFolder)}>폴더에서 열기</MenuItem>
        {!lastTarget?.isFolder && (
          <MenuItem onClick={run(setPropertiesPath)}>곡 정보 보기</MenuItem>
        )}
      </ContextMenu>
      <TrackPropertiesDialog path={propertiesPath} onClose={closeProperties} />
      <PlaylistNameDialog
        open={newPlaylistPath !== null}
        title={"플레이리스트 추가"}
        confirmLabel={"추가"}
        onClose={() => setNewPlaylistPath(null)}
        onConfirm={async (name) => {
          setNewPlaylistPath(null);
          try {
            await addToPlaylist(await createPlaylist(name), newPlaylistPath!);
          } catch (error) {
            showPlaylistError(error);
          }
        }}
      />
    </>
  );
};
