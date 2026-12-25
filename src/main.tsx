import React from "react";
import ReactDOM from "react-dom/client";
import { ErrorBoundary, ErrorScreen } from "./components/ErrorScreen";

const root = ReactDOM.createRoot(document.getElementById("root") as HTMLElement);
const render = (children: React.ReactNode) =>
  root.render(<React.StrictMode>{children}</React.StrictMode>);

// 저장된 상태는 모듈을 불러오는 동안 읽으므로, 실패를 잡으려면 동적으로 불러와야 한다.
import("./App").then(
  ({ App }) =>
    render(
      <ErrorBoundary>
        <App />
      </ErrorBoundary>,
    ),
  (error: unknown) => {
    console.error(error);
    render(<ErrorScreen error={error} />);
  },
);
