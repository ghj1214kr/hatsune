import { useCallback, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { audio, coverArtAtom, playingAtom } from "./store/atoms";
import { toNextTrackAtom, toPreviousTrackAtom } from "./store/actions";
import { getPlayingTrackAtom } from "./store/getters";

/** 백엔드의 MediaAction. */
type MediaAction = {
  type: "play" | "pause" | "stop" | "previous" | "next" | "seek";
  position?: number;
};

const TRACK_CHANGE_DELAY = 100;
const POSITION_UPDATE_INTERVAL = 5000;

// WebView2는 앱 이름을 제대로 표시하지 못하므로 Windows에서는 백엔드가 미디어 컨트롤을 등록한다.
const isWindows = navigator.userAgent.includes("Windows");

// 명령은 동시에 처리될 수 있으므로, 부른 순서대로 반영되도록 하나씩 보낸다.
let lastCommand: Promise<void> = Promise.resolve();
const send = (command: string, args: Record<string, unknown>) => {
  lastCommand = lastCommand.then(() => invoke<void>(command, args)).catch(console.error);
};

const sendState = () => {
  send("set_media_state", {
    state: {
      playing: !audio.paused && !audio.error,
      position: audio.currentTime,
      duration: Number.isFinite(audio.duration) ? audio.duration : 0,
    },
  });
};

/** 운영체제의 미디어 컨트롤에 재생 중인 곡을 표시하고, 컨트롤과 미디어 키의 조작을 처리한다. */
export const useMediaControls = () => {
  const playingTrack = useAtomValue(getPlayingTrackAtom);
  const coverArt = useAtomValue(coverArtAtom);
  const setPlaying = useSetAtom(playingAtom);
  const toPreviousTrack = useSetAtom(toPreviousTrackAtom);
  const toNextTrack = useSetAtom(toNextTrackAtom);
  const lastTrackChange = useRef(-Infinity);

  const handleAction = useCallback(
    ({ type, position }: MediaAction) => {
      switch (type) {
        case "play":
          setPlaying(true);
          break;
        case "pause":
          setPlaying(false);
          break;
        case "stop":
          setPlaying(false);
          audio.currentTime = 0;
          break;
        case "seek":
          audio.currentTime = position ?? 0;
          break;
        case "previous":
        case "next":
          // 키 하나가 여러 번 전달될 때가 있다.
          if (performance.now() - lastTrackChange.current >= TRACK_CHANGE_DELAY) {
            lastTrackChange.current = performance.now();
            (type === "previous" ? toPreviousTrack : toNextTrack)();
          }
          break;
      }
    },
    [setPlaying, toNextTrack, toPreviousTrack],
  );

  useEffect(() => {
    if (isWindows) {
      const unlisten = listen<MediaAction>("media_action", ({ payload }) => handleAction(payload));
      return () => {
        unlisten.then((stop) => stop());
      };
    }
    const { mediaSession } = navigator;
    mediaSession.setActionHandler("previoustrack", () => handleAction({ type: "previous" }));
    mediaSession.setActionHandler("nexttrack", () => handleAction({ type: "next" }));
    mediaSession.setActionHandler("stop", () => handleAction({ type: "stop" }));
    mediaSession.setActionHandler("seekto", ({ seekTime }) =>
      handleAction({ type: "seek", position: seekTime }),
    );
  }, [handleAction]);

  // Windows에서는 백엔드가 커버를 읽으므로 곡이 바뀔 때만 보내면 된다.
  useEffect(() => {
    if (isWindows) {
      const { path, title, artist, album } = playingTrack;
      send("set_media_track", { track: path.length > 0 ? { path, title, artist, album } : null });
    }
  }, [playingTrack]);

  useEffect(() => {
    if (!isWindows) {
      const { path, title, artist, album } = playingTrack;
      const artwork = coverArt.length > 0 ? [{ src: coverArt }] : [];
      navigator.mediaSession.metadata =
        path.length > 0 ? new MediaMetadata({ title, artist, album, artwork }) : null;
    }
  }, [coverArt, playingTrack]);

  useEffect(() => {
    if (!isWindows) {
      return;
    }
    const events = ["playing", "pause", "seeked", "durationchange", "error"];
    events.forEach((event) => audio.addEventListener(event, sendState));
    // Windows가 재생 위치를 짐작해 움직이므로 가끔만 맞춰 주면 된다.
    const timer = setInterval(() => {
      if (!audio.paused) {
        sendState();
      }
    }, POSITION_UPDATE_INTERVAL);
    return () => {
      events.forEach((event) => audio.removeEventListener(event, sendState));
      clearInterval(timer);
    };
  }, []);
};
