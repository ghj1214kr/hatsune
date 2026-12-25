import React from "react";
import { Box, Button, createTheme, Stack, ThemeProvider, Typography } from "@mui/material";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { load } from "@tauri-apps/plugin-store";

// 앱 상태(store)를 읽다가 실패했을 수 있으므로 이 파일에서는 store를 가져오지 않는다.
const theme = createTheme({
  palette: { mode: "dark", primary: { main: "#39c5bb" } },
  typography: { fontFamily: "'Pretendard JP Variable', sans-serif" },
});

const resetSavedState = async () => {
  const store = await load("config.json", { defaults: {}, autoSave: false });
  await store.clear();
  await store.save();
};

type Props = {
  error: unknown;
};

export const ErrorScreen: React.FC<Props> = (props: Props) => {
  const [resetError, setResetError] = React.useState<unknown>();

  const messages = [props.error, resetError]
    .filter((error) => error !== undefined)
    .map((error) => (error instanceof Error ? error.message : String(error)));

  return (
    <ThemeProvider theme={theme}>
      <Stack
        data-tauri-drag-region
        spacing={2}
        sx={{
          position: "fixed",
          inset: 0,
          padding: 4,
          justifyContent: "center",
          backgroundColor: "#222",
          color: "#fff",
        }}
      >
        <Typography variant="h5">문제가 발생해 화면을 표시할 수 없습니다</Typography>
        <Box
          component="pre"
          sx={{
            margin: 0,
            padding: 2,
            maxHeight: "40vh",
            overflow: "auto",
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            userSelect: "text",
            backgroundColor: "#0006",
          }}
        >
          {messages.join("\n")}
        </Box>
        <Typography variant="body2">
          다시 시도해도 같은 문제가 생기면 저장된 상태를 초기화해 보세요. 마지막 재생 곡, 반복·셔플,
          펼친 폴더 정보만 지워지고 라이브러리와 음악 파일은 그대로 유지됩니다.
        </Typography>
        <Stack direction="row" spacing={1}>
          <Button variant="contained" onClick={() => location.reload()}>
            다시 시도
          </Button>
          <Button
            onClick={() => {
              resetSavedState().then(() => location.reload(), setResetError);
            }}
          >
            저장된 상태 초기화
          </Button>
          <Button color="inherit" onClick={() => getCurrentWindow().close()}>
            닫기
          </Button>
        </Stack>
      </Stack>
    </ThemeProvider>
  );
};

type BoundaryState = {
  failure?: { error: unknown };
};

export class ErrorBoundary extends React.Component<React.PropsWithChildren, BoundaryState> {
  state: BoundaryState = {};

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { failure: { error } };
  }

  render() {
    return this.state.failure ? (
      <ErrorScreen error={this.state.failure.error} />
    ) : (
      this.props.children
    );
  }
}
