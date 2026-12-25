import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { App, deleteTrack, eventually, MUSIC_DIR, resetData, writeTrack } from "./app.mjs";

let app;

beforeEach(resetData);

afterEach(async () => {
  await app?.kill();
  resetData();
});

test("실행 중에 바뀐 파일이 목록에 바로 반영된다", async () => {
  ["track-a", "track-b"].forEach((track) => writeTrack(track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), ["track-a", "track-b"]);

  writeTrack("track-c");
  deleteTrack("track-a");
  await eventually(() => app.tracks(), ["track-b", "track-c"], undefined, 15_000);
  await app.close();
});

test("꺼져 있는 동안 바뀐 파일은 다시 켤 때 반영된다", async () => {
  ["track-a", "track-b"].forEach((track) => writeTrack(track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), ["track-a", "track-b"]);
  await app.close();

  writeTrack("track-c");
  deleteTrack("track-a");
  app = await App.launch();
  await eventually(() => app.tracks(), ["track-b", "track-c"], undefined, 15_000);
  await app.close();
});

test("라이브러리 폴더가 서로 겹쳐도 한 번만 보인다", async () => {
  writeTrack("album/track-a");
  writeTrack("album/track-b");
  writeTrack("track-c");
  const album = path.join(MUSIC_DIR, "album");
  app = await App.launchWithLibrary([MUSIC_DIR, album]);
  await eventually(() => app.tree(), ["music"]);
  assert.deepEqual(await app.invoke("get_library_paths"), [MUSIC_DIR, album]);

  // 바깥 폴더를 빼도 안쪽 폴더의 곡은 남는다.
  await app.invoke("set_library", { libraryPaths: [album] });
  await app.reload();
  await eventually(() => app.tree(), ["album"]);
  await app.toggleFolder("album");
  await eventually(() => app.tree(), ["album", "track-a.wav", "track-b.wav"]);
  await app.close();
});

test("검색하면 찾은 항목의 위치까지 폴더가 펼쳐진다", async () => {
  for (const track of ["one/first/song-a", "one/second/song-b", "two/third/song-c"]) {
    writeTrack(track);
  }
  // 모두 펼치기에는 너무 많은 결과
  for (let i = 0; i < 1100; i++) {
    writeTrack(`many/zz${i}`, 0.01);
  }
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.toggleFolder("music");
  await eventually(() => app.tree(), ["music", "many", "one", "two"]);
  await app.toggleFolder("two");
  const expanded = ["music", "many", "one", "two", "third"];
  await eventually(() => app.tree(), expanded);

  await app.search("song-b");
  await eventually(() => app.tree(), ["music", "one", "second", "song-b.wav"]);
  await app.toggleFolder("second");
  await eventually(() => app.tree(), ["music", "one", "second"], "검색 중에도 접을 수 있다");

  await app.search("second");
  await eventually(() => app.tree(), ["music", "one", "second"], "찾은 폴더는 접혀 있다");
  await app.search("song-");
  await eventually(
    () => app.tree(),
    ["music", "one", "first", "song-a.wav", "second", "song-b.wav", "two", "third", "song-c.wav"],
  );
  await app.search("zz");
  await eventually(() => app.tree(), ["music"], "결과가 너무 많으면 펼치지 않는다");
  await app.search("없는 곡");
  await eventually(() => app.tree(), []);

  await app.search("");
  await eventually(() => app.tree(), expanded, "검색을 지우면 원래 상태로 돌아온다");

  await app.search("song-b");
  await eventually(() => app.tree(), ["music", "one", "second", "song-b.wav"]);
  assert.equal(await app.clearSearch(), "");
  await eventually(() => app.tree(), expanded, "X를 눌러도 검색이 풀린다");
  await app.close();
});
