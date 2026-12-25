import { useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  TextField,
  ThemeProvider,
} from "@mui/material";
import { useAtomValue } from "jotai";

import { playlistsAtom } from "../../store/atoms";
import { whiteTheme } from "../../utils/theme";

type Props = {
  open: boolean;
  title: string;
  confirmLabel: string;
  /** 이름을 바꿀 때 지금 이름. */
  initialName?: string;
  onClose: () => void;
  onConfirm: (name: string) => void;
};

export const PlaylistNameDialog: React.FC<Props> = (props: Props) => (
  <ThemeProvider theme={whiteTheme}>
    <Dialog fullWidth open={props.open} onClose={props.onClose}>
      <NameForm {...props} />
    </Dialog>
  </ThemeProvider>
);

// 닫으면 사라지는 컴포넌트에 입력값을 두어, 열 때마다 처음 상태로 시작한다.
const NameForm: React.FC<Props> = (props: Props) => {
  const playlists = useAtomValue(playlistsAtom);
  const [initialName] = useState(props.initialName ?? "");
  const [input, setInput] = useState(initialName);

  const name = input.trim();
  // 닫히는 동안에는 방금 만든 이름이 중복으로 보이지 않게 한다.
  const duplicate =
    props.open && name !== initialName && playlists.some((playlist) => playlist.name === name);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!props.open || name.length === 0 || duplicate) {
          return;
        }
        if (name === initialName) {
          props.onClose();
        } else {
          props.onConfirm(name);
        }
      }}
    >
      <DialogTitle>{props.title}</DialogTitle>
      <DialogContent>
        <TextField
          autoFocus
          label="플레이리스트 이름"
          fullWidth
          variant="standard"
          value={input}
          error={duplicate}
          helperText={duplicate ? "이미 있는 이름입니다." : " "}
          onChange={(event) => setInput(event.target.value)}
          onFocus={(event) => event.target.select()}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={props.onClose}>취소</Button>
        <Button type="submit" disabled={name.length === 0 || duplicate}>
          {props.confirmLabel}
        </Button>
      </DialogActions>
    </form>
  );
};
