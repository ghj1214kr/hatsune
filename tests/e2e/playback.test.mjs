import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, deleteTrack, eventually, resetData, sleep, writeTrack } from "./app.mjs";

const TRACKS = ["track-a", "track-b", "track-c", "track-d"];
let app;

beforeEach(async () => {
  resetData();
  TRACKS.forEach((track) => writeTrack(track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), TRACKS);
});

afterEach(async () => {
  await app.kill();
  resetData();
});

test("고른 곡이 바로 재생된다", async () => {
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  await app.close();
});

test("다시 켜면 마지막 곡이 멈춘 상태로 복원된다", async () => {
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  await app.close();

  app = await App.launch();
  await eventually(() => app.nowPlaying(), "track-b");
  await sleep(1500);
  assert.equal(await app.isPlaying(), false);
  assert.equal((await app.audio()).paused, true);

  await app.playTrack("track-c");
  await app.expectPlaying("track-c");
  await app.close();
});

test("셔플 중 맨 앞에서 이전 곡으로 갔다가 돌아오면 같은 곡이다", async () => {
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  const step = async (icon) => {
    await app.click(icon);
    await sleep(300);
    return app.nowPlaying();
  };

  for (let round = 0; round < 3; round++) {
    await step("shuffleOff");
    // 셔플을 켜면 현재 곡 앞에 나머지 곡이 모두 놓인다.
    for (let i = 0; i < TRACKS.length - 2; i++) {
      await step("previous");
    }
    const front = await step("previous");
    const previous = await step("previous");
    assert.notEqual(previous, front);
    assert.equal(await step("next"), front);
    await step("shuffleOn");
  }
  await app.close();
});

const failure = (track) => `파일을 재생할 수 없습니다: ${track}`;

test("복원된 곡의 파일이 없으면 알리고, 파일이 돌아오면 다시 재생할 수 있다", async () => {
  await app.playTrack("track-d");
  await app.expectPlaying("track-d");
  await app.close();
  deleteTrack("track-d");

  app = await App.launch();
  await eventually(() => app.hasText(failure("track-d")), true);
  await eventually(() => app.isPlaying(), false);

  await eventually(() => app.hasText(failure("track-d")), false);
  await sleep(1000);
  await app.click("play");
  await eventually(() => app.hasText(failure("track-d")), true, "다시 실패하면 다시 알린다");
  await eventually(() => app.isPlaying(), false);

  writeTrack("track-d");
  await app.click("play");
  await eventually(() => app.isPlaying(), true);
  await eventually(async () => (await app.audio()).currentTime > 0, true);
  await app.close();
});

test("방금 지워진 곡을 고르면 알리고, 다른 곡은 계속 재생할 수 있다", async () => {
  await app.playTrack("track-a");
  await app.expectPlaying("track-a");
  deleteTrack("track-b");
  await app.playTrack("track-b");
  await eventually(() => app.hasText(failure("track-b")), true);
  await eventually(() => app.isPlaying(), false);

  await app.playTrack("track-c");
  await app.expectPlaying("track-c");
  await app.close();
});
