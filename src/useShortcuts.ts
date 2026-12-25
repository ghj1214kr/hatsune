import { useCallback, useEffect, useRef } from "react";
import { useAtomCallback } from "jotai/utils";

import { audio, loopAtom, mutedAtom, playingAtom, positionAtom, shuffleAtom } from "./store/atoms";
import { changeVolumeAtom, toNextTrackAtom, toPreviousTrackAtom } from "./store/actions";
import { getPlayingTrackAtom } from "./store/getters";

const SEEK_STEP = 5;
const VOLUME_STEP = 0.05;

const SHORTCUTS = [
  "Space",
  "Enter",
  "NumpadEnter",
  "KeyL",
  "KeyS",
  "KeyM",
  "Comma",
  "Period",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
];

/** 포커스된 요소가 직접 처리해야 하는 키인지. */
const isHandledByFocused = (target: Element, code: string, tabbing: boolean) => {
  if (target.closest("input:not([type=range]), textarea, [contenteditable]")) {
    return true;
  }
  const isEnter = code === "Enter" || code === "NumpadEnter";
  // 마우스로 누른 뒤에도 포커스가 남으므로, Space는 Tab 키로 옮겨 다닐 때만 양보한다.
  if (target.closest("[role=tree]")) {
    return isEnter || code.startsWith("Arrow") || (tabbing && code === "Space");
  }
  if (tabbing && target.closest("button")) {
    return isEnter || code === "Space" || (target.role === "tab" && code.startsWith("Arrow"));
  }
  return false;
};

/** 창 어디서나 쓰는 키보드 단축키. */
export const useShortcuts = () => {
  const tabbing = useRef(false);

  const run = useAtomCallback(
    useCallback((get, set, code: string) => {
      const seek = (offset: number) => {
        const { path, duration } = get(getPlayingTrackAtom);
        if (path.length > 0) {
          const position = Math.round(audio.currentTime) + offset;
          set(positionAtom, {
            newPosition: Math.max(0, Math.min(position, duration)),
            mode: "seeked",
          });
        }
      };
      switch (code) {
        case "Space":
        case "Enter":
        case "NumpadEnter":
          set(playingAtom, !get(playingAtom));
          break;
        case "KeyL":
          set(loopAtom, !get(loopAtom));
          break;
        case "KeyS":
          set(shuffleAtom, !get(shuffleAtom));
          break;
        case "KeyM":
          set(mutedAtom, !get(mutedAtom));
          break;
        case "Comma":
          set(toPreviousTrackAtom);
          break;
        case "Period":
          set(toNextTrackAtom);
          break;
        case "ArrowLeft":
          seek(-SEEK_STEP);
          break;
        case "ArrowRight":
          seek(SEEK_STEP);
          break;
        case "ArrowUp":
          set(changeVolumeAtom, VOLUME_STEP);
          break;
        case "ArrowDown":
          set(changeVolumeAtom, -VOLUME_STEP);
          break;
      }
    }, []),
  );

  useEffect(() => {
    const controller = new AbortController();
    // 버튼이나 탭이 먼저 반응하지 않도록 캡처 단계에서 처리한다.
    const options = { capture: true, signal: controller.signal };

    window.addEventListener("pointerdown", () => (tabbing.current = false), options);
    window.addEventListener(
      "keydown",
      (event) => {
        // 한글 입력 상태나 자판 배열에 따라 key가 달라지므로 자판의 위치인 code로 구분한다.
        const { code } = event;
        if (code === "Tab") {
          tabbing.current = true;
          return;
        }
        if (
          !SHORTCUTS.includes(code) ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          // 메뉴나 대화상자가 열려 있다.
          document.querySelector(".MuiModal-root") ||
          isHandledByFocused(event.target as Element, code, tabbing.current)
        ) {
          return;
        }
        event.preventDefault();
        event.stopPropagation();
        // 누르고 있으면 재생 위치와 볼륨만 계속 바뀌고, 나머지는 한 번만 실행된다.
        if (!event.repeat || code.startsWith("Arrow")) {
          run(code);
        }
      },
      options,
    );
    return () => controller.abort();
  }, [run]);
};
