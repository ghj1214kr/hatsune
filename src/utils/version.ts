/** `0.4.0`이나 `v0.4.0` 형태의 버전을 비교한다. 형태가 다른 버전은 새 버전으로 보지 않는다. */
export const isNewerVersion = (candidate: string, current: string): boolean => {
  const parse = (version: string) =>
    version
      .match(/^v?(\d+)\.(\d+)\.(\d+)$/)
      ?.slice(1)
      .map(Number);
  const candidateParts = parse(candidate);
  const currentParts = parse(current);
  if (!candidateParts || !currentParts) {
    return false;
  }
  const index = candidateParts.findIndex((part, i) => part !== currentParts[i]);
  return index >= 0 && candidateParts[index] > currentParts[index];
};
