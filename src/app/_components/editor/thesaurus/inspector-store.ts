"use client";

import { create } from "zustand";

import {
  clearLookupHistory,
  formatDiagnosticReport,
  setThesaurusConsoleLoggingEnabled,
  setThesaurusTracingEnabled,
} from "~/lib/thesaurus/diagnostics";
import {
  getThesaurusConfig,
  setThesaurusConfigOverride,
} from "~/lib/thesaurus/mlm/config";
import type {
  ExperimentConfig,
  MlmStatus,
  StrategyComparison,
} from "~/lib/thesaurus/mlm/types";
import type {
  DiagnosticWarning,
  LookupTrace,
  SessionEvent,
  SessionTrace,
} from "~/lib/thesaurus/trace-types";

const HISTORY_LIMIT = 20;

type InspectorState = {
  tracingEnabled: boolean;
  consoleLogging: boolean;
  collapsed: boolean;
  width: number;
  height: number;
  history: LookupTrace[];
  selectedLookupId: string | null;
  session: SessionTrace | null;
  experiment: ExperimentConfig;
  modelStatus: MlmStatus | null;
  comparison: StrategyComparison | null;
  comparisonInput: LookupTrace["input"] | null;
  setTracingEnabled: (enabled: boolean) => void;
  setConsoleLogging: (enabled: boolean) => void;
  setCollapsed: (collapsed: boolean) => void;
  setSize: (width: number, height: number) => void;
  selectLookup: (lookupId: string) => void;
  selectLatest: () => void;
  clearHistory: () => void;
  recordLookup: (trace: LookupTrace) => void;
  recordSessionStart: (
    session: Omit<SessionTrace, "events" | "ended" | "endReason">,
  ) => void;
  recordSessionUpdate: (
    patch: Partial<SessionTrace>,
    event?: SessionEvent,
  ) => void;
  recordSessionEvent: (
    event: SessionEvent,
    warning?: DiagnosticWarning,
  ) => void;
  endSession: (reason: string, unexpected?: boolean) => void;
  copyReport: () => string | null;
  setExperiment: (patch: Partial<ExperimentConfig>) => void;
  setModelStatus: (status: MlmStatus | null) => void;
  setComparison: (comparison: StrategyComparison | null) => void;
};

function nowIso() {
  return new Date().toISOString();
}

export const useThesaurusInspectorStore = create<InspectorState>(
  (set, get) => ({
    tracingEnabled: false,
    consoleLogging: false,
    collapsed: false,
    width: 420,
    height: 520,
    history: [],
    selectedLookupId: null,
    session: null,
    experiment: getThesaurusConfig(),
    modelStatus: null,
    comparison: null,
    comparisonInput: null,

    setTracingEnabled: (enabled) => {
      setThesaurusTracingEnabled(enabled);
      set({ tracingEnabled: enabled });
    },
    setConsoleLogging: (enabled) => {
      setThesaurusConsoleLoggingEnabled(enabled);
      set({ consoleLogging: enabled });
    },
    setCollapsed: (collapsed) => set({ collapsed }),
    setSize: (width, height) => set({ width, height }),
    selectLookup: (lookupId) => {
      const trace = get().history.find((item) => item.lookupId === lookupId);
      set({
        selectedLookupId: lookupId,
        comparisonInput: trace?.input ?? null,
        comparison: null,
      });
    },
    selectLatest: () => {
      const trace = get().history[0] ?? null;
      set({
        selectedLookupId: trace?.lookupId ?? null,
        comparisonInput: trace?.input ?? null,
        comparison: null,
      });
    },
    clearHistory: () => {
      clearLookupHistory();
      set({
        history: [],
        selectedLookupId: null,
        comparisonInput: null,
        comparison: null,
      });
    },
    recordLookup: (trace) => {
      const history = [
        trace,
        ...get().history.filter((item) => item.lookupId !== trace.lookupId),
      ].slice(0, HISTORY_LIMIT);
      const session = get().session;
      if (session && !session.ended && trace.sessionId === session.sessionId) {
        const invocations = session.engineInvocations + 1;
        const nextSession: SessionTrace = {
          ...session,
          engineInvocations: invocations,
          events: [
            ...session.events,
            {
              at: nowIso(),
              type: "lookup",
              detail: `${trace.lookupId} → ${trace.suggestions.join(", ") || "none"}`,
            },
          ],
        };
        if (invocations > 1) {
          const warning: DiagnosticWarning = {
            code: "multiple-lookups-in-session",
            message: `Session ${session.sessionId} invoked the engine ${invocations} times.`,
          };
          trace.warnings = [...trace.warnings, warning];
          nextSession.events.push({
            at: nowIso(),
            type: "warning",
            detail: warning.message,
          });
        }
        set({
          history,
          selectedLookupId: trace.lookupId,
          session: nextSession,
          comparisonInput: trace.input,
          comparison: null,
        });
        return;
      }
      set({
        history,
        selectedLookupId: trace.lookupId,
        comparisonInput: trace.input,
        comparison: null,
      });
    },
    recordSessionStart: (session) => {
      set({
        session: {
          ...session,
          events: [
            {
              at: nowIso(),
              type: "start",
              detail: `Started cycling “${session.original}”`,
            },
          ],
          ended: false,
          endReason: null,
        },
      });
    },
    recordSessionUpdate: (patch, event) => {
      const session = get().session;
      if (!session) return;
      set({
        session: {
          ...session,
          ...patch,
          events: event ? [...session.events, event] : session.events,
        },
      });
    },
    recordSessionEvent: (event, warning) => {
      const session = get().session;
      const history = get().history;
      const latest = history[0];
      if (warning && latest) {
        latest.warnings = [...latest.warnings, warning];
      }
      set({
        history: [...history],
        session: session
          ? { ...session, events: [...session.events, event] }
          : session,
      });
    },
    endSession: (reason, unexpected = false) => {
      const session = get().session;
      if (!session || session.ended) return;
      const events = [
        ...session.events,
        {
          at: nowIso(),
          type: unexpected ? "invalidated" : "end",
          detail: reason,
        },
      ];
      if (unexpected) {
        get().recordSessionEvent(
          {
            at: nowIso(),
            type: "warning",
            detail: reason,
          },
          {
            code: "unexpected-session-invalidation",
            message: reason,
          },
        );
      }
      set({
        session: {
          ...session,
          events,
          ended: true,
          endReason: reason,
          preview: session.preview,
        },
      });
    },
    copyReport: () => {
      const {
        history,
        selectedLookupId,
        session,
        comparison,
        experiment,
        modelStatus,
      } = get();
      const trace =
        history.find((item) => item.lookupId === selectedLookupId) ??
        history[0];
      if (!trace) return null;
      return formatDiagnosticReport({
        trace,
        session,
        historyIds: history.map((item) => item.lookupId),
        comparison,
        experiment: { ...experiment, modelStatus },
      });
    },
    setExperiment: (patch) => {
      const experiment = setThesaurusConfigOverride(patch);
      set({ experiment });
    },
    setModelStatus: (modelStatus) => set({ modelStatus }),
    setComparison: (comparison) => set({ comparison }),
  }),
);
