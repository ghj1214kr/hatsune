import { useEffect, useRef } from "react";
import { Button } from "@mui/material";
import { useAtom, useAtomValue } from "jotai";
import { closeSnackbar, enqueueSnackbar } from "notistack";
import { getVersion } from "@tauri-apps/api/app";
import { openUrl } from "@tauri-apps/plugin-opener";

import { dismissedVersionAtom, newVersionAtom, pipAtom } from "./store/atoms";
import { isNewerVersion } from "./utils/version";

const LATEST_RELEASE_API = "https://api.github.com/repos/ghj1214kr/hatsune/releases/latest";
const LATEST_RELEASE_PAGE = "https://github.com/ghj1214kr/hatsune/releases/latest";
const SNACKBAR_KEY = "newVersion";

export const openLatestRelease = () => {
  openUrl(LATEST_RELEASE_PAGE).catch(console.error);
};

/** 시작할 때 새 버전이 있는지 한 번 확인해 알린다. 알림을 닫으면 다음 버전까지 다시 알리지 않는다. */
export const useNewVersion = () => {
  const [newVersion, setNewVersion] = useAtom(newVersionAtom);
  const [dismissedVersion, setDismissedVersion] = useAtom(dismissedVersionAtom);
  const pip = useAtomValue(pipAtom);
  const checked = useRef(false);

  useEffect(() => {
    if (checked.current) {
      return;
    }
    checked.current = true;
    const check = async () => {
      const response = await fetch(LATEST_RELEASE_API);
      if (!response.ok) {
        throw new Error(`GitHub responded with ${response.status}`);
      }
      const { tag_name: latest }: { tag_name: string } = await response.json();
      if (isNewerVersion(latest, await getVersion())) {
        setNewVersion(latest.replace(/^v/, ""));
      }
    };
    // 인터넷에 연결되지 않아도 음악은 들을 수 있으므로 기록만 남긴다.
    check().catch(console.error);
  }, [setNewVersion]);

  useEffect(() => {
    // 작은 플레이어에서는 화면을 가리므로 원래 크기로 돌아왔을 때 보여준다.
    if (newVersion === "" || newVersion === dismissedVersion || pip) {
      return;
    }
    const dismiss = () => setDismissedVersion(newVersion);
    enqueueSnackbar(`새 버전이 나왔습니다: ${newVersion}`, {
      key: SNACKBAR_KEY,
      variant: "info",
      persist: true,
      action: (
        <>
          <Button
            color="inherit"
            onClick={() => {
              openLatestRelease();
              dismiss();
            }}
          >
            내려받기
          </Button>
          <Button color="inherit" onClick={dismiss}>
            닫기
          </Button>
        </>
      ),
    });
    return () => closeSnackbar(SNACKBAR_KEY);
  }, [dismissedVersion, newVersion, pip, setDismissedVersion]);
};
