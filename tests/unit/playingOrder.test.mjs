import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildPlayingOrder,
  shuffleIndexList,
  updatePlayingOrder,
} from "../../src/utils/playingOrder.ts";

const list = (names) => [...names].map((path) => ({ path }));
const names = (tracks) => tracks.map((track) => track.path).join("");
const playOrder = ({ tracks, indexList }) => indexList.map((index) => tracks[index].path).join("");
const currentTrack = ({ tracks, indexList, position }) => tracks[indexList[position]];

const start = (names, current, shuffle) => {
  const tracks = list(names);
  return { tracks, ...buildPlayingOrder(tracks.length, names.indexOf(current), shuffle) };
};
const update = (state, names, shuffle) =>
  updatePlayingOrder(state.tracks, state, list(names), shuffle);

test("셔플이 아니면 목록 순서를 따르고 현재 곡을 유지한다", () => {
  const before = start("abc", "b", false);
  const after = update(before, "xabcy", false);
  assert.equal(playOrder(after), "xabcy");
  assert.equal(currentTrack(after), currentTrack(before));
});

test("빠진 현재 곡은 다음 곡 앞에 남아 있다가 곡이 넘어가면 사라진다", () => {
  const removed = update(start("abcd", "b", false), "ad", false);
  assert.equal(playOrder(removed), "abd");
  assert.equal(currentTrack(removed).path, "b");
  assert.equal(playOrder(update(removed, "ade", false)), "abde");

  const moved = update({ ...removed, position: removed.position + 1 }, "ad", false);
  assert.equal(playOrder(moved), "ad");
  assert.equal(currentTrack(moved).path, "d");
});

test("마지막 곡이 빠지면 맨 뒤에 남고, 모두 빠지면 현재 곡만 남는다", () => {
  assert.equal(playOrder(update(start("abc", "c", false), "ab", false)), "abc");
  for (const shuffle of [false, true]) {
    const emptied = update(start("abc", "b", shuffle), "", shuffle);
    assert.equal(playOrder(emptied), "b");
    assert.equal(currentTrack(emptied).path, "b");
  }
});

test("순서를 바꾸면 현재 곡 다음부터 새 순서를 따른다", () => {
  const moved = update(start("abcd", "b", false), "cbda", false);
  assert.equal(playOrder(moved), "cbda");
  assert.equal(moved.position, 1);
});

test("범위를 벗어난 곡 번호와 빈 목록을 처리한다", () => {
  for (const shuffle of [false, true]) {
    assert.deepEqual(buildPlayingOrder(0, 3, shuffle), { indexList: [], position: 0 });
    const { indexList, position } = buildPlayingOrder(3, 7, shuffle);
    assert.equal(indexList[position], 0);
    assert.equal(update(start("", "", shuffle), "ab", shuffle).tracks.length, 2);
  }
});

test("셔플 중에 무엇을 바꿔도 현재 곡과 남은 순서가 유지된다", () => {
  const all = "abcdefgh";
  // 곡을 넣고 빼는 것뿐 아니라 순서를 바꾸는 경우도 포함한다.
  const pick = () =>
    shuffleIndexList([...all])
      .filter(() => Math.random() < 0.5)
      .join("");

  for (let round = 0; round < 20_000; round++) {
    const names1 = pick() || "a";
    let state = start(names1, names1[0], true);
    state.position = Math.floor(Math.random() * state.indexList.length);

    // 이어서 여러 번 바꿔도 깨지지 않아야 한다.
    for (let step = 0; step < 3; step++) {
      const previous = state;
      const wanted = pick();
      state = update(previous, wanted, true);
      const current = currentTrack(state);
      assert.equal(current, currentTrack(previous));

      const expected = new Set([...wanted, current.path]);
      const length = expected.size;
      const order = playOrder(state);
      assert.equal(names(state.tracks).replace(current.path, ""), wanted.replace(current.path, ""));
      assert.equal(order.length, 2 * length - 1);
      assert.deepEqual(new Set(order.slice(0, length)), expected);
      assert.deepEqual(new Set(order.slice(length - 1)), expected);

      // 앞으로 나올 곡은 빠진 곡만 사라지고 순서는 그대로다.
      if (previous.position >= (previous.indexList.length - 1) / 2) {
        const upcoming = (state, names) =>
          [...playOrder(state)].slice(state.position + 1).filter((name) => names.has(name));
        const known = new Set(names(previous.tracks));
        assert.deepEqual(upcoming(state, known), upcoming(previous, expected));
      }
      // 새로 넣은 곡은 앞으로 반드시 나온다.
      for (const name of wanted) {
        if (!names(previous.tracks).includes(name)) {
          assert.ok(order.slice(state.position + 1).includes(name));
        }
      }
    }
  }
});
