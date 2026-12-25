import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { App, DATA_DIR, eventually, resetData, writeTrack } from "./app.mjs";

const ERROR_TITLE = "문제가 발생해 화면을 표시할 수 없습니다";
let app;

beforeEach(resetData);

afterEach(async () => {
  await app?.kill();
  resetData();
});

test("화면을 그리다 실패하면 오류 화면이 나오고 다시 시도할 수 있다", async () => {
  writeTrack("track-a");
  writeTrack("track-b");
  app = await App.launchWithLibrary();
  // 같은 경로가 중복된 트리는 그릴 수 없다.
  const node = { text: "x", path: "x", meta: "x", children: [] };
  await app.fakeCommand("get_library", [node, node]);
  await app.reload();
  await eventually(() => app.hasText(ERROR_TITLE), true);

  await app.clearFakeCommands();
  await app.clickText("다시 시도");
  await eventually(() => app.tree(), ["music"]);
  await app.close();
});

test("저장된 상태 때문에 켤 수 없으면 초기화해서 복구할 수 있다", async () => {
  writeTrack("track-a");
  writeTrack("track-b");
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.close();

  const config = path.join(DATA_DIR, "config.json");
  fs.writeFileSync(config, JSON.stringify({ volume: "잘못된 값" }));
  app = await App.launch();
  await eventually(() => app.hasText(ERROR_TITLE), true);
  await app.clickText("저장된 상태 초기화");
  await eventually(() => app.tree(), ["music"], "라이브러리는 그대로 남는다");
  await app.close();
});

test("DB를 열 수 없으면 이유를 보여주고 닫을 수 있다", async () => {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(DATA_DIR, "database.db"), "not a database ".repeat(400));
  app = await App.launch();
  await eventually(() => app.hasText(ERROR_TITLE), true);
  await eventually(() => app.hasText("file is not a database"), true);
  await app.close(() => app.clickText("닫기"));
});
