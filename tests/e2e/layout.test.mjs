import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { App, eventually, resetData } from "./app.mjs";

let app;

before(async () => {
  resetData();
  app = await App.launch();
});

after(async () => {
  await app?.kill();
  resetData();
});

const resize = async (width, height) => {
  await app.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await eventually(() => app.evaluate(() => [innerWidth, innerHeight]), [width, height]);
};

/** 라이브러리, 컨트롤, 플레이리스트 영역의 [왼쪽, 위, 오른쪽, 아래] 좌표. */
const panels = () =>
  app.evaluate(() => {
    let root = document.querySelector(".volume-button");
    const search = document.querySelector("input.MuiInputBase-input");
    while (!root.contains(search)) {
      root = root.parentElement;
    }
    return [...root.children].map((panel) => {
      const { left, top, right, bottom } = panel.getBoundingClientRect();
      return [left, top, right, bottom].map(Math.round);
    });
  });

test("세로로 긴 창에서는 컨트롤이 위에 오고 간격이 모두 같다", async () => {
  await resize(900, 1300);
  await eventually(panels, [
    [8, 654, 446, 1292],
    [8, 8, 892, 646],
    [454, 654, 892, 1292],
  ]);
});

test("가로로 긴 창에서는 라이브러리, 컨트롤, 플레이리스트 순서로 놓인다", async () => {
  await resize(1280, 720);
  await eventually(
    async () => (await panels()).map(([, top, , bottom]) => [top, bottom]),
    [
      [8, 712],
      [8, 712],
      [8, 712],
    ],
  );
  const [library, control, playlist] = await panels();
  assert.equal(library[0], 8);
  assert.equal(control[0] - library[2], 8);
  assert.equal(playlist[0] - control[2], 8);
  assert.equal(playlist[2], 1272);
});
