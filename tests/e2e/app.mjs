// 테스트용으로 빌드한 앱을 실행하고 WebView2의 디버깅 포트로 조작한다.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, promisify } from "node:util";

export { sleep };

const EXE = process.env.HATSUNE_E2E_EXE;
const { identifier } = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "tauri.conf.json"), "utf8"),
);
// 이 폴더들은 테스트마다 지운다. 실제 앱의 데이터를 지우지 않도록 반드시 테스트용 ID를 쓴다.
assert.match(identifier, /\.e2e$/);
export const DATA_DIR = path.join(process.env.APPDATA, identifier);
const WEBVIEW_DIR = path.join(process.env.LOCALAPPDATA, identifier);
export const MUSIC_DIR = path.join(os.tmpdir(), identifier, "music");

// 배포용 빌드에는 버튼을 구분할 이름이 없어 아이콘 모양으로 찾는다.
const ICONS = {
  settings: "M19.14 12.94c",
  pip: "M19 7h-8v6h8z",
  play: "M8 5v14l11-7z",
  pause: "M6 19h4V5H6z",
  previous: "M6 6h2v12H6z",
  next: "m6 18 8.5-6",
  shuffleOff: "M10.59 9.17 5.41 4 4",
  shuffleOn: "M21 1H3c-1.1",
  close: "M19 6.41 17.59 5",
  add: "M19 13h-6v6",
  loopOff: "M7 7h10v3l4-4",
};

// 키의 code마다 key와 Windows 가상 키 코드.
const KEYS = {
  Tab: ["Tab", 9],
  Enter: ["Enter", 13],
  Escape: ["Escape", 27],
  Space: [" ", 32],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowUp: ["ArrowUp", 38],
  ArrowRight: ["ArrowRight", 39],
  ArrowDown: ["ArrowDown", 40],
  KeyL: ["l", 76],
  KeyM: ["m", 77],
  KeyS: ["s", 83],
  Comma: [",", 188],
  Period: [".", 190],
};
const iconSelector = (icon) => `button path[d^="${ICONS[icon]}"]`;

/** `read()`의 결과가 `expected`와 같아질 때까지 기다린다. */
export async function eventually(read, expected, message, timeout = 10_000) {
  const deadline = Date.now() + timeout;
  let actual;
  do {
    try {
      actual = await read();
    } catch (error) {
      // 새로고침 중에는 읽지 못할 수 있다.
      actual = error;
    }
    if (isDeepStrictEqual(actual, expected)) {
      return;
    }
    await sleep(100);
  } while (Date.now() < deadline);
  // 메시지를 넘기면 값의 차이가 출력되지 않으므로 따로 덧붙인다.
  try {
    assert.deepEqual(actual, expected);
  } catch (error) {
    error.message = [message, error.message].filter(Boolean).join("\n");
    throw error;
  }
}

/** 이전 테스트가 남긴 앱 데이터와 음악 파일을 지운다. */
export function resetData() {
  for (const folder of [DATA_DIR, WEBVIEW_DIR, path.dirname(MUSIC_DIR)]) {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
  fs.mkdirSync(MUSIC_DIR, { recursive: true });
}

/** 제목 태그가 파일 이름과 같은 무음 WAV를 만든다. `name`에는 폴더를 넣을 수 있다. */
export function writeTrack(name, seconds = 60, { artist = "", album = "" } = {}) {
  const chunk = (id, ...data) => {
    const body = Buffer.concat(data);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    return Buffer.concat([Buffer.from(id), size, body, Buffer.alloc(body.length % 2)]);
  };
  const format = Buffer.alloc(16);
  format.writeUInt16LE(1, 0); // PCM
  format.writeUInt16LE(1, 2); // 모노
  format.writeUInt32LE(8000, 4);
  format.writeUInt32LE(8000, 8);
  format.writeUInt16LE(1, 12);
  format.writeUInt16LE(8, 14);

  const file = path.join(MUSIC_DIR, `${name}.wav`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    chunk(
      "RIFF",
      Buffer.from("WAVE"),
      chunk("fmt ", format),
      chunk(
        "LIST",
        Buffer.from("INFO"),
        chunk("INAM", Buffer.from(`${path.basename(name)}\0`)),
        chunk("IART", Buffer.from(`${artist}\0`)),
        chunk("IPRD", Buffer.from(`${album}\0`)),
      ),
      chunk("data", Buffer.alloc(8000 * seconds, 128)),
    ),
  );
}

/** 폴더에 커버 이미지를 넣는다. */
export function writeCover(folder) {
  const png =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
  fs.writeFileSync(path.join(MUSIC_DIR, folder, "cover.png"), Buffer.from(png, "base64"));
}

export function deleteTrack(name) {
  fs.unlinkSync(path.join(MUSIC_DIR, `${name}.wav`));
}

async function findFreePort() {
  const server = net.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

export class App {
  #process;
  #exited;
  #port;
  #socket;
  #nextId = 1;
  #pending = new Map();
  #exceptions = [];
  #fakeCommands = [];

  /** 앱을 실행하고 화면(또는 오류 화면)이 나올 때까지 기다린다. */
  static async launch() {
    const app = new App();
    app.#port = await findFreePort();
    app.#process = spawn(EXE, [], {
      env: {
        ...process.env,
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: [
          `--remote-debugging-port=${app.#port}`,
          // 테스트할 때마다 GitHub에 새 버전을 묻지 않게 한다.
          '--host-resolver-rules="MAP api.github.com ~NOTFOUND"',
        ].join(" "),
      },
      stdio: ["ignore", "ignore", "inherit"],
    });
    app.#exited = new Promise((resolve) => app.#process.once("exit", resolve));
    try {
      await app.#connect();
      await app.#waitUntilReady();
    } catch (error) {
      await app.kill();
      throw error;
    }
    return app;
  }

  /** 라이브러리 폴더를 등록한 앱을 실행한다. */
  static async launchWithLibrary(libraryPaths = [MUSIC_DIR]) {
    const app = await App.launch();
    await app.invoke("set_library", { libraryPaths });
    await app.reload();
    return app;
  }

  async #connect() {
    let url;
    await eventually(
      async () => {
        const targets = await (await fetch(`http://127.0.0.1:${this.#port}/json`)).json();
        url = targets.find((target) => target.type === "page")?.webSocketDebuggerUrl;
        return url !== undefined;
      },
      true,
      "앱에 연결할 수 없습니다",
      20_000,
    );
    this.#socket = new WebSocket(url);
    await new Promise((resolve, reject) => {
      this.#socket.addEventListener("open", resolve);
      this.#socket.addEventListener("error", reject);
    });
    this.#socket.addEventListener("message", ({ data }) => this.#receive(JSON.parse(data)));
    this.#socket.addEventListener("close", () => {
      for (const { reject } of this.#pending.values()) {
        reject(new Error("앱과 연결이 끊어졌습니다"));
      }
      this.#pending.clear();
    });
    await this.send("Runtime.enable");
    await this.send("Page.enable");
    // 창이 포커스를 잃으면 알림이 사라지지 않으므로, 테스트 중에는 항상 포커스가 있는 것처럼 만든다.
    await this.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  }

  #receive({ id, method, params, result, error }) {
    if (id !== undefined) {
      const { resolve, reject } = this.#pending.get(id);
      this.#pending.delete(id);
      if (error) {
        reject(new Error(error.message));
      } else {
        resolve(result);
      }
    } else if (method === "Runtime.exceptionThrown") {
      const { exception, text } = params.exceptionDetails;
      this.#exceptions.push(exception?.description ?? text);
    }
  }

  /** Chrome DevTools Protocol 명령을 보낸다. */
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.#nextId++;
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  /** 앱 화면 안에서 함수를 실행한다. 함수 밖의 값은 인자로 넘겨야 한다. */
  async evaluate(fn, ...args) {
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression: `(${fn})(...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) {
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  }

  invoke(command, args) {
    return this.evaluate(
      (command, args) => window.__TAURI_INTERNALS__.invoke(command, args),
      command,
      args,
    );
  }

  /**
   * 다음 새로고침부터 백엔드 명령이 항상 `value`를 돌려주게 한다. 넘긴 인자는 `fakeCalls()`로 읽는다.
   */
  fakeCommand(command, value) {
    return this.fakeResponse(`http://ipc.localhost/${encodeURIComponent(command)}`, value);
  }

  /** 다음 새로고침부터 `url`에 보낸 요청이 항상 `value`를 돌려주게 한다. */
  async fakeResponse(url, value) {
    // CDP의 Fetch 도메인은 WebView2의 IPC 요청을 가로채지 못할 때가 있어 fetch를 직접 바꾼다.
    const fakeFetch = (fakeUrl, body) => {
      const { fetch } = window;
      window.fakeCalls ??= [];
      window.fetch = (url, options) => {
        if (url !== fakeUrl) {
          return fetch(url, options);
        }
        if (options?.body) {
          window.fakeCalls.push(JSON.parse(options.body));
        }
        return Promise.resolve(
          new Response(body, {
            headers: { "Content-Type": "application/json", "Tauri-Response": "ok" },
          }),
        );
      };
    };
    const { identifier } = await this.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `(${fakeFetch})(${JSON.stringify(url)}, ${JSON.stringify(JSON.stringify(value))})`,
    });
    this.#fakeCommands.push(identifier);
  }

  fakeCalls() {
    return this.evaluate(() => window.fakeCalls);
  }

  async clearFakeCommands() {
    for (const identifier of this.#fakeCommands.splice(0)) {
      await this.send("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    }
  }

  async reload() {
    await this.evaluate(() => {
      window.beforeReload = true;
      location.reload();
    });
    await this.#waitUntilReady();
  }

  #waitUntilReady() {
    return eventually(
      () =>
        this.evaluate(
          () =>
            window.beforeReload === undefined &&
            (document.querySelector(".volume-button") !== null ||
              document.querySelector("#root pre") !== null),
        ),
      true,
      "화면이 나오지 않았습니다",
      20_000,
    );
  }

  /** 닫기 버튼으로 종료하고, 정상적으로 끝났는지 확인한다. */
  async close(clickClose = () => this.click("close")) {
    // 앱이 바로 끝나면 클릭에 대한 응답이 오지 않는다.
    clickClose().catch(() => {});
    const code = await Promise.race([this.#exited, sleep(10_000, "종료되지 않음", { ref: false })]);
    await this.kill();
    assert.equal(code, 0, "앱이 정상적으로 종료되어야 한다");
    assert.deepEqual(this.#exceptions, [], "처리되지 않은 오류가 없어야 한다");
  }

  /** 앱을 강제 종료한다. 이미 종료된 앱에 호출해도 된다. */
  async kill() {
    this.#process.kill();
    await this.#exited;
    this.#socket?.close();
    // WebView2 프로세스가 남아 있으면 다음 실행이 실패한다.
    await eventually(
      () =>
        fetch(`http://127.0.0.1:${this.#port}/json`).then(
          () => true,
          () => false,
        ),
      false,
      "WebView2가 종료되지 않았습니다",
    );
  }

  async screenshot(file) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  click(icon) {
    return this.evaluate(
      (selector) => document.querySelector(selector).closest("button").click(),
      iconSelector(icon),
    );
  }

  clickText(text) {
    return this.evaluate(
      (text) =>
        [...document.querySelectorAll("button")]
          .find((button) => button.innerText === text)
          .click(),
      text,
    );
  }

  hasText(text) {
    return this.evaluate((text) => document.body.innerText.includes(text), text);
  }

  /** 재생 버튼이 재생 중임을 나타내는지. */
  isPlaying() {
    return this.hasIcon("pause");
  }

  hasIcon(icon) {
    return this.#has(iconSelector(icon));
  }

  /** 키보드의 키를 누른다. `repeat`은 누르고 있을 때 더 입력되는 횟수다. */
  async press(code, { repeat = 0, modifiers = 0 } = {}) {
    const [key, windowsVirtualKeyCode] = KEYS[code];
    const event = { code, key, windowsVirtualKeyCode, modifiers };
    const text = key === "Enter" ? "\r" : key.length === 1 ? key : undefined;
    for (let i = 0; i <= repeat; i++) {
      await this.send("Input.dispatchKeyEvent", {
        ...event,
        type: text ? "keyDown" : "rawKeyDown",
        text,
        autoRepeat: i > 0,
      });
    }
    await this.send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  }

  /** 선택자에 맞는 요소를 실제 마우스로 눌러 포커스까지 옮긴다. */
  async clickWithMouse(selector) {
    const point = await this.evaluate((selector) => {
      const { left, top, width, height } = document.querySelector(selector).getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    }, selector);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        ...point,
        button: "left",
        clickCount: 1,
      });
    }
  }

  /** 실제로 소리를 내는 <audio> 요소의 상태. 화면에 붙어 있지 않아 메모리에서 찾는다. */
  async audio() {
    const { result: prototype } = await this.send("Runtime.evaluate", {
      expression: "HTMLAudioElement.prototype",
    });
    const { objects } = await this.send("Runtime.queryObjects", {
      prototypeObjectId: prototype.objectId,
    });
    const { result } = await this.send("Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration: `function () {
        const [{ currentTime, muted, paused, volume }] = this;
        return { currentTime, muted, paused, volume: Math.round(volume * 100) };
      }`,
      returnByValue: true,
    });
    return result.value;
  }

  /** 소리가 실제로 진행될 때까지 기다린다. */
  async expectPlaying(title) {
    await eventually(
      async () => [await this.nowPlaying(), await this.isPlaying()],
      [title, true],
      `${title}이(가) 재생되어야 한다`,
    );
    const { currentTime } = await this.audio();
    await eventually(
      async () => (await this.audio()).currentTime > currentTime,
      true,
      `${title}의 재생 위치가 움직여야 한다`,
    );
  }

  /**
   * Windows의 미디어 컨트롤에 표시된 이 앱의 재생 정보. 재생하는 곡이 없으면 null이다.
   * `action`(play, pause, previous, next, seek)을 주면 미디어 컨트롤의 버튼을 먼저 누른다.
   */
  async mediaSession(action = "", position = 0) {
    const script = path.join(import.meta.dirname, "media-session.ps1");
    const { stdout } = await promisify(execFile)("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-File",
      script,
      "-AppId",
      identifier,
      "-Action",
      action,
      "-Position",
      String(position),
    ]);
    return JSON.parse(stdout);
  }

  /** 라이브러리 트리에 보이는 항목들. */
  tree() {
    return this.evaluate(() =>
      [...document.querySelectorAll(".MuiTreeItem-label")].map((label) => label.innerText),
    );
  }

  /** 트리의 폴더를 펼치거나 접는다. */
  toggleFolder(name) {
    return this.evaluate(
      (name) =>
        [...document.querySelectorAll(".MuiTreeItem-content")]
          .find((item) => item.innerText === name)
          .querySelector(".MuiTreeItem-iconContainer")
          .click(),
      name,
    );
  }

  /** 트리의 항목을 선택해 곡 목록에 띄운다. */
  selectFolder(name) {
    return this.evaluate(
      (name) =>
        [...document.querySelectorAll(".MuiTreeItem-content")]
          .find((item) => item.innerText === name)
          .click(),
      name,
    );
  }

  /** 트리에서 고른 항목으로 강조된 항목들. */
  selectedFolders() {
    return this.evaluate(() =>
      [...document.querySelectorAll(".MuiTreeItem-content")]
        .filter((item) => getComputedStyle(item).backgroundColor === "rgba(255, 255, 255, 0.2)")
        .map((item) => item.innerText),
    );
  }

  search(text) {
    return this.evaluate((text) => {
      const input = document.querySelector("input.MuiInputBase-input");
      input.value = text;
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }, text);
  }

  /** 검색창의 X를 누르고, 검색창에 남은 글자를 반환한다. */
  async clearSearch() {
    await this.clickWithMouse(".MuiInputAdornment-positionEnd");
    return this.evaluate(() => document.querySelector("input.MuiInputBase-input").value);
  }

  /** 곡 목록에 보이는 제목들. 테스트용 곡의 제목은 모두 track-으로 시작한다. */
  tracks() {
    return this.evaluate(() =>
      [...document.querySelectorAll("[data-item-index] button")].map((row) =>
        row.innerText.split("\n").find((text) => text.startsWith("track-")),
      ),
    );
  }

  /** 곡 목록에서 강조된 곡의 제목. */
  nowPlaying() {
    return this.evaluate(() =>
      [...document.querySelectorAll("[data-item-index] button")]
        .find((row) => getComputedStyle(row).backgroundColor === "rgba(255, 255, 255, 0.2)")
        ?.innerText.split("\n")
        .find((text) => text.startsWith("track-")),
    );
  }

  playTrack(title) {
    return this.evaluate(
      (title) =>
        [...document.querySelectorAll("[data-item-index] button")]
          .find((row) => row.innerText.split("\n").includes(title))
          .dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
      title,
    );
  }

  /** 곡 목록 위의 탭 이름들. 고른 탭은 대괄호로 감싼다. */
  tabs() {
    return this.evaluate(() =>
      [...document.querySelectorAll("[role=tab]")].map((tab) =>
        tab.ariaSelected === "true" ? `[${tab.innerText}]` : tab.innerText,
      ),
    );
  }

  /** 탭, 곡, 트리의 항목을 오른쪽 클릭한다. `name`이 null이면 재생 중인 곡의 커버를 누른다. */
  async openMenu(name) {
    await this.evaluate((name) => {
      const items = document.querySelectorAll(
        "[role=tab], [data-item-index] button, .MuiTreeItem-content",
      );
      const item =
        name === null
          ? document.querySelector(".MuiAvatar-root")
          : [...items].find((item) => item.innerText.split("\n").includes(name));
      const { left, top } = item.getBoundingClientRect();
      item.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: left + 5,
          clientY: top + 5,
        }),
      );
    }, name);
    await eventually(async () => (await this.menu()).length > 0, true);
  }

  /** 오른쪽 클릭한 메뉴에서 `action`을 고른다. */
  async chooseFromMenu(name, action) {
    await this.openMenu(name);
    await this.evaluate(
      (action) =>
        [...document.querySelectorAll("[role=menuitem]")]
          .find((item) => item.innerText === action)
          .click(),
      action,
    );
    await eventually(() => this.menu(), []);
  }

  /** 열려 있는 메뉴의 항목들. */
  menu() {
    return this.evaluate(() =>
      [...document.querySelectorAll("[role=menuitem]")].map((item) => item.innerText),
    );
  }

  /** 열린 대화상자의 이름 칸을 `name`으로 바꾼다. 대화상자가 열리면 기존 이름이 선택되어 있다. */
  async typeName(name) {
    const input = "[role=dialog] input";
    await eventually(
      () => this.evaluate((input) => document.activeElement?.matches(input), input),
      true,
    );
    await this.evaluate(() => document.activeElement.select());
    await this.send("Input.insertText", { text: name });
    await eventually(
      () => this.evaluate((input) => document.querySelector(input).value, input),
      name,
    );
  }

  /** 대화상자의 버튼을 누르고 닫힐 때까지 기다린다. */
  async confirmDialog(button) {
    await this.clickText(button);
    await eventually(
      () => this.evaluate(() => document.querySelector("[role=dialog]") === null),
      true,
    );
  }

  /** + 버튼으로 플레이리스트를 만든다. */
  async createPlaylist(name) {
    await this.click("add");
    await this.typeName(name);
    await this.confirmDialog("추가");
    await eventually(async () => (await this.tabs()).includes(`[${name}]`), true);
  }

  selectTab(name) {
    return this.evaluate(
      (name) =>
        [...document.querySelectorAll("[role=tab]")].find((tab) => tab.innerText === name).click(),
      name,
    );
  }

  /** 재생 위치를 곡의 맨 끝 근처로 옮겨 곧 끝나게 한다. */
  async skipToEnd() {
    const { result: prototype } = await this.send("Runtime.evaluate", {
      expression: "HTMLAudioElement.prototype",
    });
    const { objects } = await this.send("Runtime.queryObjects", {
      prototypeObjectId: prototype.objectId,
    });
    await this.send("Runtime.callFunctionOn", {
      objectId: objects.objectId,
      functionDeclaration: "function () { this[0].currentTime = this[0].duration - 0.5; }",
    });
  }

  /** 탭, 곡, 트리의 항목 안의 좌표. `ratio`가 0이면 왼쪽 위, 1이면 오른쪽 아래다. */
  #pointIn(name, ratio) {
    return this.evaluate(
      (name, ratio) => {
        const items = document.querySelectorAll(
          "[role=tab], [data-item-index] button, .MuiTreeItem-content",
        );
        const item =
          name === null
            ? document.querySelector("[data-drop-area=tracks]")
            : [...items].find((item) => item.innerText.split("\n").includes(name));
        const { left, top, width, height } = item.getBoundingClientRect();
        return { x: left + width * ratio, y: top + height * ratio };
      },
      name,
      ratio,
    );
  }

  /**
   * 항목을 마우스로 끌어 `target`의 `ratio` 위치에 놓는다. `target`이 null이면 곡 목록 영역이다.
   * 놓기 전에 `beforeDrop`을 실행한다.
   */
  async drag(name, target, ratio = 0.5, beforeDrop = async () => {}) {
    const mouse = (type, { x, y }) =>
      this.send("Input.dispatchMouseEvent", {
        type,
        x,
        y,
        button: "left",
        buttons: type === "mouseReleased" ? 0 : 1,
        clickCount: 1,
      });
    const from = await this.#pointIn(name, 0.5);
    const to = await this.#pointIn(target, ratio);
    await mouse("mousePressed", from);
    await mouse("mouseMoved", { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
    await mouse("mouseMoved", to);
    await beforeDrop();
    await mouse("mouseReleased", to);
    await eventually(() => this.#has("[data-drag-layer]"), false);
    // 앱은 놓는 순간의 클릭을 setTimeout으로 잠깐 무시한다. 다음 클릭까지 무시되지 않도록 기다린다.
    await this.evaluate(() => new Promise((resolve) => setTimeout(resolve)));
  }

  /** 끌고 있는 항목이 지금 위치에 놓일 수 있는지. */
  canDrop() {
    return this.#has("[data-drop-mark]");
  }

  #has(selector) {
    return this.evaluate((selector) => document.querySelector(selector) !== null, selector);
  }
}
