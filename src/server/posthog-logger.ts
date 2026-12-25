import { SeverityNumber } from "@opentelemetry/api-logs";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchLogRecordProcessor,
  LoggerProvider,
} from "@opentelemetry/sdk-logs";

const token = process.env.NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN?.trim();
const host = process.env.NEXT_PUBLIC_POSTHOG_HOST?.trim().replace(/\/+$/, "");

if ((!token || !host) && process.env.NODE_ENV !== "production") {
  console.warn(
    `${
      !token ? "NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN" : "NEXT_PUBLIC_POSTHOG_HOST"
    } variable required by PostHog logs is missing or un-configured, this causes logs to be silently missed. This error stops appearing once it is configured`,
  );
}

// Dedicated provider for PostHog Logs. It is NOT registered as the global
// OpenTelemetry provider and no existing logger/console output is routed into
// it: only lines emitted through `posthogLog` below are exported.
const loggerProvider =
  token && host
    ? new LoggerProvider({
        resource: resourceFromAttributes({ "service.name": "chptr" }),
        processors: [
          new BatchLogRecordProcessor({
            exporter: new OTLPLogExporter({
              url: `${host}/i/v1/logs`,
              headers: {
                Authorization: `Bearer ${token}`,
                "Content-Type": "application/json",
              },
              timeoutMillis: 2000,
            }),
          }),
        ],
      })
    : null;

const logger = loggerProvider?.getLogger("chptr-server") ?? null;

type LogAttributes = Record<string, string | number | boolean>;

function emit(
  severityNumber: SeverityNumber,
  severityText: string,
  body: string,
  attributes?: LogAttributes,
) {
  try {
    logger?.emit({ body, severityNumber, severityText, attributes });
  } catch {
    // Logging must never affect the app's own work.
  }
}

export const posthogLog = {
  info: (body: string, attributes?: LogAttributes) =>
    emit(SeverityNumber.INFO, "INFO", body, attributes),
  error: (body: string, attributes?: LogAttributes) =>
    emit(SeverityNumber.ERROR, "ERROR", body, attributes),
};

// Bounded, never-throwing flush for short-lived (serverless) handlers.
export async function flushPostHogLogs() {
  await loggerProvider?.forceFlush().catch(() => undefined);
}
