import type { LookupTrace, SessionEvent } from "./trace-types.ts";

export type ThesaurusControllerStatus =
  | "idle"
  | "loading"
  | "ready"
  | "empty"
  | "unavailable";

export type ThesaurusSessionWarning = {
  code: string;
  message: string;
};

export type ThesaurusSessionSnapshot = {
  sessionId: string;
  original: string;
  preview: string;
  index: number;
  cycle: string[];
  engineInvocations: number;
  lastCycleMs: number | null;
};

export type ThesaurusSessionUpdate = {
  index: number;
  preview: string;
  lastCycleMs: number;
};

/**
 * Optional diagnostic observer interface.
 *
 * Production editor code emits structured events through this registry without
 * importing any development inspector, UI store, or evaluation module.
 */
export interface ThesaurusDiagnosticsObserver {
  tracingEnabled?: () => boolean;
  onLookup?: (trace: LookupTrace) => void;
  onSessionStart?: (snapshot: ThesaurusSessionSnapshot) => void;
  onSessionUpdate?: (
    update: ThesaurusSessionUpdate,
    event?: SessionEvent,
  ) => void;
  onSessionEvent?: (
    event: SessionEvent,
    warning?: ThesaurusSessionWarning,
  ) => void;
  onSessionEnd?: (reason: string, unexpected?: boolean) => void;
  onStatusChange?: (status: ThesaurusControllerStatus, detail?: string) => void;
}

const observers = new Set<ThesaurusDiagnosticsObserver>();

export function registerThesaurusDiagnosticsObserver(
  observer: ThesaurusDiagnosticsObserver,
): () => void {
  observers.add(observer);
  return () => {
    observers.delete(observer);
  };
}

export function isThesaurusTracingRequested(): boolean {
  for (const observer of observers) {
    if (observer.tracingEnabled?.()) return true;
  }
  return false;
}

export function emitThesaurusLookup(trace: LookupTrace): void {
  for (const observer of observers) {
    observer.onLookup?.(trace);
  }
}

export function emitThesaurusSessionStart(
  snapshot: ThesaurusSessionSnapshot,
): void {
  for (const observer of observers) {
    observer.onSessionStart?.(snapshot);
  }
}

export function emitThesaurusSessionUpdate(
  update: ThesaurusSessionUpdate,
  event?: SessionEvent,
): void {
  for (const observer of observers) {
    observer.onSessionUpdate?.(update, event);
  }
}

export function emitThesaurusSessionEvent(
  event: SessionEvent,
  warning?: ThesaurusSessionWarning,
): void {
  for (const observer of observers) {
    observer.onSessionEvent?.(event, warning);
  }
}

export function emitThesaurusSessionEnd(
  reason: string,
  unexpected = false,
): void {
  for (const observer of observers) {
    observer.onSessionEnd?.(reason, unexpected);
  }
}

export function emitThesaurusControllerStatus(
  status: ThesaurusControllerStatus,
  detail?: string,
): void {
  for (const observer of observers) {
    observer.onStatusChange?.(status, detail);
  }
}
