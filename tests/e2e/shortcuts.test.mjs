import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, eventually, resetData, sleep, writeTrack } from "./app.mjs";

const TRACKS = ["track-0", "track-a", "track-b", "track-c"];
let app;

beforeEach(async () => {
  resetData();
  TRACKS.forEach((track) => writeTrack(track === "track-0" ? `album/${track}` : track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), TRACKS);
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
});

afterEach(async () => {
  await app.kill();
  resetData();
});

const volume = async () => (await app.audio()).volume;
const muted = async () => (await app.audio()).muted;
const isPaused = async () => (await app.audio()).paused;

/** 키를 눌러도 재생 상태가 그대로인지 확인한다. */
const expectIgnored = async (press) => {
  const state = async () => {
    const { muted, paused, volume } = await app.audio();
    return { muted, paused, volume, shuffle: await app.hasIcon("shuffleOn") };
  };
  const before = await state();
  await press();
  await sleep(300);
  assert.deepEqual(await state(), before);
};

test("단축키로 재생을 조작한다", async () => {
  // 폴더를 고를 때 트리로 간 포커스를 곡 목록으로 옮긴다.
  await app.clickWithMouse("[data-item-index] button");
  await app.press("Space");
  await eventually(isPaused, true);
  await eventually(() => app.isPlaying(), false);
  await app.press("Enter");
  await app.expectPlaying("track-a");

  await app.press("Period");
  await app.expectPlaying("track-b");
  await app.press("Comma");
  await app.expectPlaying("track-a");

  // 멈춘 채로 옮겨야 정확한 위치를 확인할 수 있다.
  await app.press("Space");
  await eventually(isPaused, true);
  const start = Math.round((await app.audio()).currentTime);
  const position = async () => (await app.audio()).currentTime;
  await app.press("ArrowRight", { repeat: 2 });
  await eventually(position, start + 15);
  await app.press("ArrowLeft");
  await eventually(position, start + 10);
  await app.press("ArrowLeft", { repeat: 5 });
  await eventually(position, 0);

  await app.press("ArrowUp");
  await eventually(volume, 55);
  await app.press("ArrowDown", { repeat: 2 });
  await eventually(volume, 40);
  await app.press("KeyM");
  await eventually(muted, true);
  await app.press("KeyM");
  await eventually(muted, false);
  assert.equal(await volume(), 40);

  await app.press("KeyS");
  await eventually(() => app.hasIcon("shuffleOn"), true);
  await app.press("KeyL");
  await eventually(() => app.hasIcon("loopOff"), false);
  await app.close();
});

test("누르고 있어도 재생과 곡 넘기기는 한 번만 실행된다", async () => {
  await app.press("Space", { repeat: 4 });
  await eventually(isPaused, true);
  await sleep(300);
  assert.equal(await isPaused(), true);
  await app.press("Period", { repeat: 3 });
  await app.expectPlaying("track-b");
  await app.close();
});

test("마우스로 누른 버튼과 탭은 단축키를 가로채지 않는다", async () => {
  await app.clickWithMouse(".volume-button");
  await eventually(muted, true);
  await app.press("Space");
  await eventually(isPaused, true);
  await sleep(300);
  assert.equal(await muted(), true, "음소거 버튼이 다시 눌리면 안 된다");

  await app.createPlaylist("list");
  await app.clickWithMouse("[role=tab]");
  await eventually(() => app.tabs(), ["[라이브러리]", "list"]);
  const before = Math.round((await app.audio()).currentTime);
  await app.press("ArrowRight");
  await eventually(async () => (await app.audio()).currentTime, before + 5);
  await app.close();
});

test("Tab 키로 옮겨 간 버튼은 Space로 누를 수 있다", async () => {
  await app.evaluate(() => document.querySelector(".volume-button").focus());
  await app.press("Tab");
  await app.press("Space");
  await eventually(() => app.hasText("FirstSound"), true, "설정 버튼이 눌려야 한다");
  assert.equal(await isPaused(), false);

  // 대화상자가 열려 있는 동안에는 단축키가 동작하지 않는다.
  await expectIgnored(async () => {
    await app.press("KeyM");
    await app.press("KeyS");
    await app.press("ArrowUp");
  });
  await app.close();
});

test("글자를 입력하는 중에는 단축키가 동작하지 않는다", async () => {
  await app.clickWithMouse("input.MuiInputBase-input");
  await expectIgnored(async () => {
    for (const key of ["KeyM", "KeyS", "Space", "KeyL", "ArrowUp"]) {
      await app.press(key);
    }
  });
  assert.equal(
    await app.evaluate(() => document.querySelector("input.MuiInputBase-input").value),
    "ms l",
  );
  await app.close();
});

test("Ctrl과 함께 누르면 단축키로 보지 않는다", async () => {
  await expectIgnored(() => app.press("KeyS", { modifiers: 2 }));
  await app.close();
});

test("트리에서는 방향키와 Enter로 폴더를 옮겨 다닌다", async () => {
  await app.clickWithMouse(".MuiTreeItem-label");
  await eventually(() => app.selectedFolders(), ["music"]);
  await expectIgnored(async () => {
    await app.press("Enter");
    await eventually(async () => (await app.tree()).slice(0, 2), ["music", "album"]);
    await app.press("ArrowDown");
  });
  // 마우스로 고른 뒤의 Space는 재생을 조작하고, Tab 키로 옮겨 왔으면 폴더를 고른다.
  await app.press("Space");
  await eventually(isPaused, true);
  assert.deepEqual(await app.selectedFolders(), ["music"]);

  await app.press("Tab");
  await app.press("Tab", { modifiers: 8 });
  await app.press("ArrowDown");
  await app.press("Space");
  await eventually(() => app.selectedFolders(), ["album"]);
  await eventually(() => app.tracks(), ["track-0"]);
  assert.equal(await isPaused(), true);
  await app.close();
});
