import React, { useEffect, useMemo, useRef, useState } from "react";
import { Box, Divider, Slider, SliderThumb, Stack, styled, Typography } from "@mui/material";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { Virtuoso } from "react-virtuoso";
import type { EventListeners } from "overlayscrollbars";
import { OverlayScrollbarsComponent } from "overlayscrollbars-react";

import { Header } from "./Header";
import { MenuButton } from "./MenuButton";
import { PlaylistTabs } from "./PlaylistTabs";
import { TrackItem } from "./TrackItem";
import { TrackMenu, TrackMenuTarget } from "./TrackMenu";

import { dropArea } from "../DragLayer";
import { Settings } from "../settings";

import {
  audioAtom,
  mutedAtom,
  pipAtom,
  playingAtom,
  playingListAtom,
  playingPlaylistUidAtom,
  selectedLibraryNodeAtom,
  selectedPlaylistAtom,
  volumeAtom,
} from "../../store/atoms";
import { getPlayingTrackAtom } from "../../store/getters";

import VolumeUpIcon from "@mui/icons-material/VolumeUp";
import VolumeOffIcon from "@mui/icons-material/VolumeOff";
import SettingsIcon from "@mui/icons-material/Settings";
import PictureInPictureIcon from "@mui/icons-material/PictureInPicture";
import MinimizeIcon from "@mui/icons-material/Minimize";
import CloseIcon from "@mui/icons-material/Close";
import { CustomOverlayScrollbars } from "../../utils/theme";

export const itemSize = "44px";
export const itemSizeIncludingDivider = "45px";

type Props = {
  collapsedLayout: boolean;
};

export const Playlist: React.FC<Props> = (props) => {
  // const { enqueueSnackbar } = useSnackbar();
  const [pip, setPip] = useAtom(pipAtom);

  const audio = useAtomValue(audioAtom);
  const setPlaying = useSetAtom(playingAtom);
  const selectedPlaylist = useAtomValue(selectedPlaylistAtom);
  const isLibrary = selectedPlaylist.uid === "library";
  const selectedLibraryNode = useAtomValue(selectedLibraryNodeAtom);
  const playingTrack = useAtomValue(getPlayingTrackAtom);
  const playingPlaylistUid = useAtomValue(playingPlaylistUidAtom);
  const setPlayingList = useSetAtom(playingListAtom);

  const [volume, setVolume] = useAtom(volumeAtom);
  const [muted, setMuted] = useAtom(mutedAtom);

  const volumeAdjusting = useRef(false);

  const [trackMenuTarget, setTrackMenuTarget] = useState<TrackMenuTarget | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const overlayScrollbarsRef = useRef<React.ElementRef<typeof OverlayScrollbarsComponent>>(null);

  // 스크롤바는 지연 초기화되므로, 준비가 끝난 시점에 목록을 렌더링하도록 상태로 보관한다.
  const [scrollElement, setScrollElement] = useState<HTMLElement | null>(null);
  const overlayScrollbarsEvents = useMemo<EventListeners>(
    () => ({
      initialized: (instance) => setScrollElement(instance.elements().content),
      destroyed: () => setScrollElement(null),
    }),
    [],
  );

  // 다른 목록을 열면 맨 위부터 보여준다. 보고 있는 목록의 내용만 바뀌면 스크롤을 유지한다.
  useEffect(() => {
    overlayScrollbarsRef.current?.osInstance()?.elements().content?.scrollTo({
      top: 0,
    });
  }, [selectedPlaylist.uid, selectedLibraryNode]);

  return (
    <Stack
      direction={"column"}
      sx={{
        order: 3,
        flex: 1,
        display: pip ? "none" : "flex",
        width: props.collapsedLayout ? "calc(50vw - 12px)" : "100%",
        height: props.collapsedLayout ? "calc(50vh - 12px)" : "auto",
        position: props.collapsedLayout ? "absolute" : "relative",
        right: props.collapsedLayout ? "8px" : "auto",
        bottom: props.collapsedLayout ? "8px" : "auto",
      }}
    >
      <PlaylistTabs />
      <Divider />
      <CustomOverlayScrollbars
        ref={overlayScrollbarsRef}
        events={overlayScrollbarsEvents}
        options={{
          scrollbars: {
            autoHide: "leave",
            autoHideDelay: 0,
          },
          overflow: {
            x: "hidden",
            y: "scroll",
          },
        }}
        defer
        {...dropArea("tracks")}
      >
        {!isLibrary && selectedPlaylist.trackList.length === 0 ? (
          <Typography
            align={"center"}
            sx={{ padding: 3, fontSize: "14px", color: "#fff9", wordBreak: "keep-all" }}
          >
            라이브러리의 폴더나 곡을 여기로 끌어다 놓거나 오른쪽 클릭해 추가하세요.
          </Typography>
        ) : scrollElement ? (
          <Virtuoso
            overscan={{
              main: 5000,
              reverse: 5000,
            }}
            totalCount={selectedPlaylist.trackList.length}
            customScrollParent={scrollElement}
            itemContent={(index) => {
              const item = selectedPlaylist.trackList[index];
              return (
                <>
                  {isLibrary && item.track_number === 1 && (
                    <Header
                      key={item.path + item.album}
                      firstTrackPath={item.path}
                      title={item.album}
                      year={item.year !== 0 ? item.year : undefined}
                    />
                  )}
                  <TrackItem
                    key={item.path}
                    path={item.path}
                    trackNumber={isLibrary ? item.track_number : 0}
                    title={item.title}
                    artist={item.artist}
                    duration={item.duration}
                    isPlaying={playingTrack.path === item.path}
                    onContextMenu={(event) =>
                      setTrackMenuTarget({
                        path: item.path,
                        position: { left: event.clientX, top: event.clientY },
                      })
                    }
                    onDoubleClick={() => {
                      if (
                        playingTrack.path === item.path &&
                        playingPlaylistUid === selectedPlaylist.uid
                      ) {
                        audio.currentTime = 0;
                      } else {
                        setPlayingList(selectedPlaylist.uid, selectedPlaylist.trackList, index);
                      }
                      setPlaying(true);
                    }}
                  />
                </>
              );
            }}
          />
        ) : (
          <Box sx={{ flex: 1 }} />
        )}
      </CustomOverlayScrollbars>
      <Divider />
      <Stack
        direction={"row"}
        sx={{
          height: "56px",
        }}
      >
        <VolumeBox
          onWheel={(event) => {
            if (muted) {
              setMuted(false);
            }
            const clampedDelta = Math.max(Math.min(-event.deltaY, 0.05), -0.05);
            const newVolume = Math.max(
              Math.min(muted ? clampedDelta : volume + clampedDelta, 1),
              0,
            );
            setVolume(newVolume);
          }}
        >
          <Stack
            className={"volume-slider-box"}
            sx={{
              position: "absolute",
              width: "40px",
              height: 0,
              bottom: "40px",
              padding: 0,
              borderRadius: "4px 4px 0 0",
              alignItems: "center",
            }}
          >
            <Slider
              min={0}
              max={100}
              step={1}
              color={"secondary"}
              orientation={"vertical"}
              valueLabelDisplay={"auto"}
              slots={{ thumb: VolumeSliderThumb }}
              sx={{ visibility: "hidden" }}
              value={muted ? 0 : Math.round(volume * 100)}
              onChange={(_event, value) => {
                if (!volumeAdjusting.current) {
                  return;
                }
                setVolume((value as number) / 100);
                if (muted) {
                  setMuted(false);
                }
              }}
              onMouseEnter={() => {
                volumeAdjusting.current = true;
              }}
              onMouseLeave={() => {
                volumeAdjusting.current = false;
              }}
            />
          </Stack>
          <MenuButton className={"volume-button"} onClick={() => setMuted(!muted)}>
            {muted ? <VolumeOffIcon /> : <VolumeUpIcon />}
          </MenuButton>
        </VolumeBox>
        <Box data-tauri-drag-region sx={{ flex: 1 }} />
        <Stack
          direction={"row"}
          sx={{
            padding: "8px",
          }}
        >
          <MenuButton onClick={() => setSettingsOpen(true)}>
            <SettingsIcon />
          </MenuButton>
          <MenuButton onClick={() => setPip(!pip)}>
            <PictureInPictureIcon />
          </MenuButton>
          <MenuButton onClick={() => getCurrentWindow().minimize()}>
            <MinimizeIcon />
          </MenuButton>
          <MenuButton onClick={() => getCurrentWindow().close()}>
            <CloseIcon />
          </MenuButton>
        </Stack>
      </Stack>
      <TrackMenu
        target={trackMenuTarget}
        onClose={() => setTrackMenuTarget(null)}
        playlistUid={isLibrary ? undefined : selectedPlaylist.uid}
      />
      <Settings open={settingsOpen} onClose={() => setSettingsOpen(false)} />
    </Stack>
  );
};

const VolumeBox = styled(Box)(({ theme }) => ({
  position: "relative",
  margin: "8px",
  borderRadius: "0 0 4px 4px",
  transition: "background-color 0.2s",
  "&:hover": {
    backgroundColor: "#ffff",
    "& .volume-slider-box": {
      height: "120px",
      padding: "16px 0 8px 0",
      backgroundColor: "#ffff",
    },
    "& .MuiSlider-root": {
      visibility: "visible",
    },
    "& .volume-button": {
      color: theme.palette.secondary.main,
    },
  },
  "& .volume-slider-box": {
    transition: "all 0.2s",
  },
  "& .MuiSlider-root, & .MuiSlider-thumb, & .MuiSlider-track, & .MuiSlider-rail": {
    transition: "none",
  },
  "& .volume-button": {
    transition: "color 0.2s",
  },
}));

const VolumeSliderThumb = styled(SliderThumb)({
  width: "12px",
  height: "12px",
  "&:hover": {
    boxShadow: "0px 0px 0px 4px #39c5bb20",
  },
  "&:active": {
    boxShadow: "0px 0px 0px 8px #39c5bb40",
  },
});
