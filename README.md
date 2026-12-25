# Hatsune

English | [한국어](README_ko.md)

Desktop music player made with [Tauri](https://tauri.app/) and React.

## Features

- Browse and search your music folders as a tree. Changes to the files show up automatically.
- Play MP3, AAC (M4A, MP4), FLAC, Ogg Vorbis, Opus and WAV files.
- Make playlists, and drag tracks, folders and tabs to fill and reorder them.
- Shuffle, repeat one track, and pick up where you left off after a restart.
- Shrink the window to a small always-on-top player.
- See the playing track in the Windows media controls and use the media keys.
- Control playback from the keyboard.
- Check GitHub for a new version at startup and let you know.

It is developed and tested on Windows. Other platforms are untested.

## Keyboard shortcuts

| Key                                | Action                            |
| ---------------------------------- | --------------------------------- |
| <kbd>Space</kbd>, <kbd>Enter</kbd> | Play / pause                      |
| <kbd>,</kbd> / <kbd>.</kbd>        | Previous / next track             |
| <kbd>←</kbd> / <kbd>→</kbd>        | Seek 5 seconds backward / forward |
| <kbd>↑</kbd> / <kbd>↓</kbd>        | Volume up / down                  |
| <kbd>M</kbd>                       | Mute                              |
| <kbd>S</kbd>                       | Shuffle                           |
| <kbd>L</kbd>                       | Repeat one track                  |

In the library tree, the arrow keys and <kbd>Enter</kbd> move between folders and expand them instead.

## Download

[Releases](https://github.com/ghj1214kr/hatsune/releases) up to 0.3.1 are the previous version, made with Electron. This version has not been released yet, so build it from source.

## Build

Install the [Tauri prerequisites](https://tauri.app/start/prerequisites/), [Node.js](https://nodejs.org/) and [Yarn 1](https://classic.yarnpkg.com/), then run:

```bash
yarn              # install dependencies
yarn tauri dev    # start in development mode
yarn tauri build  # build the app and its installers
```

`yarn test` runs all tests. The end-to-end tests only run on Windows.

## Credits

The library sync module ([`src-tauri/src/db.rs`](src-tauri/src/db.rs) and [`src-tauri/src/db/`](src-tauri/src/db)) is a Rust port of [sync-music-db](https://github.com/misterhat/sync-music-db) by Zorian Medwid ([misterhat](https://github.com/misterhat)), by way of the TypeScript fork [sync-music-db-bs3](https://github.com/ghj1214kr/sync-music-db-bs3).

sync-music-db is licensed under the GNU LGPL, version 3 or later, and so is this module. The notice and license texts are in [`licenses/sync-music-db/`](licenses/sync-music-db) and are installed with the app.

## License

[MIT](LICENSE), except for the library sync module described above.
