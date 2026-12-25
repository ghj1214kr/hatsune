import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { App, eventually, resetData, sleep } from "./app.mjs";

const API = "https://api.github.com/repos/ghj1214kr/hatsune/releases/latest";
const PAGE = "https://github.com/ghj1214kr/hatsune/releases/latest";
const NOTICE = "나왔습니다";

let app;

beforeEach(resetData);

afterEach(async () => {
  await app?.kill();
  resetData();
});

/** GitHub의 최신 릴리스가 `version`인 것처럼 앱을 켠다. */
const launch = async (version) => {
  app = await App.launch();
  await app.fakeResponse(API, { tag_name: version });
  await app.fakeCommand("plugin:opener|open_url", null);
  await app.reload();
};

test("새 버전을 알리고, 닫으면 다음 버전까지 다시 알리지 않는다", async () => {
  await launch("v99.0.0");
  await eventually(() => app.hasText("새 버전이 나왔습니다: 99.0.0"), true);
  await app.clickText("닫기");
  await eventually(() => app.hasText(NOTICE), false);
  await app.close();

  await launch("v99.0.0");
  await app.click("settings");
  // 알림을 닫아도 설정 창에서는 볼 수 있다.
  await eventually(() => app.hasText("새 버전 99.0.0"), true);
  assert.equal(await app.hasText(NOTICE), false);
  await app.close();

  await launch("99.1.0");
  await eventually(() => app.hasText("새 버전이 나왔습니다: 99.1.0"), true);
  await app.close();
});

test("내려받기를 누르면 릴리스 페이지를 연다", async () => {
  await launch("99.0.0");
  await eventually(() => app.hasText(NOTICE), true);
  await app.clickText("내려받기");
  await eventually(async () => (await app.fakeCalls()).map(({ url }) => url), [PAGE]);
  await eventually(() => app.hasText(NOTICE), false);
  await app.close();
});

test("작은 플레이어에서는 알림을 숨긴다", async () => {
  await launch("99.0.0");
  await eventually(() => app.hasText(NOTICE), true);
  await app.click("pip");
  await eventually(() => app.hasText(NOTICE), false);
  await app.close();
});

test("새 버전이 아니면 알리지 않는다", async () => {
  await launch("0.3.1");
  await sleep(1000);
  await app.click("settings");
  await eventually(() => app.hasText("라이브러리에 디렉토리를 추가하세요."), true);
  assert.equal(await app.hasText("새 버전"), false);
  await app.close();
});
