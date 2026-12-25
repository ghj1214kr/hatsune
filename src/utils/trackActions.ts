import { enqueueSnackbar } from "notistack";
import { revealItemInDir } from "@tauri-apps/plugin-opener";

/** 탐색기에서 파일이나 폴더를 고른 상태로 연다. */
export const revealInFolder = (path: string) =>
  revealItemInDir(path).catch((error) => {
    enqueueSnackbar(`폴더를 열지 못했습니다: ${error}`, { variant: "error" });
  });

const copy = async (write: () => Promise<void>) => {
  try {
    await write();
    enqueueSnackbar("클립보드에 복사했습니다.", { variant: "success" });
  } catch (error) {
    enqueueSnackbar(`복사하지 못했습니다: ${error}`, { variant: "error" });
  }
};

export const copyText = (text: string) => copy(() => navigator.clipboard.writeText(text));

/** 클립보드에는 PNG만 넣을 수 있으므로 변환해서 복사한다. */
export const copyImage = (src: string) =>
  copy(async () => {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    canvas.getContext("2d")!.drawImage(image, 0, 0);
    const png = await canvas.convertToBlob({ type: "image/png" });
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
  });
