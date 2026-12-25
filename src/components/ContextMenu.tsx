import { Menu, ThemeProvider } from "@mui/material";

import { whiteTheme } from "../utils/theme";

export type MenuPosition = { left: number; top: number };

type Props = {
  /** 마우스 오른쪽 버튼을 누른 위치. 메뉴를 닫으면 null이다. */
  position: MenuPosition | null;
  onClose: () => void;
  children: React.ReactNode;
};

export const ContextMenu: React.FC<Props> = (props: Props) => (
  <ThemeProvider theme={whiteTheme}>
    <Menu
      open={props.position !== null}
      onClose={props.onClose}
      anchorReference={"anchorPosition"}
      anchorPosition={props.position ?? undefined}
      slotProps={{
        root: { onContextMenu: props.onClose },
        paper: { sx: { maxWidth: "320px", maxHeight: "60vh" } },
        list: { dense: true },
      }}
    >
      {props.children}
    </Menu>
  </ThemeProvider>
);
