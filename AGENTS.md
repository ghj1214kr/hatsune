# Hatsune

Tauri v2(Rust) + React로 만든 데스크톱 음악 플레이어.

- `src/`: 화면과 재생. 소리는 프론트엔드의 `<audio>`로 재생하고, 상태는 `src/store/`의 jotai atom에 둔다.
- `src/utils/playingOrder.ts`: 셔플과 재생 중 편집을 반영하는 재생 순서 계산. `tests/unit/`에서 바로 불러 시험하므로 다른 모듈을 가져오지 않는다.
- `src-tauri/src/db.rs`, `src-tauri/src/db/`: 음악 폴더를 SQLite와 동기화한다. LGPL 코드를 포팅한 것이므로 맨 위의 출처와 라이선스 안내를 지우지 않는다.
- `src-tauri/src/media_controls.rs`: Windows 미디어 컨트롤. WebView2가 중복으로 등록하지 않도록 `tauri.conf.json`의 `additionalBrowserArgs`에서 `HardwareMediaKeyHandling`을 꺼 두었다.
- `src-tauri/migrations/`: DB 구조. 이미 커밋된 파일은 고치지 말고 새 파일을 추가한다. 내용이 바뀌면 기존 사용자의 DB를 열 수 없다.

## 검사

CI가 없으므로 변경한 뒤 직접 실행한다.

| 명령                                                 | 내용                       |
| ---------------------------------------------------- | -------------------------- |
| `yarn lint`, `yarn fmt`, `yarn tsc`                  | 린트, 포맷, 타입 검사      |
| `cargo fmt`, `cargo clippy` (`src-tauri/`에서)       | Rust 포맷과 린트           |
| `yarn test:rust`                                     | Rust 단위 테스트           |
| `yarn test:unit`                                     | 재생 순서 계산 단위 테스트 |
| `yarn test:e2e`                                      | 화면 테스트 (Windows 전용) |
| `yarn test:e2e playback`, `yarn test:e2e --no-build` | 일부만, 다시 빌드하지 않고 |

## 화면 테스트

`tests/e2e/`에 있다. 앱을 실제로 빌드해 실행하고 WebView2의 디버깅 포트로 조작한다.

- 앱 ID와 빌드 폴더가 따로라서 설치된 앱과 그 데이터에는 영향을 주지 않는다. 창을 숨긴 채 실행하므로 테스트 중에도 컴퓨터를 쓸 수 있다.
- 화면을 조작하고 읽는 함수는 `app.mjs`에 모여 있다. 화면 구조가 바뀌면 이 파일을 먼저 고친다.
- 화면은 늦게 바뀌므로 값을 바로 비교하지 말고 `eventually()`로 기다린다.
- 화면을 눈으로 확인하려면 테스트 안에서 `app.screenshot(파일)`을 부른다.
- 동작을 바꾸면 관련 테스트도 함께 고치고, 버그를 고치면 재현하는 테스트를 추가한다.

## 커밋

기능별로 나누고 메시지는 영어로 쓴다.
