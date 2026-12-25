import { useCallback, useState } from "react";
import { MenuItem } from "@mui/material";
import { useAtomValue } from "jotai";

import { coverArtAtom } from "../../store/atoms";
import { getPlayingTrackAtom } from "../../store/getters";
import { copyImage, copyText, revealInFolder } from "../../utils/trackActions";
import { ContextMenu, MenuPosition } from "../ContextMenu";
import { TrackPropertiesDialog } from "../TrackPropertiesDialog";

type Props = {
  position: MenuPosition | null;
  onClose: () => void;
};

/** 재생 중인 곡의 커버나 제목을 오른쪽 클릭했을 때의 메뉴. */
export const PlayingTrackMenu: React.FC<Props> = ({ position, onClose }: Props) => {
  const { path, title, artist, album } = useAtomValue(getPlayingTrackAtom);
  const coverArt = useAtomValue(coverArtAtom);
  const [propertiesPath, setPropertiesPath] = useState<string | null>(null);
  const closeProperties = useCallback(() => setPropertiesPath(null), []);

  const run = (action: () => void) => () => {
    onClose();
    action();
  };

  return (
    <>
      <ContextMenu position={path.length > 0 ? position : null} onClose={onClose}>
        <MenuItem disabled={coverArt.length === 0} onClick={run(() => copyImage(coverArt))}>
          커버 이미지 복사
        </MenuItem>
        <MenuItem onClick={run(() => copyText([title, artist, album].filter(Boolean).join(" ")))}>
          곡 정보 복사
        </MenuItem>
        <MenuItem onClick={run(() => revealInFolder(path))}>폴더에서 열기</MenuItem>
        <MenuItem onClick={run(() => setPropertiesPath(path))}>곡 정보 보기</MenuItem>
      </ContextMenu>
      <TrackPropertiesDialog path={propertiesPath} onClose={closeProperties} />
    </>
  );
};
