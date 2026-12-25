import { useEffect, useState } from "react";
import {
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  List,
  ListItemButton,
  ThemeProvider,
  Typography,
} from "@mui/material";
import { enqueueSnackbar } from "notistack";
import { invoke } from "@tauri-apps/api/core";

import { TrackProperties } from "../types";
import { durationStr } from "../utils";
import { whiteTheme } from "../utils/theme";
import { copyText } from "../utils/trackActions";

const fileSizeStr = (bytes: number) =>
  bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)}KB` : `${(bytes / 1024 / 1024).toFixed(1)}MB`;

const channelStr = (channels: number) =>
  channels === 1 ? "모노" : channels === 2 ? "스테레오" : `${channels}채널`;

/** 보여줄 항목의 이름과 값. 값이 없는 항목은 뺀다. */
const toRows = (track: TrackProperties) => {
  const show = <T,>(value: T | null, format: (value: T) => string) => value && format(value);
  const rows: [string, string | number | null][] = [
    ["제목", track.title],
    ["아티스트", track.artist],
    ["앨범", track.album],
    ["앨범 아티스트", track.album_artist],
    ["작곡가", track.composer],
    ["장르", track.genre],
    ["연도", track.year],
    ["트랙 번호", track.track_number],
    ["디스크 번호", track.disk],
    ["길이", show(track.duration, durationStr)],
    ["형식", track.format],
    ["비트레이트", show(track.bitrate, (bitrate) => `${bitrate}kbps`)],
    ["샘플레이트", show(track.sample_rate, (rate) => `${rate / 1000}kHz`)],
    ["비트 심도", show(track.bit_depth, (depth) => `${depth}비트`)],
    ["채널", show(track.channels, channelStr)],
    ["태그", track.tag_types.join(", ")],
    ["파일 크기", fileSizeStr(track.file_size)],
    ["경로", track.path],
  ];
  return rows.flatMap(([name, value]) => (value ? [[name, String(value)]] : []));
};

type Props = {
  /** 정보를 볼 곡. 닫으면 null이다. */
  path: string | null;
  onClose: () => void;
};

/** 곡의 태그와 파일 정보를 보여주는 창. 항목을 누르면 복사한다. */
export const TrackPropertiesDialog: React.FC<Props> = ({ path, onClose }: Props) => {
  // 닫히는 동안에도 내용이 보이도록 남겨 둔다.
  const [track, setTrack] = useState<TrackProperties | null>(null);

  useEffect(() => {
    if (path === null) {
      return;
    }
    let ignored = false;
    invoke<TrackProperties>("get_track_properties", { path })
      .then((track) => {
        if (!ignored) {
          setTrack(track);
        }
      })
      .catch((error) => {
        if (!ignored) {
          enqueueSnackbar(`곡 정보를 읽지 못했습니다: ${error}`, { variant: "error" });
          onClose();
        }
      });
    return () => {
      ignored = true;
    };
  }, [onClose, path]);

  return (
    <ThemeProvider theme={whiteTheme}>
      <Dialog fullWidth open={path !== null && track?.path === path} onClose={onClose}>
        <DialogTitle>곡 정보</DialogTitle>
        <DialogContent sx={{ paddingX: 1, paddingBottom: 0 }}>
          <List dense disablePadding>
            {track &&
              toRows(track).map(([name, value]) => (
                <ListItemButton
                  key={name}
                  title={"눌러서 복사"}
                  sx={{ gap: 2, alignItems: "baseline" }}
                  onClick={() => copyText(value)}
                >
                  <Typography variant={"body2"} sx={{ width: "96px", flexShrink: 0, opacity: 0.6 }}>
                    {name}
                  </Typography>
                  <Typography variant={"body2"} sx={{ minWidth: 0, overflowWrap: "anywhere" }}>
                    {value}
                  </Typography>
                </ListItemButton>
              ))}
          </List>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose}>닫기</Button>
        </DialogActions>
      </Dialog>
    </ThemeProvider>
  );
};
