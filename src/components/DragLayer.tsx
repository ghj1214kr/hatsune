import { useEffect, useState } from "react";
import { Box, GlobalStyles } from "@mui/material";
import { useSetAtom, useStore } from "jotai";

import { movePlaylistAtom, movePlaylistTrackAtom } from "../store/actions";
import { selectedPlaylistAtom } from "../store/atoms";
import { showPlaylistError, useAddToPlaylist } from "./playlist/useAddToPlaylist";

type DragSource = {
  /** 라이브러리 트리의 항목, 곡 목록의 곡, 플레이리스트 탭. */
  type: "node" | "track" | "tab";
  /** 경로 또는 플레이리스트의 uid. */
  id: string;
  label: string;
};

/** 끌 수 있는 요소에 붙일 속성. */
export const dragSource = (type: DragSource["type"], id: string, label: string) => ({
  "data-drag-type": type,
  "data-drag-id": id,
  "data-drag-label": label,
});

/** 놓을 수 있는 영역에 붙일 속성. 끄는 동안 가장자리에 가까이 가면 스크롤된다. */
export const dropArea = (area: "tabs" | "tracks") => ({ "data-drop-area": area });

type Mark = { left: number; top: number; width: number; height: number };
type DropTarget = {
  /** 놓일 자리를 알려주는 선 또는 상자. */
  mark: Mark;
  line: boolean;
} & (
  | { action: "add"; uid: string }
  /** 순서를 바꾼다. `before`가 null이면 맨 뒤로 옮긴다. */
  | { action: "move"; before: string | null }
);

const DRAG_THRESHOLD = 5;
const SCROLL_EDGE = 40;
const SCROLL_INTERVAL = 16;
const LINE_WIDTH = 2;

const readSource = (element: Element | null | undefined): DragSource | null => {
  const source = element?.closest<HTMLElement>("[data-drag-type]");
  if (!source) {
    return null;
  }
  const { dragType, dragId, dragLabel } = source.dataset;
  return { type: dragType as DragSource["type"], id: dragId!, label: dragLabel! };
};

/** 순서대로 나열된 `ids`에서 `id`를 `index` 앞으로 옮길 때의 `before`. 자리가 그대로면 undefined. */
const beforeId = (ids: string[], id: string, index: number) => {
  const current = ids.indexOf(id);
  return index === current || index === current + 1 ? undefined : (ids[index] ?? null);
};

/** 가장자리 `SCROLL_EDGE` 안에서 가장자리에 가까울수록 빨라지는 속도. */
const scrollSpeed = (position: number, start: number, end: number) => {
  const speed = (distance: number) => Math.max(0, SCROLL_EDGE - distance) / 3;
  return speed(end - position) - speed(position - start);
};

const scrollArea = (area: Element, x: number, y: number) => {
  const { left, top, right, bottom } = area.getBoundingClientRect();
  if (area.matches("[data-drop-area=tabs]")) {
    area.querySelector(".MuiTabs-scroller")?.scrollBy(scrollSpeed(x, left, right), 0);
  } else {
    // OverlayScrollbars가 만든 스크롤 요소.
    area
      .querySelector("[data-overlayscrollbars-contents]")
      ?.scrollBy(0, scrollSpeed(y, top, bottom));
  }
};

/**
 * 트리의 항목, 곡, 탭을 끌어다 놓게 한다.
 *
 * Tauri가 창의 파일 끌어놓기를 처리해서 Windows에서는 HTML5 드래그를 쓸 수 없으므로 포인터 이벤트로
 * 구현한다. 끄는 동안 목록을 다시 그리지 않도록, 놓일 자리는 목록 위에 겹쳐 표시한다.
 */
export const DragLayer: React.FC = () => {
  const store = useStore();
  const addToPlaylist = useAddToPlaylist();
  const movePlaylist = useSetAtom(movePlaylistAtom);
  const movePlaylistTrack = useSetAtom(movePlaylistTrackAtom);

  const [drag, setDrag] = useState<{
    label: string;
    x: number;
    y: number;
    target: DropTarget | null;
  } | null>(null);

  useEffect(() => {
    const findTabTarget = (source: DragSource, area: Element, x: number, y: number) => {
      const tabs = [...area.querySelectorAll("[data-drag-type=tab]")];
      const bounds = area.getBoundingClientRect();
      if (source.type !== "tab") {
        const tab = document.elementFromPoint(x, y)?.closest("[data-drag-type=tab]");
        const uid = readSource(tab)?.id;
        const isOwnTab = source.type === "track" && uid === store.get(selectedPlaylistAtom).uid;
        if (!tab || !uid || isOwnTab) {
          return null;
        }
        return { action: "add", uid, mark: tab.getBoundingClientRect(), line: false } as const;
      }

      const rects = tabs.map((tab) => tab.getBoundingClientRect());
      const found = rects.findIndex(({ left, width }) => x < left + width / 2);
      const index = found === -1 ? tabs.length : found;
      const before = beforeId(
        tabs.map((tab) => readSource(tab)!.id),
        source.id,
        index,
      );
      if (before === undefined) {
        return null;
      }
      const edge = index < rects.length ? rects[index].left : rects[index - 1].right;
      const left = Math.min(Math.max(edge, bounds.left), bounds.right) - LINE_WIDTH / 2;
      const mark = { left, top: bounds.top, width: LINE_WIDTH, height: bounds.height };
      return { action: "move", before, mark, line: true } as const;
    };

    const findTrackTarget = (source: DragSource, area: Element, y: number) => {
      const { uid, trackList } = store.get(selectedPlaylistAtom);
      if (uid === "library" || source.type === "tab") {
        return null;
      }
      const bounds = area.getBoundingClientRect();
      if (source.type === "node") {
        return { action: "add", uid, mark: bounds, line: false } as const;
      }

      const rowAt = (y: number) =>
        document
          .elementFromPoint(bounds.left + bounds.width / 2, y)
          ?.closest("[data-drag-type=track]");
      const rows = area.querySelectorAll("[data-drag-type=track]");
      // 마지막 곡 아래의 빈 곳에 놓으면 맨 뒤로 옮긴다.
      const row = rowAt(y) ?? rows[rows.length - 1];
      const rect = row.getBoundingClientRect();
      const after = y > rect.top + rect.height / 2;
      const paths = trackList.map((track) => track.path);
      const index = paths.indexOf(readSource(row)!.id) + (after ? 1 : 0);
      const before = beforeId(paths, source.id, index);
      if (before === undefined) {
        return null;
      }
      const edge = after ? rect.bottom : rect.top;
      const top = Math.min(Math.max(edge, bounds.top), bounds.bottom) - LINE_WIDTH / 2;
      const mark = { left: bounds.left, top, width: bounds.width, height: LINE_WIDTH };
      return { action: "move", before, mark, line: true } as const;
    };

    const findTarget = (source: DragSource, x: number, y: number): DropTarget | null => {
      const area = document.elementFromPoint(x, y)?.closest("[data-drop-area]");
      if (!area) {
        return null;
      }
      return area.matches("[data-drop-area=tabs]")
        ? findTabTarget(source, area, x, y)
        : findTrackTarget(source, area, y);
    };

    const drop = async (source: DragSource, target: DropTarget) => {
      if (target.action === "add") {
        await addToPlaylist(target.uid, source.id);
      } else if (source.type === "tab") {
        await movePlaylist(source.id, target.before);
      } else {
        await movePlaylistTrack(store.get(selectedPlaylistAtom).uid, source.id, target.before);
      }
    };

    let cancelDrag: (() => void) | undefined;

    const onPointerDown = (down: PointerEvent) => {
      cancelDrag?.();
      const source = readSource(down.target as Element);
      if (!source || down.button !== 0 || down.pointerType === "touch") {
        return;
      }
      let { clientX: x, clientY: y } = down;
      let timer: number | undefined;
      const listeners = new AbortController();

      const update = () => setDrag({ label: source.label, x, y, target: findTarget(source, x, y) });
      const finish = () => {
        listeners.abort();
        clearInterval(timer);
        cancelDrag = undefined;
        setDrag(null);
      };
      cancelDrag = finish;

      const onPointerMove = (event: PointerEvent) => {
        if (event.buttons === 0) {
          finish();
          return;
        }
        ({ clientX: x, clientY: y } = event);
        if (timer === undefined) {
          if (Math.hypot(x - down.clientX, y - down.clientY) < DRAG_THRESHOLD) {
            return;
          }
          timer = window.setInterval(() => {
            const area = document.elementFromPoint(x, y)?.closest("[data-drop-area]");
            if (area) {
              scrollArea(area, x, y);
              update();
            }
          }, SCROLL_INTERVAL);
        }
        update();
      };
      const onPointerUp = (event: PointerEvent) => {
        const dragging = timer !== undefined;
        const target = dragging ? findTarget(source, event.clientX, event.clientY) : null;
        finish();
        if (dragging) {
          // 끌었다가 놓은 것을 클릭으로 처리하지 않게 한다. 클릭은 놓은 직후 바로 발생한다.
          const ignoreClick = (click: MouseEvent) => click.stopPropagation();
          window.addEventListener("click", ignoreClick, { capture: true });
          setTimeout(() => window.removeEventListener("click", ignoreClick, { capture: true }), 0);
        }
        if (target) {
          drop(source, target).catch(showPlaylistError);
        }
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          finish();
        }
      };

      const { signal } = listeners;
      window.addEventListener("pointermove", onPointerMove, { signal });
      window.addEventListener("pointerup", onPointerUp, { signal });
      window.addEventListener("pointercancel", finish, { signal });
      window.addEventListener("blur", finish, { signal });
      window.addEventListener("keydown", onKeyDown, { signal });
    };

    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      cancelDrag?.();
    };
  }, [addToPlaylist, movePlaylist, movePlaylistTrack, store]);

  if (!drag) {
    return null;
  }
  const { label, x, y, target } = drag;
  return (
    <Box data-drag-layer sx={{ position: "fixed", inset: 0, zIndex: 1500, pointerEvents: "none" }}>
      <GlobalStyles styles={{ "*": { cursor: "grabbing !important" } }} />
      {target && (
        <Box
          data-drop-mark
          style={{
            left: target.mark.left,
            top: target.mark.top,
            width: target.mark.width,
            height: target.mark.height,
          }}
          sx={{
            position: "absolute",
            backgroundColor: target.line ? "secondary.main" : "#39c5bb40",
            outline: target.line ? "none" : "2px solid #39c5bb",
            outlineOffset: "-2px",
          }}
        />
      )}
      <Box
        style={{ transform: `translate(${x + 12}px, ${y + 12}px)` }}
        sx={{
          position: "absolute",
          maxWidth: "240px",
          padding: "4px 10px",
          borderRadius: "4px",
          backgroundColor: "#fff",
          color: "#000",
          fontSize: "13px",
          overflow: "hidden",
          textOverflow: "ellipsis",
          whiteSpace: "nowrap",
          boxShadow: 3,
        }}
      >
        {label}
      </Box>
    </Box>
  );
};
