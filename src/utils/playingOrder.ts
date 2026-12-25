// 재생 목록의 순서를 계산한다. 화면과 무관한 함수만 두어 tests/unit에서 바로 시험한다.

export type PlayingOrder = {
  /**
   * 재생할 순서대로 나열한 곡의 번호.
   *
   * 셔플이 아니면 0부터 차례대로다. 셔플이면 가운데 곡을 공유하는 두 순열을 이어 붙인 것이어서
   * (곡이 n개면 길이는 2n - 1), 앞쪽 n개와 뒤쪽 n개에 모든 곡이 한 번씩 들어 있다.
   */
  indexList: number[];
  /** 현재 곡이 indexList에서 몇 번째인지. */
  position: number;
};

type Track = { path: string };

const range = (length: number) => [...Array(length).keys()];

export const shuffleIndexList = (indexList: number[]) => {
  for (let i = indexList.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [indexList[i], indexList[j]] = [indexList[j], indexList[i]];
  }
  return indexList;
};

/** `current`번째 곡부터 재생하는 새 순서를 만든다. */
export const buildPlayingOrder = (
  length: number,
  current: number,
  shuffle: boolean,
): PlayingOrder => {
  if (length === 0) {
    return { indexList: [], position: 0 };
  }
  const first = current >= 0 && current < length ? current : 0;
  if (!shuffle) {
    return { indexList: range(length), position: first };
  }
  const others = range(length).filter((index) => index !== first);
  return {
    indexList: [...shuffleIndexList(others.slice()), first, ...shuffleIndexList(others.slice())],
    position: length - 1,
  };
};

/** `added`를 `list`의 `start`번째 이후 아무 곳에나 하나씩 끼워 넣는다. */
const insertRandomly = (list: number[], added: number[], start: number) => {
  for (const index of added) {
    list.splice(start + Math.floor(Math.random() * (list.length - start + 1)), 0, index);
  }
};

/**
 * 재생 중인 목록이 `newTracks`로 바뀌었을 때 현재 곡과 순서를 유지한 채 반영한다.
 *
 * 현재 곡의 객체는 그대로 둔다. 새 객체로 바꾸면 곡이 처음부터 다시 재생된다. 현재 곡이 빠졌으면
 * 다음 곡으로 넘어갈 수 있도록 원래 자리에 남겨 두므로, 곡이 넘어간 뒤 다시 호출해야 목록에서 사라진다.
 */
export const updatePlayingOrder = <T extends Track>(
  tracks: T[],
  { indexList, position }: PlayingOrder,
  newTracks: T[],
  shuffle: boolean,
): PlayingOrder & { tracks: T[] } => {
  const oldCurrent = indexList[position];
  const currentTrack = tracks[oldCurrent];
  if (currentTrack === undefined) {
    return { tracks: newTracks, ...buildPlayingOrder(newTracks.length, 0, shuffle) };
  }

  const updated = newTracks.slice();
  const newIndexes = new Map(newTracks.map((track, index) => [track.path, index]));
  const sameIndex = newIndexes.get(currentTrack.path);
  if (sameIndex !== undefined) {
    updated[sameIndex] = currentTrack;
  } else {
    const next = tracks.slice(oldCurrent + 1).find((track) => newIndexes.has(track.path));
    updated.splice(next ? newIndexes.get(next.path)! : updated.length, 0, currentTrack);
    updated.forEach((track, index) => newIndexes.set(track.path, index));
  }
  const current = newIndexes.get(currentTrack.path)!;
  if (!shuffle) {
    return { tracks: updated, ...buildPlayingOrder(updated.length, current, false) };
  }

  const toNewIndexes = (list: number[]) =>
    list.map((index) => newIndexes.get(tracks[index].path)).filter((index) => index !== undefined);
  const center = (indexList.length - 1) / 2;
  let before = toNewIndexes(indexList.slice(0, center));
  let after = toNewIndexes(indexList.slice(center + 1));
  let [middle] = toNewIndexes([indexList[center]]);
  if (middle === undefined) {
    // 가운데 곡이 빠지면 옆의 곡을 대신 쓴다. 앞으로 나올 곡의 순서가 바뀌지 않는 쪽에서 고른다.
    middle = position < center ? before[before.length - 1] : after[0];
    before = before.filter((index) => index !== middle);
    after = after.filter((index) => index !== middle);
  }

  // 새 곡은 앞으로 나올 순서에 들어가야 하므로, 현재 곡이 있는 쪽에서는 현재 곡보다 뒤에 넣는다.
  const oldPaths = new Set(tracks.map((track) => track.path));
  const added = range(updated.length).filter((index) => !oldPaths.has(updated[index].path));
  insertRandomly(before, added, position < center ? before.indexOf(current) + 1 : 0);
  insertRandomly(after, added, position > center ? after.indexOf(current) + 1 : 0);

  let newPosition = before.length;
  if (current !== middle) {
    newPosition =
      position < center ? before.indexOf(current) : before.length + 1 + after.indexOf(current);
  }
  return { tracks: updated, indexList: [...before, middle, ...after], position: newPosition };
};
