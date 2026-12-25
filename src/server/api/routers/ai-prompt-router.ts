/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-member-access -- tRPC procedure chain types are correct but not inferred through middleware */
import {
  createTRPCRouter,
  onboardedProcedure,
  rateLimitMiddleware,
} from "../trpc";
import { z } from "zod";
import { streamText, smoothStream } from "ai";
import { google } from "@ai-sdk/google";
import { randomUUID } from "node:crypto";
import { withTracing } from "@posthog/ai";
import { posthogAi } from "~/server/posthog-ai";
import { flushPostHogLogs, posthogLog } from "~/server/posthog-logger";
import { AtAction, atActionsConfig } from "~/app/ai/prompt/at-actions";
import { MAX_PROMPT_LENGTH } from "~/app/ai/prompt/constants";

const DEFAULT_MODEL = "gemini-flash-latest";

const quickGenerateInputSchema = z.object({
  action: z.nativeEnum(AtAction),
  content: z.string(),
});

const generateForPromptInputSchema = z
  .object({
    prompt: z
      .string()
      .max(MAX_PROMPT_LENGTH, { message: "Prompt is too long" }),
    documentContext: z.string().optional(),
    previousResponse: z.string().optional(),
    followUp: z
      .string()
      .max(MAX_PROMPT_LENGTH, { message: "Prompt is too long" })
      .optional(),
  })
  .refine(
    (data) => {
      const hasFollowUp = data.followUp != null && data.followUp !== "";
      const hasPrevious =
        data.previousResponse != null && data.previousResponse !== "";
      return hasFollowUp === hasPrevious;
    },
    {
      message:
        "previousResponse and followUp must both be provided for a follow-up",
    },
  );

type AiCallContext = { user: { id: string }; headers: Headers };

// $ai_session_id accepts only these characters.
const SESSION_ID_PATTERN = /^[A-Za-z0-9\-_~.@()!':|]{1,200}$/;

// One trace per turn: every generation in the turn shares the trace id. The session id is the
// PostHog browser session (forwarded by posthog-js tracing headers) so turns in a session group.
function tracedModel(ctx: AiCallContext, feature: string) {
  const model = google(DEFAULT_MODEL);
  if (!posthogAi) return model;
  const sessionId = ctx.headers.get("x-posthog-session-id");
  return withTracing(model, posthogAi, {
    posthogDistinctId: ctx.user.id,
    posthogTraceId: randomUUID(),
    posthogProperties: {
      ai_feature: feature,
      ...(sessionId != null && SESSION_ID_PATTERN.test(sessionId)
        ? { $ai_session_id: sessionId }
        : {}),
    },
  });
}

// Flush without ever failing or stalling the (already streamed) response.
async function flushPostHogAi() {
  await posthogAi?.flush().catch(() => undefined);
  await flushPostHogLogs();
}

// Streams a generation and emits purpose-written PostHog log lines (no prompt or user content).
async function* streamWithLogs(
  textStream: AsyncIterable<string>,
  feature: string,
) {
  const startedAt = Date.now();
  posthogLog.info("ai generation started", { ai_feature: feature });
  try {
    for await (const text of textStream) {
      yield text;
    }
    posthogLog.info("ai generation completed", {
      ai_feature: feature,
      duration_ms: Date.now() - startedAt,
    });
  } catch (error) {
    posthogLog.error("ai generation failed", {
      ai_feature: feature,
      duration_ms: Date.now() - startedAt,
      error_name: error instanceof Error ? error.name : "UnknownError",
    });
    throw error;
  } finally {
    await flushPostHogAi();
  }
}

type QuickGenerateInput = z.infer<typeof quickGenerateInputSchema>;
type GenerateForPromptInput = z.infer<typeof generateForPromptInputSchema>;

// Rate limit: 30 requests per minute per user. Chain is correctly typed; eslint no-unsafe-* flags tRPC middleware chain.
const aiRateLimit = rateLimitMiddleware(30, 60_000);

export const aiPromptRouter = createTRPCRouter({
  quickGenerateAction: onboardedProcedure
    .use(aiRateLimit)
    .input(quickGenerateInputSchema)
    .mutation(async function* ({
      input,
      ctx,
    }: {
      input: QuickGenerateInput;
      ctx: AiCallContext;
    }) {
      const config = atActionsConfig[input.action];
      const { textStream } = streamText({
        model: tracedModel(ctx, "quick_generate_action"),
        system: buildSystemPrompt(undefined),
        prompt: `${config.prompt} ${input.content}`,
        experimental_transform: smoothStream({
          delayInMs: 20,
          chunking: "word",
        }),
      });

      yield* streamWithLogs(textStream, "quick_generate_action");
    }),

  generateForPrompt: onboardedProcedure
    .use(aiRateLimit)
    .input(generateForPromptInputSchema)
    .mutation(async function* ({
      input,
      ctx,
    }: {
      input: GenerateForPromptInput;
      ctx: AiCallContext;
    }) {
      const isFollowUp =
        input.followUp != null &&
        input.followUp !== "" &&
        input.previousResponse != null &&
        input.previousResponse !== "";

      const systemPromptWithContext = buildSystemPrompt(input.documentContext);

      const { textStream } = streamText({
        model: tracedModel(ctx, "generate_for_prompt"),
        system: systemPromptWithContext,
        ...(isFollowUp
          ? {
              messages: [
                { role: "user" as const, content: input.prompt },
                {
                  role: "assistant" as const,
                  content: input.previousResponse!,
                },
                { role: "user" as const, content: input.followUp! },
              ],
            }
          : { prompt: input.prompt }),
        experimental_transform: smoothStream({
          delayInMs: 20,
          chunking: "word",
        }),
      });

      yield* streamWithLogs(textStream, "generate_for_prompt");
    }),
});

function buildSystemPrompt(documentContext: string | undefined): string {
  const base = `You are a professional writing assistant. Your task is to provide ONLY the requested content. 
    If providing a code block, indicate the language (e.g., \`\`\`python).`;

  if (documentContext == null || documentContext.trim() === "") {
    return `${base}\n\nStrict Rule: Start your response immediately with the content. No "Sure," "Okay," or introductions.`;
  }

  return `${base}

## Document Context
The user is editing a document. Use this for style and context:
\`\`\`markdown
${documentContext.trim()}
\`\`\`

## Response Rules
1. **Zero Preamble:** Do not include introductory phrases (e.g., "Sure," "Here is," "Okay").
2. **Direct Output:** Start the response with the first word of the actual content requested.
3. **No Meta-Talk:** Do not acknowledge the user or explain your thought process.
4. **Consistency:** Match the tone and markdown formatting of the Document Context above.

**Example of BAD response:** "Sure! Here is the list: 1. Item A..."
**Example of GOOD response:** "1. Item A..."`;
}
