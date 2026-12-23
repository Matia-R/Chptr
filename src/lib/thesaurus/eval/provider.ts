import { generateObject, generateText } from "ai";
import { google } from "@ai-sdk/google";
import { z } from "zod";

import type { JudgeProvider } from "./judge.ts";

export function createGeminiProvider(
  model = "gemini-flash-latest",
): JudgeProvider {
  return {
    id: "google",
    model,
    async completeJson(prompt: string) {
      const result = await generateText({
        model: google(model),
        prompt,
      });
      return {
        text: result.text,
        inputTokens: result.usage?.inputTokens ?? 0,
        outputTokens: result.usage?.outputTokens ?? 0,
      };
    },
  };
}

export async function generateStructured<T>(options: {
  model: string;
  schema: z.ZodType<T>;
  prompt: string;
}): Promise<{ value: T; inputTokens: number; outputTokens: number }> {
  const result = await generateObject({
    model: google(options.model),
    schema: options.schema,
    prompt: options.prompt,
  });
  return {
    value: result.object,
    inputTokens: result.usage?.inputTokens ?? 0,
    outputTokens: result.usage?.outputTokens ?? 0,
  };
}
