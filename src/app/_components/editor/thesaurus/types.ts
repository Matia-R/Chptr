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

export type ThesaurusPluginState = {
  session: ThesaurusSession | null;
};

export const THESAURUS_META = "chptr-thesaurus";
