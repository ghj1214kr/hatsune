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

// const insertAlbumHeader = (library: PlaylistItem[], index: number): void => {
//   const trackObject = library[index];
//   if (trackObject !== null && trackObject.album !== null) {
//     library.splice(index, 0, {
//       ...trackObject,
//       path:
//         trackObject.path.substring(0, trackObject.path.lastIndexOf(sep)) +
//         trackObject.album,
//       isAlbumHeader: true,
//       firstTrackPath: trackObject.path,
//     });
//   }
// };

// export const buildLibraryPlaylist = (trackList: PlaylistItem[]) => {
//   const maxIndex = trackList.length - 1;
//   let pathAndAlbum =
//     dirname(trackList[maxIndex].path) + trackList[maxIndex].album;

//   for (let index = trackList.length - 1; index >= 0; index--) {
//     const currentPathAndAlbum =
//       dirname(trackList[index].path) + trackList[index].album;
//     if (pathAndAlbum !== currentPathAndAlbum) {
//       insertAlbumHeader(trackList, index + 1);
//       pathAndAlbum = currentPathAndAlbum;
//       if (index === 0) {
//         insertAlbumHeader(trackList, 0);
//       }
//     } else if (index === 0) {
//       insertAlbumHeader(trackList, 0);
//     }
//   }

//   return trackList;
// };

export const collator = new Intl.Collator("ja", {
  numeric: true,
  sensitivity: "base",
});
