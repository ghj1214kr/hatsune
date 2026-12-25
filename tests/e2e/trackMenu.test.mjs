import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  App,
  deleteTrack,
  eventually,
  MUSIC_DIR,
  resetData,
  writeCover,
  writeTrack,
} from "./app.mjs";

const TRACK = path.join(MUSIC_DIR, "track-a.wav");
let app;

beforeEach(async () => {
  resetData();
  writeTrack("track-a", 60, { artist: "artist-a", album: "album-a" });
  writeTrack("album/track-b");
  writeCover(".");
  app = await App.launch();
  // 테스트가 탐색기를 열거나 사용자의 클립보드를 바꾸지 않게 한다.
  await app.fakeCommand("plugin:opener|reveal_item_in_dir", null);
  await app.invoke("set_library", { libraryPaths: [MUSIC_DIR] });
  await app.reload();
  await app.evaluate(() => {
    navigator.clipboard.writeText = async (text) => {
      window.copied = text;
    };
    navigator.clipboard.write = async ([item]) => {
      const { width, height } = await createImageBitmap(await item.getType("image/png"));
      window.copied = `${item.types} ${width}x${height}`;
    };
  });
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), ["track-b", "track-a"]);
});

afterEach(async () => {
  await app.kill();
  resetData();
});

const copied = () => app.evaluate(() => window.copied);

/** 곡 정보 창에 보이는 항목들. */
const properties = () =>
  app.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("[role=dialog] .MuiListItemButton-root")].map((row) =>
        [...row.children].slice(0, 2).map((cell) => cell.innerText),
      ),
    ),
  );

test("곡과 폴더를 탐색기에서 연다", async () => {
  await app.chooseFromMenu("track-a", "폴더에서 열기");
  await eventually(() => app.fakeCalls(), [{ paths: [TRACK] }]);
  await app.chooseFromMenu("music", "폴더에서 열기");
  await eventually(() => app.fakeCalls(), [{ paths: [TRACK] }, { paths: [MUSIC_DIR] }]);

  await app.openMenu("music");
  assert.equal((await app.menu()).includes("곡 정보 보기"), false, "폴더에는 곡 정보가 없다");
  await app.close();
});

test("곡 정보를 보고 항목을 눌러 복사한다", async () => {
  await app.chooseFromMenu("track-a", "곡 정보 보기");
  await eventually(properties, {
    제목: "track-a",
    아티스트: "artist-a",
    앨범: "album-a",
    길이: "1:00",
    형식: "WAV",
    비트레이트: "64kbps",
    샘플레이트: "8kHz",
    "비트 심도": "8비트",
    채널: "모노",
    태그: "RIFF INFO",
    "파일 크기": "468.9KB",
    경로: TRACK,
  });
  await app.evaluate(() =>
    [...document.querySelectorAll("[role=dialog] .MuiListItemButton-root")].at(-1).click(),
  );
  await eventually(copied, TRACK);
  await app.confirmDialog("닫기");
  await app.close();
});

test("파일이 없어진 곡의 정보를 보려고 하면 알린다", async () => {
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  deleteTrack("track-a");
  await app.chooseFromMenu(null, "곡 정보 보기");
  await eventually(() => app.hasText("곡 정보를 읽지 못했습니다"), true);
  await app.close();
});

test("재생 중인 곡의 커버와 정보를 복사한다", async () => {
  // 재생하는 곡이 없으면 메뉴가 열리지 않는다.
  await app.evaluate(() =>
    document
      .querySelector(".MuiAvatar-root")
      .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })),
  );
  assert.deepEqual(await app.menu(), []);

  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await eventually(
    () => app.evaluate(() => document.querySelector(".MuiAvatar-root img") !== null),
    true,
  );
  await app.chooseFromMenu(null, "커버 이미지 복사");
  await eventually(copied, "image/png 1x1");
  await app.chooseFromMenu(null, "곡 정보 복사");
  await eventually(copied, "track-a artist-a album-a");
  await eventually(() => app.hasText("클립보드에 복사했습니다."), true);

  await app.chooseFromMenu(null, "곡 정보 보기");
  await eventually(async () => (await properties()).경로, TRACK);
  await app.close();
});
