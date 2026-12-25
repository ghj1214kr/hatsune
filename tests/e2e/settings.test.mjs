import { afterEach, beforeEach, test } from "node:test";
import { App, eventually, resetData, sleep, writeTrack } from "./app.mjs";

let app;

beforeEach(resetData);

afterEach(async () => {
  await app?.kill();
  resetData();
});

const expectVolume = (slider, volume, muted) =>
  eventually(
    async () => {
      const audio = await app.audio();
      return { slider: await sliderValue(), volume: audio.volume, muted: audio.muted };
    },
    { slider, volume, muted },
  );

const sliderValue = () =>
  app.evaluate(() => Number(document.querySelector(".volume-slider-box input").value));

const toggleMute = () => app.evaluate(() => document.querySelector(".volume-button").click());

const scrollVolume = async (deltaY, count) => {
  for (let i = 0; i < count; i++) {
    await app.evaluate((deltaY) => {
      const wheel = new WheelEvent("wheel", { deltaY, bubbles: true });
      document.querySelector(".volume-button").dispatchEvent(wheel);
    }, deltaY);
    await sleep(20);
  }
};

const restartAfterCrash = async () => {
  // 바뀐 설정은 잠시 뒤 자동으로 저장된다.
  await sleep(700);
  await app.kill();
  app = await App.launch();
};

test("강제 종료되어도 볼륨과 재생하던 곡이 남는다", async () => {
  ["track-a", "track-b", "track-c"].forEach((track) => writeTrack(track));
  app = await App.launchWithLibrary();
  await eventually(() => app.tree(), ["music"]);
  await app.selectFolder("music");
  await eventually(() => app.tracks(), ["track-a", "track-b", "track-c"]);
  await app.playTrack("track-b");
  await app.expectPlaying("track-b");
  await expectVolume(50, 50, false);
  await scrollVolume(100, 3);
  await expectVolume(35, 35, false);

  await restartAfterCrash();
  await expectVolume(35, 35, false);
  await eventually(() => app.nowPlaying(), "track-b");
  await app.close();
});

test("음소거를 저장하고, 풀면 원래 볼륨으로 돌아온다", async () => {
  app = await App.launch();
  await scrollVolume(100, 2);
  await toggleMute();
  await expectVolume(0, 40, true);

  await restartAfterCrash();
  await expectVolume(0, 40, true);
  await toggleMute();
  await expectVolume(40, 40, false);
  await app.close();
});

test("볼륨 0은 다시 켜도 0이다", async () => {
  app = await App.launch();
  await scrollVolume(100, 12);
  await expectVolume(0, 0, false);
  await app.close();

  app = await App.launch();
  await expectVolume(0, 0, false);
  await app.close();
});

test("음소거 중에 슬라이더를 움직이면 그 볼륨이 된다", async () => {
  app = await App.launch();
  await toggleMute();
  await expectVolume(0, 50, true);

  const move = (x, y) => app.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  const boxOf = (selector) =>
    app.evaluate((selector) => {
      const { x, y, width, height } = document.querySelector(selector).getBoundingClientRect();
      return { x, y, width, height };
    }, selector);
  // 버튼에 마우스를 올려야 슬라이더가 나타난다.
  const button = await boxOf(".volume-button");
  await move(button.x + button.width / 2, button.y + button.height / 2);
  await sleep(600);
  const slider = await boxOf(".volume-slider-box .MuiSlider-root");
  const [x, y] = [slider.x + slider.width / 2, slider.y + slider.height * 0.2];
  await move(x, y);
  await sleep(100);
  for (const type of ["mousePressed", "mouseReleased"]) {
    await app.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  }
  await expectVolume(80, 80, false);
  await app.close();
});
