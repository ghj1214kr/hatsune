export const durationStr = (duration: number) => {
  const min = Math.floor(duration / 60) + ":";
  let sec: number | string = Math.round(duration) % 60;
  if (sec < 10) {
    sec = "0" + sec;
  }
  return min + sec;
};

export const durationArray = (duration: number) => {
  const min = Math.floor(duration / 60).toString();
  let sec: number | string = Math.round(duration) % 60;
  if (sec < 10) {
    sec = "0" + sec;
  }
  return [min, sec.toString()];
};
