"use client";

import { BlockNoteView } from "@blocknote/shadcn";
import "~/app/_components/article/article.css";
import "./style.css";
import "~/app/_components/article/editor-article.css";
// Do not import @blocknote/core/fonts/inter.css. Those @font-face rules use the
// literal family name "Inter" with no font-display (Safari treats that as a
// block period). Injecting them when this dynamic chunk first loads blanks
// every UI glyph that resolves through Inter — header title + Aa — for a
// frame while the ⋮ SVG stays put. next/font already provides Inter via
// --font-inter; style.css points BlockNote at that.
import dynamic from "next/dynamic";
import { useTheme } from "next-themes";
import { useCallback, useEffect, useRef, useState } from "react";
import { BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { en } from "@blocknote/core/locales";
import { SuggestionMenuController, useCreateBlockNote } from "@blocknote/react";

import { Alert } from "./custom-blocks/Alert";
import { AiPromptInput } from "./custom-blocks/AiPromptInput";
import type * as Y from "yjs";
import { renderCursor } from "./cursor-renderer";
import {
  supportedLanguages,
  createCodeBlockHighlighter,
} from "./codeBlockSyntaxHighlighter";
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from "~/app/_components/popover";
import { DocumentEditorTitle } from "./document-editor-title";
import { EditorFormattingToolbar } from "./formatting-toolbar";
import { EditorSlashMenu } from "./slash-menu";
import { useDocumentEditorStore } from "./document-editor-store";
import { useDocumentFont } from "~/hooks/use-document-font";
import { documentFontStyle } from "~/lib/document-fonts";
import { cn } from "~/lib/utils";
import { useThesaurus } from "./thesaurus/use-thesaurus";

type Theme = "light" | "dark" | "system";

interface CollaborationProvider {
  awareness: unknown;
  destroy?: () => void;
}

interface EditorProps {
  userName: string;
  userColor: string;
  ydoc: Y.Doc;
  provider: CollaborationProvider;
  editable?: boolean;
}

const ThesaurusInspector =
  process.env.NODE_ENV === "development"
    ? dynamic(
        () =>
          import("./thesaurus/inspector").then((mod) => mod.ThesaurusInspector),
        { ssr: false },
      )
    : null;

const schema = BlockNoteSchema.create({
  blockSpecs: {
    ...defaultBlockSpecs,
    alert: Alert,
    aiPromptInput: AiPromptInput,
  },
});

export default function Editor({
  userName,
  userColor,
  ydoc,
  provider,
  editable = true,
}: EditorProps) {
  const { theme } = useTheme();
  const [currentTheme, setCurrentTheme] = useState<Theme>(theme as Theme);
  const { fontId } = useDocumentFont();
  // Keep title + body invisible until the title height is stable (multiline
  // titles size from rows=1 → scrollHeight; revealing early shifts the body).
  const [layoutReady, setLayoutReady] = useState(false);

  const setDocumentEditor = useDocumentEditorStore((s) => s.setEditor);

  // Failsafe if font/title readiness never signals (should be rare).
  useEffect(() => {
    if (layoutReady) return;
    const timeoutId = window.setTimeout(() => {
      setLayoutReady(true);
    }, 2500);
    return () => window.clearTimeout(timeoutId);
  }, [layoutReady]);

  const editor = useCreateBlockNote(
    {
      schema,
      dictionary: {
        ...en,
        placeholders: {
          ...en.placeholders,
          default: "Type '/' for commands or ⌘ + '/' to generate something",
        },
      },
      collaboration: {
        provider: provider,
        fragment: ydoc.getXmlFragment("document-store"),
        user: {
          name: userName,
          color: userColor,
        },
        showCursorLabels: "always",
        renderCursor: renderCursor,
      },
      codeBlock: {
        indentLineWithTab: true,
        defaultLanguage: "typescript",
        supportedLanguages,
        createHighlighter: createCodeBlockHighlighter,
      },
    },
    [userName, userColor, provider, ydoc],
  );

  useEffect(() => {
    setDocumentEditor(editor);
    return () => {
      setDocumentEditor(null);
    };
  }, [editor, setDocumentEditor]);

  useThesaurus(editor, editable);

  // --- Theme handling ---
  useEffect(() => {
    if (theme === "system") {
      const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
      const newTheme = mediaQuery.matches ? "dark" : "light";
      setCurrentTheme(newTheme);
      const handleChange = (e: MediaQueryListEvent) => {
        setCurrentTheme(e.matches ? "dark" : "light");
      };
      mediaQuery.addEventListener("change", handleChange);
      return () => mediaQuery.removeEventListener("change", handleChange);
    } else {
      setCurrentTheme(theme as Theme);
    }
  }, [theme]);

  // --- Cmd+/ (Mac) or Ctrl+/ (Windows/Linux): insert AiPromptInput block ---
  const editorContainerRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!editable) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "/") {
        const container = editorContainerRef.current;
        if (!container?.contains(document.activeElement)) return;
        e.preventDefault();

        // Only one AI prompt input block at a time: if one exists, do nothing
        const hasAiPromptInput = editor.document.some(
          (b) => (b as { type?: string }).type === "aiPromptInput",
        );
        if (hasAiPromptInput) return;

        const currentBlock = editor.getTextCursorPosition().block;
        const isEmptyParagraph =
          currentBlock.type === "paragraph" &&
          (!currentBlock.content ||
            (Array.isArray(currentBlock.content) &&
              (currentBlock.content.length === 0 ||
                (
                  currentBlock.content as { type: string; text?: string }[]
                ).every((x) => x.type === "text" && !x.text?.trim()))));

        if (isEmptyParagraph) {
          editor.insertBlocks(
            [{ type: "aiPromptInput", props: { value: "" } }],
            currentBlock,
            "before",
          );
          editor.removeBlocks([currentBlock]);
        } else {
          editor.insertBlocks(
            [{ type: "aiPromptInput", props: { value: "" } }],
            currentBlock,
            "after",
          );
        }
        // Close formatting toolbar so it doesn’t render above the new command input (floating-ui wrapper at z-index 3000)
        editor.formattingToolbar.closeMenu();
      }
    },
    [editor, editable],
  );

  useEffect(() => {
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [handleKeyDown]);

  // --- Custom shadcn components for BlockNote ---
  const shadCNComponents = {
    Popover: {
      Popover,
      PopoverTrigger,
      PopoverContent,
    },
  };

  return (
    <div
      className={cn("document-type", !layoutReady && "invisible")}
      data-document-font={fontId ?? undefined}
      aria-busy={!layoutReady}
      style={fontId ? documentFontStyle(fontId) : undefined}
    >
      <div
        className="box-border w-full"
        style={{
          paddingInline: "var(--document-content-inline-padding, 44px)",
        }}
      >
        <DocumentEditorTitle
          editable={editable}
          fontKey={fontId}
          layoutReady={layoutReady}
          onLayoutReady={() => setLayoutReady(true)}
        />
      </div>
      <div ref={editorContainerRef} className="contents">
        <BlockNoteView
          editor={editor}
          editable={editable}
          theme={currentTheme as "light" | "dark"}
          shadCNComponents={shadCNComponents}
          formattingToolbar={false}
          slashMenu={false}
        >
          <EditorFormattingToolbar />
          <EditorSlashMenu />
          <SuggestionMenuController
            triggerCharacter="@"
            getItems={async () => []} // placeholder
          />
        </BlockNoteView>
      </div>
      {ThesaurusInspector ? <ThesaurusInspector /> : null}
    </div>
  );
}
