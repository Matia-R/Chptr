import type { Mark } from "@tiptap/pm/model";

export type ThesaurusSession = {
  from: number;
  to: number;
  original: string;
  candidates: string[];
  index: number;
  marks: readonly Mark[];
  id?: string;
};

export type ThesaurusNotice = {
  kind: "loading" | "empty" | "unavailable";
  from: number;
  to: number;
  word: string;
  message?: string;
};

export type ThesaurusPluginState = {
  session: ThesaurusSession | null;
  notice?: ThesaurusNotice | null;
};

export const THESAURUS_META = "chptr-thesaurus";
