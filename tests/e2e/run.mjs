// 테스트용 앱을 빌드하고 화면 테스트를 실행한다.
//
//   yarn test:e2e                     전체
//   yarn test:e2e playback library    일부 파일만
//   yarn test:e2e --no-build          다시 빌드하지 않고 실행 (테스트만 고쳤을 때)
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const TESTS = import.meta.dirname;
const ROOT = path.resolve(TESTS, "../..");
// 개발 중인 앱이 실행되고 있어도 빌드할 수 있도록 결과물을 따로 둔다.
const TARGET = path.join(ROOT, "src-tauri/target/e2e");

const run = (args, env = {}) => {
  const { status } = spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: "inherit",
  });
  if (status !== 0) {
    process.exit(status ?? 1);
  }
};

if (process.platform !== "win32") {
  console.error(
    "화면 테스트는 WebView2의 디버깅 포트를 사용하므로 Windows에서만 실행할 수 있습니다.",
  );
  process.exit(1);
}

const args = process.argv.slice(2);
const names = args.filter((arg) => !arg.startsWith("--"));
const files = fs
  .readdirSync(TESTS)
  .filter((file) => file.endsWith(".test.mjs"))
  .filter((file) => names.length === 0 || names.includes(file.replace(".test.mjs", "")))
  .map((file) => path.join(TESTS, file));
if (files.length === 0) {
  console.error(`테스트를 찾을 수 없습니다: ${names.join(", ")}`);
  process.exit(1);
}

if (!args.includes("--no-build")) {
  const readConfig = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), "utf8"));
  const { windows } = readConfig("src-tauri/tauri.conf.json").app;
  const config = {
    ...readConfig("tests/e2e/tauri.conf.json"),
    // 테스트하는 동안 컴퓨터를 계속 쓸 수 있도록 창을 숨긴다.
    app: {
      windows: windows.map((window) => ({ ...window, visible: false, focus: false })),
    },
  };
  const build = ["build", "--debug", "--no-bundle", "--ci", "--config", JSON.stringify(config)];
  run(["node_modules/@tauri-apps/cli/tauri.js", ...build], {
    CARGO_TARGET_DIR: TARGET,
    // 디버그 정보를 빼면 빌드 결과물이 훨씬 작아진다.
    CARGO_PROFILE_DEV_DEBUG: "0",
  });
}

// 모든 테스트가 같은 앱 데이터 폴더를 쓰므로 한 번에 하나씩 실행한다.
run(["--test", "--test-concurrency=1", "--test-reporter=spec", ...files], {
  HATSUNE_E2E_EXE: path.join(TARGET, "debug/hatsune.exe"),
});
