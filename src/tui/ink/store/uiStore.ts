// UIStore - zustand store quản lý trạng thái giao diện TUI (overlay, modal, theme, v.v.)
// Thay vì prop drilling qua từng component App, các state UI chung được để ở đây.

import { create, type StateCreator } from "zustand";
import { devtools } from "zustand/middleware";

export type OverlayKind =
  | "none"
  | "model"
  | "session"
  | "settings"
  | "theme"
  | "thinking"
  | "help"
  | "login"
  | "tree"
  | "fork"
  | "trust"
  | "confirm"
  | "alert";

export interface UIState {
  // Overlay
  overlay: OverlayKind;
  overlayProps: Record<string, unknown>;
  setOverlay: (kind: OverlayKind, props?: Record<string, unknown>) => void;
  closeOverlay: () => void;

  // Modal / dialog
  modalOpen: boolean;
  modalTitle: string;
  modalContent: string;
  modalOnConfirm: (() => void) | null;
  modalOnCancel: (() => void) | null;
  openModal: (title: string, content: string, onConfirm?: () => void, onCancel?: () => void) => void;
  closeModal: () => void;

  // Theme
  theme: "dark" | "light";
  setTheme: (theme: "dark" | "light") => void;

  // Notification / toast
  toasts: Array<{ id: string; message: string; type: "info" | "success" | "error" | "warning" }>;
  addToast: (message: string, type?: "info" | "success" | "error" | "warning") => void;
  removeToast: (id: string) => void;

  // Focus scope
  activeFocusId: string | null;
  setActiveFocusId: (id: string | null) => void;
}

const ID_SLICE_START = 2;
const ID_SLICE_END = 9;
const RADIX_36 = 36;

const generateId = () => Math.random().toString(RADIX_36).slice(ID_SLICE_START, ID_SLICE_END);

type UISlice<K extends keyof UIState> = StateCreator<UIState, [], [], Pick<UIState, K>>;

const createOverlaySlice: UISlice<"overlay" | "overlayProps" | "setOverlay" | "closeOverlay"> = (set) => ({
  overlay: "none",
  overlayProps: {},
  setOverlay: (kind: OverlayKind, props?: Record<string, unknown>) =>
    set({ overlay: kind, overlayProps: props ?? {} }),
  closeOverlay: () => set({ overlay: "none", overlayProps: {} }),
});

const createModalSlice: UISlice<
  "modalOpen" | "modalTitle" | "modalContent" | "modalOnConfirm" | "modalOnCancel" | "openModal" | "closeModal"
> = (set) => ({
  modalOpen: false,
  modalTitle: "",
  modalContent: "",
  modalOnConfirm: null,
  modalOnCancel: null,
  openModal: (
    title: string,
    content: string,
    onConfirm?: () => void,
    onCancel?: () => void,
  ) =>
    set({
      modalOpen: true,
      modalTitle: title,
      modalContent: content,
      modalOnConfirm: onConfirm ?? null,
      modalOnCancel: onCancel ?? null,
    }),
  closeModal: () =>
    set({
      modalOpen: false,
      modalTitle: "",
      modalContent: "",
      modalOnConfirm: null,
      modalOnCancel: null,
    }),
});

const createThemeSlice: UISlice<"theme" | "setTheme"> = (set) => ({
  theme: "dark" as const,
  setTheme: (theme: "dark" | "light") => set({ theme }),
});

const createToastSlice: UISlice<"toasts" | "addToast" | "removeToast"> = (set) => ({
  toasts: [] as Array<{ id: string; message: string; type: "info" | "success" | "error" | "warning"; createdAt: number }>,
  addToast: (
    message: string,
    type?: "info" | "success" | "error" | "warning",
  ) =>
    set((state: UIState) => ({
      toasts: [
        ...state.toasts,
        { id: generateId(), message, type: type ?? "info", createdAt: Date.now() },
      ],
    })),
  removeToast: (id: string) =>
    set((state: UIState) => ({ toasts: state.toasts.filter((t) => t.id !== id) })),
});

const createFocusSlice: UISlice<"activeFocusId" | "setActiveFocusId"> = (set) => ({
  activeFocusId: null as string | null,
  setActiveFocusId: (id: string | null) => {
    set({ activeFocusId: id });
  },
});

export const useUIStore = create<UIState>()(
  devtools((set, get, api) => ({
    ...createOverlaySlice(set, get, api),
    ...createModalSlice(set, get, api),
    ...createThemeSlice(set, get, api),
    ...createToastSlice(set, get, api),
    ...createFocusSlice(set, get, api),
  })),
);

export default useUIStore;
