import { useMemo, useRef, useState } from "react";
import { Divider, InputAdornment, Stack, styled, TextField } from "@mui/material";
import { RichTreeView } from "@mui/x-tree-view/RichTreeView";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
// import { Lyrix, ActionsHandle } from "lyr-ix";
import { invoke } from "@tauri-apps/api/core";

import {
  expendedLibraryNodesAtom,
  libraryAtom,
  libraryLoadedAtom,
  pipAtom,
  playingListAtom,
  selectedLibraryNodeAtom,
} from "../../store/atoms";
import { LibraryTree } from "../../types";

import SearchIcon from "@mui/icons-material/Search";
import ClearIcon from "@mui/icons-material/Clear";
import AddIcon from "@mui/icons-material/Add";
import RemoveIcon from "@mui/icons-material/Remove";
import MusicNoteIcon from "@mui/icons-material/MusicNote";
import { selectLibraryNodeAtom } from "../../store/actions";
import { dragSource } from "../DragLayer";
import { Loading } from "../Loading";
import { CustomOverlayScrollbars } from "../../utils/theme";
import { TrackMenu, TrackMenuTarget } from "../playlist/TrackMenu";
import { Lyric } from "./lyric";

// 검색 결과를 모두 펼쳤을 때 트리에 나타나는 항목이 이보다 많으면 느려지므로 펼치지 않는다.
const MAX_EXPANDED_SEARCH_ROWS = 1000;

const matchesSearch = (node: LibraryTree, text: string) =>
  node.meta.toLowerCase().includes(text.toLowerCase());

const libraryFilter = (library: LibraryTree[], text: string): LibraryTree[] => {
  const getNodes = (result: LibraryTree[], object: LibraryTree): LibraryTree[] => {
    if (matchesSearch(object, text)) {
      result.push(object);
      return result;
    }
    if (Array.isArray(object.children)) {
      const children = object.children.reduce(getNodes, []);
      if (children.length > 0) {
        result.push({ ...object, children });
      }
    }
    return result;
  };

  return library.reduce(getNodes, []);
};

// 검색된 항목의 위치가 보이도록 펼칠 상위 폴더들. 검색된 폴더 자체는 펼치지 않는다.
const foldersToExpand = (filteredLibrary: LibraryTree[], text: string): string[] => {
  const folders: string[] = [];
  let rows = 0;
  const visit = (node: LibraryTree) => {
    rows += 1;
    if (!matchesSearch(node, text)) {
      folders.push(node.path);
      node.children.forEach(visit);
    }
  };
  filteredLibrary.forEach(visit);

  return rows > MAX_EXPANDED_SEARCH_ROWS ? [] : folders;
};

const isFolder = (nodes: LibraryTree[], path: string): boolean =>
  nodes.some((node) =>
    node.path === path ? node.children.length > 0 : isFolder(node.children, path),
  );

type Props = {
  collapsedLayout: boolean;
};

export const Library: React.FC<Props> = (props: Props) => {
  const pip = useAtomValue(pipAtom);

  const setPlayingList = useSetAtom(playingListAtom);
  const libraryLoaded = useAtomValue(libraryLoadedAtom);

  const searchTextFieldRef = useRef<HTMLInputElement | null>(null);
  const [searchString, setSearchString] = useState("");

  const library = useAtomValue(libraryAtom);
  // 검색 중에 펼친 폴더는 따로 관리해서, 검색을 지우면 원래 상태로 돌아가게 한다.
  const [searchExpandedNodes, setSearchExpandedNodes] = useState<string[]>([]);
  const searching = searchString.length > 0;
  const visibleLibrary = useMemo(
    () => (searching ? libraryFilter(library, searchString) : library),
    [library, searching, searchString],
  );
  const [expendedLibraryNodes, setExpendedLibraryNodes] = useAtom(expendedLibraryNodesAtom);
  const selectedLibraryNode = useAtomValue(selectedLibraryNodeAtom);
  const selectLibraryNode = useSetAtom(selectLibraryNodeAtom);
  const [menuTarget, setMenuTarget] = useState<TrackMenuTarget | null>(null);
  // const clickedNodes = useRef<string[]>([]);

  const convertToTreeItems = (nodes: LibraryTree[]): any[] => {
    return nodes.map((node) => ({
      id: node.path,
      label: node.text,
      children: node.children.length > 0 ? convertToTreeItems(node.children) : undefined,
    }));
  };

  return (
    <Stack
      direction={"column"}
      sx={{
        order: props.collapsedLayout ? 2 : 1,
        position: "relative",
        display: pip ? "none" : "flex",
        flex: 1,
        minWidth: 0,
        width: props.collapsedLayout ? "calc(50vw - 12px)" : "100%",
        height: props.collapsedLayout ? "calc(50vh - 12px)" : "auto",
      }}
    >
      {!libraryLoaded && <Loading />}
      <SearchTextField
        inputRef={searchTextFieldRef}
        color={"primary"}
        variant={"standard"}
        slotProps={{
          input: {
            startAdornment: (
              <InputAdornment position={"start"}>
                <SearchIcon fontSize={"small"} color={"primary"} />
              </InputAdornment>
            ),
            endAdornment: (
              <ClearInputAdornment position={"end"}>
                <ClearIcon fontSize={"small"} color={"primary"} />
              </ClearInputAdornment>
            ),
          },
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            const text = searchTextFieldRef.current?.value ?? "";
            setSearchString(text);
            setSearchExpandedNodes(
              text.length > 0 ? foldersToExpand(libraryFilter(library, text), text) : [],
            );
          }
        }}
      />
      <Divider />
      <CustomOverlayScrollbars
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
      >
        <CustomRichTreeView
          slots={{
            expandIcon: AddIcon,
            collapseIcon: RemoveIcon,
            endIcon: MusicNoteIcon,
          }}
          items={convertToTreeItems(visibleLibrary)}
          slotProps={{
            item: ({ itemId, label }) => ({
              ...dragSource("node", itemId, label),
              slotProps: {
                iconContainer: {
                  onClick: (event) => {
                    event.stopPropagation();
                  },
                },
              },
              onDoubleClick: async (event) => {
                event.stopPropagation();
                setPlayingList(
                  "library",
                  await invoke("get_selected_library", {
                    path: selectedLibraryNode,
                  }),
                  0,
                );
                // clickedNodes.current = clickedNodes.current.filter(
                //   (clickedNode) => clickedNode !== selectedLibraryNode
                // );
              },
              onContextMenu: (event) => {
                // 상위 폴더의 메뉴까지 열리지 않도록 막는다. document까지 전달되지 않으므로
                // WebView의 기본 메뉴도 여기서 막아야 한다.
                event.stopPropagation();
                event.preventDefault();
                setMenuTarget({
                  path: itemId,
                  isFolder: isFolder(library, itemId),
                  position: { left: event.clientX, top: event.clientY },
                });
              },
            }),
          }}
          expandedItems={searching ? searchExpandedNodes : expendedLibraryNodes}
          selectedItems={selectedLibraryNode}
          expansionTrigger={"iconContainer"}
          onExpandedItemsChange={(_event: React.SyntheticEvent | null, nodeIds: string[]) => {
            if (searching) {
              setSearchExpandedNodes(nodeIds);
              return;
            }
            const removedNode = expendedLibraryNodes.filter(
              (expandednode) => !nodeIds.includes(expandednode),
            )[0];
            let newExpandedNodes: string[] = [];
            if (removedNode !== undefined) {
              newExpandedNodes = expendedLibraryNodes.filter(
                (expandedNode) => !expandedNode.includes(removedNode),
              );
            } else {
              newExpandedNodes = [
                nodeIds[0],
                ...expendedLibraryNodes.filter((expandedNode) => nodeIds[0].includes(expandedNode)),
              ];
            }
            newExpandedNodes = Array.from(new Set(newExpandedNodes));
            setExpendedLibraryNodes(newExpandedNodes);
          }}
          onSelectedItemsChange={(
            _event: React.SyntheticEvent | null,
            itemId: string | string[] | null,
          ) => {
            if (!itemId || Array.isArray(itemId)) {
              return;
            }
            // if (!clickedNodes.current.includes(itemId)) {
            // clickedNodes.current = [itemId];
            selectLibraryNode(itemId);
            // setTimeout(() => {
            //   clickedNodes.current = clickedNodes.current.filter(
            //     (clickedNode) => clickedNode !== itemId
            //   );
            // }, 500);
            // } else {
            // setPlayingNode(itemId);
            // setPlayingList(
            //   "library",
            //   await invoke("get_selected_library", {
            //     path: itemId,
            //   }),
            //   0
            // );
            // clickedNodes.current = clickedNodes.current.filter(
            //   (clickedNode) => clickedNode !== itemId
            // );
            // }
          }}
        />
      </CustomOverlayScrollbars>
      <TrackMenu target={menuTarget} onClose={() => setMenuTarget(null)} />
      <Lyric collapsedLayout={props.collapsedLayout} />
    </Stack>
  );
};

const SearchTextField = styled(TextField)(({ theme }) => ({
  padding: "6px",
  caretColor: theme.palette.primary.main,
  "& .MuiInputBase-input": {
    fontSize: "14px",
    color: theme.palette.primary.main,
  },
  "& .MuiInputBase-root:before": {
    display: "none",
  },
  "& .MuiInputBase-root:after": {
    display: "none",
  },
}));

const ClearInputAdornment = styled(InputAdornment)(() => ({
  cursor: "pointer",
}));

const CustomRichTreeView = styled(RichTreeView)(({ theme }) => ({
  "& .MuiTreeItem-root": {
    color: theme.palette.primary.main,
    paddingLeft: "8px",
  },
  "& .MuiTreeItem-content": {
    minWidth: 0,
    padding: 0,
    "&:hover": {
      backgroundColor: "rgba(255, 255, 255, 0.05)",
    },
    "&[data-focused]": {
      backgroundColor: "rgba(255, 255, 255, 0.1)",
    },
    "&[data-selected], &[data-selected]:hover": {
      backgroundColor: "rgba(255, 255, 255, 0.2)",
    },
  },
  "& .MuiTreeItem-content .MuiTreeItem-iconContainer": {
    margin: 0,
    width: "24px",
    height: "24px",
    flexDirection: "column",
    alignItems: "center",
  },
  "& .MuiTreeItem-content .MuiTreeItem-label": {
    minWidth: 0,
    paddingTop: "2px",
    paddingBottom: "2px",
    fontSize: "14px",
    paddingLeft: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
}));
