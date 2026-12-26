import { PluginKey } from "@tiptap/pm/state";

import type { ThesaurusPluginState } from "./types";

export const thesaurusPluginKey = new PluginKey<ThesaurusPluginState>(
  "chptr-thesaurus",
);
