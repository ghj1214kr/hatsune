import { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  MenuItem,
  Stack,
  styled,
  Tab,
  Tabs,
  ThemeProvider,
} from "@mui/material";
import { useAtom, useAtomValue, useSetAtom } from "jotai";

import AddIcon from "@mui/icons-material/Add";

import { createPlaylistAtom, deletePlaylistAtom, renamePlaylistAtom } from "../../store/actions";
import { playlistsAtom, selectedPlaylistUidAtom } from "../../store/atoms";
import { whiteTheme } from "../../utils/theme";
import { ContextMenu, MenuPosition } from "../ContextMenu";
import { dragSource, dropArea } from "../DragLayer";
import { MenuButton } from "./MenuButton";
import { PlaylistNameDialog } from "./PlaylistNameDialog";
import { showPlaylistError } from "./useAddToPlaylist";

/** 라이브러리와 플레이리스트를 고르는 탭. 플레이리스트를 만들고, 이름을 바꾸고, 삭제한다. */
export const PlaylistTabs: React.FC = () => {
  const playlists = useAtomValue(playlistsAtom);
  const [selectedPlaylistUid, setSelectedPlaylistUid] = useAtom(selectedPlaylistUidAtom);
  const createPlaylist = useSetAtom(createPlaylistAtom);
  const renamePlaylist = useSetAtom(renamePlaylistAtom);
  const deletePlaylist = useSetAtom(deletePlaylistAtom);

  const [menuPosition, setMenuPosition] = useState<MenuPosition | null>(null);
  // 창이 닫히는 동안에도 내용이 남아 있도록, 메뉴를 연 탭은 닫은 뒤에도 기억한다.
  const [target, setTarget] = useState({ uid: "", name: "" });
  const [dialog, setDialog] = useState<"create" | "rename" | "delete" | null>(null);
  const closeDialog = () => setDialog(null);

  return (
    <Stack direction={"row"}>
      <CustomTabs
        value={selectedPlaylistUid}
        onChange={(_event, value: string) => setSelectedPlaylistUid(value)}
        variant={"scrollable"}
        scrollButtons={false}
        {...dropArea("tabs")}
        sx={{ flex: 1 }}
      >
        {playlists.map(({ uid, name }) => (
          <CustomTab
            key={uid}
            value={uid}
            label={name}
            {...(uid !== "library" && dragSource("tab", uid, name))}
            onContextMenu={(event) => {
              if (uid !== "library") {
                setTarget({ uid, name });
                setMenuPosition({ left: event.clientX, top: event.clientY });
              }
            }}
          />
        ))}
      </CustomTabs>
      <MenuButton onClick={() => setDialog("create")}>
        <AddIcon fontSize="small" />
      </MenuButton>
      <ContextMenu position={menuPosition} onClose={() => setMenuPosition(null)}>
        <MenuItem
          onClick={() => {
            setMenuPosition(null);
            setDialog("rename");
          }}
        >
          이름 변경…
        </MenuItem>
        <MenuItem
          onClick={() => {
            setMenuPosition(null);
            setDialog("delete");
          }}
        >
          삭제…
        </MenuItem>
      </ContextMenu>
      <PlaylistNameDialog
        open={dialog === "create"}
        title={"플레이리스트 추가"}
        confirmLabel={"추가"}
        onClose={closeDialog}
        onConfirm={(name) => {
          closeDialog();
          createPlaylist(name).then(setSelectedPlaylistUid).catch(showPlaylistError);
        }}
      />
      <PlaylistNameDialog
        open={dialog === "rename"}
        title={"플레이리스트 이름 변경"}
        confirmLabel={"변경"}
        initialName={target.name}
        onClose={closeDialog}
        onConfirm={(name) => {
          closeDialog();
          renamePlaylist(target.uid, name).catch(showPlaylistError);
        }}
      />
      <ThemeProvider theme={whiteTheme}>
        <Dialog open={dialog === "delete"} onClose={closeDialog}>
          <DialogTitle>플레이리스트 삭제</DialogTitle>
          <DialogContent>
            <DialogContentText sx={{ overflowWrap: "anywhere" }}>
              ‘{target.name}’ 플레이리스트를 삭제할까요? 음악 파일은 지워지지 않습니다.
            </DialogContentText>
          </DialogContent>
          <DialogActions>
            <Button onClick={closeDialog}>취소</Button>
            <Button
              color={"error"}
              autoFocus
              onClick={() => {
                closeDialog();
                deletePlaylist(target.uid).catch(showPlaylistError);
              }}
            >
              삭제
            </Button>
          </DialogActions>
        </Dialog>
      </ThemeProvider>
    </Stack>
  );
};

const CustomTabs = styled(Tabs)({
  minHeight: 0,
  "& .MuiButtonBase-root": {
    textTransform: "none",
    fontWeight: 200,
  },
});

const CustomTab = styled(Tab)({
  color: "#fff6",
  padding: "12px",
  minHeight: 0,
  minWidth: 0,
  maxWidth: "200px",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  display: "block",
  flexDirection: "row",
});
