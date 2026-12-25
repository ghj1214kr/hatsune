import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, deleteTrack, eventually, resetData, sleep, writeTrack } from "./app.mjs";

let app;

beforeEach(async () => {
  resetData();
  ["album/track-a", "album/track-b", "track-c", "track-d"].forEach((track) => writeTrack(track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.toggleFolder("music");
  await eventually(() => app.tree(), ["music", "album", "track-c.wav", "track-d.wav"]);
});

afterEach(async () => {
  await app.kill();
  resetData();
});

/** `folder`의 곡이 든 플레이리스트를 만들어 연다. */
const createPlaylistFrom = async (name, folder, tracks) => {
  await app.createPlaylist(name);
  await app.chooseFromMenu(folder, name);
  await eventually(() => app.tracks(), tracks);
};

test("플레이리스트를 만들고, 이름을 바꾸고, 삭제한 결과가 다시 켜도 남는다", async () => {
  await app.createPlaylist("둘");
  await app.createPlaylist("하나");
  await eventually(() => app.tabs(), ["라이브러리", "둘", "[하나]"]);

  await app.click("add");
  for (const name of ["  ", " 둘 ", "라이브러리"]) {
    await app.typeName(name);
    await eventually(
      () => app.evaluate(() => document.querySelector("[role=dialog] [type=submit]").disabled),
      true,
      `이름으로 쓸 수 없어야 한다: "${name}"`,
    );
  }
  await app.confirmDialog("취소");

  await app.chooseFromMenu("둘", "이름 변경…");
  await app.typeName("둘째");
  await app.confirmDialog("변경");
  await eventually(() => app.tabs(), ["라이브러리", "둘째", "[하나]"]);

  await app.chooseFromMenu("하나", "삭제…");
  await app.confirmDialog("취소");
  await eventually(() => app.tabs(), ["라이브러리", "둘째", "[하나]"]);
  await app.chooseFromMenu("하나", "삭제…");
  await app.confirmDialog("삭제");
  await eventually(() => app.tabs(), ["라이브러리", "[둘째]"]);
  await app.close();

  app = await App.launch();
  await eventually(() => app.tabs(), ["라이브러리", "[둘째]"]);
  await app.close();
});

test("폴더와 곡을 중복 없이 넣고 뺀 결과가 다시 켜도 남는다", async () => {
  await createPlaylistFrom("목록", "track-d.wav", ["track-d"]);
  await app.chooseFromMenu("music", "목록");
  await eventually(() => app.tracks(), ["track-d", "track-a", "track-b", "track-c"]);
  await eventually(() => app.hasText("‘목록’ 플레이리스트에 3곡을 추가했습니다."), true);
  await app.chooseFromMenu("album", "목록");
  await eventually(() => app.hasText("‘목록’ 플레이리스트에 이미 있는 곡입니다."), true);

  await app.chooseFromMenu("track-a", "이 플레이리스트에서 빼기");
  await eventually(() => app.tracks(), ["track-d", "track-b", "track-c"]);

  // 곡 목록에서 새 플레이리스트를 만들며 넣는다. 보고 있던 탭은 바뀌지 않는다.
  await app.chooseFromMenu("track-c", "새 플레이리스트…");
  await app.typeName("새 목록");
  await app.confirmDialog("추가");
  await eventually(() => app.tabs(), ["라이브러리", "[목록]", "새 목록"]);
  await app.selectTab("새 목록");
  await eventually(() => app.tracks(), ["track-c"]);
  await app.close();

  app = await App.launch();
  await eventually(() => app.tracks(), ["track-c"]);
  await app.selectTab("목록");
  await eventually(() => app.tracks(), ["track-d", "track-b", "track-c"]);
  await app.close();
});

test("플레이리스트를 보다가 트리의 항목을 누르면 라이브러리로 돌아온다", async () => {
  await app.selectFolder("album");
  await eventually(() => app.tracks(), ["track-a", "track-b"]);
  await createPlaylistFrom("목록", "track-d.wav", ["track-d"]);
  await app.selectFolder("album");
  await eventually(() => app.tabs(), ["[라이브러리]", "목록"]);
  await eventually(() => app.tracks(), ["track-a", "track-b"]);
  await app.close();
});

test("재생 중에 넣고 뺀 곡이 재생 순서에 바로 반영된다", async () => {
  await createPlaylistFrom("목록", "album", ["track-a", "track-b"]);
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  await app.skipToEnd();
  await app.expectPlaying("track-a");

  await app.chooseFromMenu("track-d.wav", "목록");
  await app.chooseFromMenu("track-b", "이 플레이리스트에서 빼기");
  await eventually(() => app.tracks(), ["track-a", "track-d"]);
  await app.expectPlaying("track-a");
  await app.click("next");
  await app.expectPlaying("track-d");

  // 재생 중인 곡을 빼도 끝까지 재생하고 다음 곡으로 넘어간다.
  await app.chooseFromMenu("track-c.wav", "목록");
  const { currentTime } = await app.audio();
  await app.chooseFromMenu("track-d", "이 플레이리스트에서 빼기");
  await eventually(() => app.tracks(), ["track-a", "track-c"]);
  await sleep(500);
  const after = await app.audio();
  assert.ok(!after.paused && after.currentTime > currentTime, "끊기지 않아야 한다");
  await app.skipToEnd();
  await app.expectPlaying("track-c");
  await app.click("previous");
  await app.expectPlaying("track-a");

  // 마지막 남은 곡까지 빼면 한 곡 반복 중이어도 그 곡이 끝난 뒤 멈춘다.
  await app.click("loopOff");
  await app.skipToEnd();
  await eventually(async () => (await app.audio()).currentTime < 30, true);
  await app.expectPlaying("track-a");
  await app.chooseFromMenu("track-c", "이 플레이리스트에서 빼기");
  await app.chooseFromMenu("track-a", "이 플레이리스트에서 빼기");
  await eventually(() => app.tracks(), []);
  assert.equal(await app.isPlaying(), true);
  await app.skipToEnd();
  await eventually(() => app.isPlaying(), false);
  assert.equal((await app.audio()).paused, true);
  await app.close();
});

test("셔플 중에 목록을 바꿔도 모든 곡이 한 번씩 나온다", async () => {
  await createPlaylistFrom("목록", "album", ["track-a", "track-b"]);
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.click("shuffleOff");
  await app.chooseFromMenu("music", "목록");
  await eventually(() => app.tracks(), ["track-a", "track-b", "track-c", "track-d"]);
  await app.chooseFromMenu("track-b", "이 플레이리스트에서 빼기");
  await eventually(() => app.tracks(), ["track-a", "track-c", "track-d"]);

  const played = [await app.nowPlaying()];
  for (let i = 0; i < 2; i++) {
    await app.click("next");
    await sleep(300);
    played.push(await app.nowPlaying());
  }
  assert.deepEqual(played.sort(), ["track-a", "track-c", "track-d"]);
  await app.close();
});

test("다시 켜면 재생하던 플레이리스트의 곡이 복원된다", async () => {
  await createPlaylistFrom("목록", "music", ["track-a", "track-b", "track-c", "track-d"]);
  await app.playTrack("track-c");
  await app.expectPlaying("track-c");
  await app.close();

  app = await App.launch();
  await eventually(() => app.nowPlaying(), "track-c");
  await sleep(1500);
  assert.equal((await app.audio()).paused, true);
  await app.click("next");
  await app.expectPlaying("track-d");
  await app.close();
});

test("재생 중인 플레이리스트를 삭제하면 재생이 멈춘다", async () => {
  await createPlaylistFrom("목록", "album", ["track-a", "track-b"]);
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.chooseFromMenu("목록", "삭제…");
  await app.confirmDialog("삭제");
  await eventually(() => app.tabs(), ["[라이브러리]"]);
  await eventually(() => app.isPlaying(), false);
  assert.equal((await app.audio()).paused, true);
  await sleep(500);
  assert.equal(await app.hasText("재생할 수 없습니다"), false);

  await app.selectFolder("album");
  await eventually(() => app.tracks(), ["track-a", "track-b"]);
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.close();
});

test("파일이 없어진 곡은 목록에 남고, 파일이 돌아오면 다시 재생할 수 있다", async () => {
  await createPlaylistFrom("목록", "album", ["track-a", "track-b"]);
  deleteTrack("album/track-a");
  // 곡 정보를 읽을 수 없으므로 파일 이름으로 보인다.
  await eventually(() => app.tracks(), ["track-a.wav", "track-b"], undefined, 15_000);
  writeTrack("album/track-a");
  await eventually(() => app.tracks(), ["track-a", "track-b"], undefined, 15_000);
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.close();
});
