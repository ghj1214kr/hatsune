import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, eventually, resetData, sleep, writeTrack } from "./app.mjs";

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

const cannotDrop = async () => assert.equal(await app.canDrop(), false);

test("트리의 항목과 곡을 끌어다 플레이리스트에 넣는다", async () => {
  await app.createPlaylist("하나");
  await app.createPlaylist("둘");
  await app.drag("album", "하나");
  await eventually(() => app.hasText("‘하나’ 플레이리스트에 2곡을 추가했습니다."), true);
  assert.deepEqual(await app.tabs(), ["라이브러리", "하나", "[둘]"]);

  // 열려 있는 플레이리스트의 곡 목록에 놓아도 된다.
  await app.drag("track-c.wav", null);
  await eventually(() => app.tracks(), ["track-c"]);
  await app.drag("track-c", "하나");
  await app.drag("track-c", "라이브러리", 0.5, cannotDrop);
  await app.selectTab("하나");
  await eventually(() => app.tracks(), ["track-a", "track-b", "track-c"]);

  // 라이브러리 탭에서는 다른 탭으로만 끌 수 있다.
  await app.selectFolder("album");
  await eventually(() => app.tracks(), ["track-a", "track-b"]);
  await app.drag("track-b", "track-a", 0.1, cannotDrop);
  await app.drag("track-b", "둘");
  await app.selectTab("둘");
  await eventually(() => app.tracks(), ["track-c", "track-b"]);
  await app.close();
});

test("곡을 끌어 순서를 바꾸면 재생 순서에 반영되고 다시 켜도 남는다", async () => {
  await app.createPlaylist("목록");
  await app.drag("music", null);
  await eventually(() => app.tracks(), ["track-a", "track-b", "track-c", "track-d"]);
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  const { currentTime } = await app.audio();

  await app.drag("track-d", "track-a", 0.1);
  await eventually(() => app.tracks(), ["track-d", "track-a", "track-b", "track-c"]);
  await app.drag("track-a", "track-c", 0.9);
  await eventually(() => app.tracks(), ["track-d", "track-b", "track-c", "track-a"]);
  await app.drag("track-c", null, 0.9);
  await eventually(() => app.tracks(), ["track-d", "track-b", "track-a", "track-c"]);

  // 제자리에 놓거나 Esc를 누르면 바뀌지 않는다.
  await app.drag("track-b", "track-d", 0.9, cannotDrop);
  await app.drag("track-b", "track-d", 0.1, async () => {
    assert.equal(await app.canDrop(), true);
    await app.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape" });
  });
  await sleep(300);
  assert.deepEqual(await app.tracks(), ["track-d", "track-b", "track-a", "track-c"]);

  const after = await app.audio();
  assert.ok(!after.paused && after.currentTime > currentTime, "끊기지 않아야 한다");
  await app.click("next");
  await app.expectPlaying("track-a");
  await app.close();

  app = await App.launch();
  await eventually(() => app.tracks(), ["track-d", "track-b", "track-a", "track-c"]);
  await eventually(() => app.nowPlaying(), "track-a");
  await app.close();
});

test("탭을 끌어 순서를 바꾸면 다시 켜도 남는다", async () => {
  for (const name of ["하나", "둘", "셋"]) {
    await app.createPlaylist(name);
  }
  await app.drag("셋", "하나", 0.1);
  await eventually(() => app.tabs(), ["라이브러리", "[셋]", "하나", "둘"]);
  await app.drag("하나", "둘", 0.9);
  await eventually(() => app.tabs(), ["라이브러리", "[셋]", "둘", "하나"]);
  // 라이브러리는 항상 맨 앞이므로, 그 앞에 놓으면 바로 뒤로 간다.
  await app.drag("하나", "라이브러리", 0.1);
  await eventually(() => app.tabs(), ["라이브러리", "하나", "[셋]", "둘"]);
  await app.close();

  app = await App.launch();
  await eventually(() => app.tabs(), ["라이브러리", "하나", "[셋]", "둘"]);
  await app.close();
});

test("긴 목록에서 가장자리로 끌면 스크롤된다", async () => {
  const names = [...Array(40).keys()].map((index) => `track-${index + 10}`);
  names.forEach((name) => writeTrack(`long/${name}`, 1));
  await eventually(async () => (await app.tree()).includes("long"), true, undefined, 15_000);
  await eventually(
    async () => {
      await app.selectFolder("long");
      return (await app.tracks()).length;
    },
    40,
    undefined,
    15_000,
  );
  await app.createPlaylist("목록");
  await app.drag("long", null);
  await eventually(() => app.tracks(), names);

  const isLastVisible = () =>
    app.evaluate(() => {
      const rows = [...document.querySelectorAll("[data-item-index] button")];
      const area = document.querySelector("[data-drop-area=tracks]").getBoundingClientRect();
      return rows.at(-1).getBoundingClientRect().bottom <= area.bottom + 1;
    });
  assert.equal(await isLastVisible(), false);
  await app.drag("track-10", null, 0.99, () => eventually(isLastVisible, true));
  await eventually(() => app.tracks(), [...names.slice(1), "track-10"]);
  await app.close();
});
