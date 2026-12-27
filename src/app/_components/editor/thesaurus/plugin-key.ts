import { PluginKey } from "@tiptap/pm/state";

import type { ThesaurusPluginState } from "./types.ts";

export const thesaurusPluginKey = new PluginKey<ThesaurusPluginState>(
  "chptr-thesaurus",
);
