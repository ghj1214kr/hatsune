import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, deleteTrack, eventually, resetData, writeCover, writeTrack } from "./app.mjs";

let app;

beforeEach(async () => {
  resetData();
  writeTrack("album/track-a", 60, { artist: "가수", album: "앨범" });
  ["album/track-b", "track-c", "track-d"].forEach((track) => writeTrack(track));
  writeCover("album");
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), ["track-a", "track-b", "track-c", "track-d"]);
});

afterEach(async () => {
  await app.kill();
  resetData();
});

const titleAndCover = async () => {
  const session = await app.mediaSession();
  return session && [session.title, session.cover];
};

test("Windows의 미디어 컨트롤에 앱의 이름으로 재생 중인 곡이 표시된다", async () => {
  // 앱 ID로 찾으므로, WebView2의 이름으로 등록되면 null이 된다.
  assert.equal(await app.mediaSession(), null);
  await app.playTrack("track-a");
  await eventually(
    async () => {
      const { position, ...session } = await app.mediaSession();
      return { ...session, moved: position > 0 };
    },
    {
      title: "track-a",
      artist: "가수",
      album: "앨범",
      cover: true,
      playing: true,
      duration: 60,
      moved: true,
    },
  );
  await app.playTrack("track-d");
  await eventually(titleAndCover, ["track-d", false]);

  // 재생할 수 없는 곡에 이전 곡의 커버가 남지 않는다.
  await app.playTrack("track-b");
  await eventually(titleAndCover, ["track-b", true]);
  deleteTrack("track-c");
  await app.playTrack("track-c");
  await eventually(titleAndCover, ["track-c", false]);
  await eventually(async () => (await app.mediaSession()).playing, false);
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  await app.close();

  app = await App.launch();
  await eventually(titleAndCover, ["track-b", true]);
  await eventually(async () => (await app.mediaSession()).playing, false);
  await app.close();
});

test("미디어 컨트롤로 재생을 조작한다", async () => {
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.mediaSession("next");
  await app.expectPlaying("track-b");
  await app.mediaSession("previous");
  await app.expectPlaying("track-a");
  await app.mediaSession("pause");
  await eventually(() => app.isPlaying(), false);
  await app.mediaSession("seek", 30);
  await eventually(async () => (await app.audio()).currentTime, 30);
  await eventually(async () => (await app.mediaSession()).position, 30);
  await app.mediaSession("play");
  await app.expectPlaying("track-a");
  await app.close();
});

test("재생하던 플레이리스트를 삭제하면 미디어 컨트롤에서도 사라진다", async () => {
  await app.createPlaylist("목록");
  await app.chooseFromMenu("music", "목록");
  await eventually(async () => (await app.tracks()).length, 4);
  await app.playTrack("track-a");
  await eventually(titleAndCover, ["track-a", true]);
  await app.chooseFromMenu("목록", "삭제…");
  await app.confirmDialog("삭제");
  await eventually(() => app.mediaSession(), null);
  await app.close();
});
