# Hatsune

[English](README.md) | 한국어

[Tauri](https://tauri.app/)와 React로 만든 데스크톱 음악 플레이어입니다.

## 기능

- 음악 폴더를 트리로 보고 검색합니다. 파일이 바뀌면 자동으로 반영됩니다.
- MP3, AAC(M4A, MP4), FLAC, Ogg Vorbis, Opus, WAV 파일을 재생합니다.
- 플레이리스트를 만들고, 곡과 폴더와 탭을 끌어서 채우거나 순서를 바꿉니다.
- 셔플과 한 곡 반복을 지원하고, 다시 켜면 마지막으로 듣던 곡이 돌아옵니다.
- 창을 항상 위에 떠 있는 작은 플레이어로 줄일 수 있습니다.
- Windows 미디어 컨트롤에 재생 중인 곡이 표시되고, 미디어 키로 조작할 수 있습니다.
- 키보드 단축키로 재생을 조작합니다.
- 시작할 때 GitHub에서 새 버전이 있는지 확인해 알려줍니다.

Windows에서 개발하고 시험합니다. 다른 운영체제에서는 시험하지 않았습니다.

## 키보드 단축키

| 키                                 | 동작                 |
| ---------------------------------- | -------------------- |
| <kbd>Space</kbd>, <kbd>Enter</kbd> | 재생 / 일시정지      |
| <kbd>,</kbd> / <kbd>.</kbd>        | 이전 곡 / 다음 곡    |
| <kbd>←</kbd> / <kbd>→</kbd>        | 5초 뒤로 / 앞으로    |
| <kbd>↑</kbd> / <kbd>↓</kbd>        | 볼륨 올리기 / 내리기 |
| <kbd>M</kbd>                       | 음소거               |
| <kbd>S</kbd>                       | 셔플                 |
| <kbd>L</kbd>                       | 한 곡 반복           |

라이브러리 트리에서는 방향키와 <kbd>Enter</kbd>로 폴더를 옮겨 다니고 펼칩니다.

## 내려받기

[릴리스](https://github.com/ghj1214kr/hatsune/releases)의 0.3.1까지는 Electron으로 만든 이전 버전입니다. 이 버전은 아직 릴리스하지 않았으므로 직접 빌드해야 합니다.

## 빌드

[Tauri에 필요한 프로그램](https://tauri.app/start/prerequisites/), [Node.js](https://nodejs.org/), [Yarn 1](https://classic.yarnpkg.com/)을 설치한 뒤 실행하세요.

```bash
yarn              # 의존성 설치
yarn tauri dev    # 개발 모드로 시작
yarn tauri build  # 앱과 설치 파일 빌드
```

`yarn test`로 모든 테스트를 실행합니다. 화면 테스트는 Windows에서만 실행됩니다.

## 출처

라이브러리 동기화 모듈([`src-tauri/src/db.rs`](src-tauri/src/db.rs), [`src-tauri/src/db/`](src-tauri/src/db))은 Zorian Medwid([misterhat](https://github.com/misterhat))의 [sync-music-db](https://github.com/misterhat/sync-music-db)를 TypeScript로 옮긴 포크 [sync-music-db-bs3](https://github.com/ghj1214kr/sync-music-db-bs3)을 다시 Rust로 포팅한 것입니다.

sync-music-db는 GNU LGPL 버전 3 이상으로 배포되며, 이 모듈도 같은 라이선스를 따릅니다. 안내와 라이선스 전문은 [`licenses/sync-music-db/`](licenses/sync-music-db)에 있고, 앱을 설치할 때 함께 설치됩니다.

## 라이선스

위의 라이브러리 동기화 모듈을 제외한 나머지는 [MIT](LICENSE) 라이선스를 따릅니다.
