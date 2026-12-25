import assert from "node:assert/strict";
import { test } from "node:test";
import { isNewerVersion } from "../../src/utils/version.ts";

test("버전을 숫자로 비교한다", () => {
  assert.ok(isNewerVersion("0.4.1", "0.4.0"));
  assert.ok(isNewerVersion("0.10.0", "0.9.9"));
  assert.ok(isNewerVersion("v1.0.0", "0.99.0"));
  assert.ok(!isNewerVersion("0.4.0", "0.4.0"));
  assert.ok(!isNewerVersion("0.3.1", "0.4.0"));
  assert.ok(!isNewerVersion("0.9.9", "0.10.0"));
});

test("알 수 없는 형태는 새 버전으로 보지 않는다", () => {
  assert.ok(!isNewerVersion("nightly", "0.4.0"));
  assert.ok(!isNewerVersion("1.0.0-beta.1", "0.4.0"));
});
