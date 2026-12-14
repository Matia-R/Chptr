"use client";

import { create } from "zustand";

/** Sub-screens of the account settings surface (drill-down views on mobile). */
export type AccountSettingsView =
  | "main"
  | "profile"
  | "author_name"
  | "username"
  | "bio"
  | "password";

/** Profile text fields that edit on their own mobile screen. */
export type AccountProfileField = "author_name" | "username" | "bio";

interface AccountSettingsState {
  isOpen: boolean;
  view: AccountSettingsView;
  setOpen: (open: boolean) => void;
  setView: (view: AccountSettingsView) => void;
  open: () => void;
  close: () => void;
}

export const useAccountSettingsStore = create<AccountSettingsState>((set) => ({
  isOpen: false,
  view: "main",
  setOpen: (open: boolean) =>
    set(open ? { isOpen: true } : { isOpen: false, view: "main" }),
  setView: (view: AccountSettingsView) => set({ view }),
  open: () => set({ isOpen: true, view: "main" }),
  close: () => set({ isOpen: false, view: "main" }),
}));
