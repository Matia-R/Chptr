import nlp from "compromise";

export type SentenceSpan = {
  start: number;
  end: number;
  text: string;
};

export type MaskedInput = {
  originalInput: string;
  sentence: string;
  sentenceStart: number;
  localFrom: number;
  localTo: number;
  maskedText: string;
  maskToken: string;
};

function sentenceSpans(text: string): SentenceSpan[] {
  const doc = nlp(text);
  const json: Array<{ offset?: { start: number; length: number } }> = doc.json({
    offset: true,
  });
  if (json.length === 0) {
    return [{ start: 0, end: text.length, text }];
  }
  return json.map((part) => {
    const start = part.offset?.start ?? 0;
    const length = part.offset?.length ?? 0;
    return {
      start,
      end: start + length,
      text: text.slice(start, start + length),
    };
  });
}

export function containingSentence(
  text: string,
  from: number,
  to: number,
): SentenceSpan {
  const spans = sentenceSpans(text);
  return (
    spans.find((span) => span.start <= from && span.end >= to) ??
    spans.find((span) => span.start <= from && span.end > from) ?? {
      start: 0,
      end: text.length,
      text,
    }
  );
}

export function maskTargetSpan(options: {
  text: string;
  from: number;
  to: number;
  maskToken?: string;
}): MaskedInput {
  const maskToken = options.maskToken ?? "[MASK]";
  const span = containingSentence(options.text, options.from, options.to);
  const localFrom = options.from - span.start;
  const localTo = options.to - span.start;
  const originalInput = options.text.slice(options.from, options.to);
  const maskedText =
    span.text.slice(0, localFrom) + maskToken + span.text.slice(localTo);
  return {
    originalInput,
    sentence: span.text,
    sentenceStart: span.start,
    localFrom,
    localTo,
    maskedText,
    maskToken,
  };
}

export function findMaskIndex(tokens: string[], maskToken = "[MASK]") {
  return tokens.findIndex(
    (token) => token === maskToken || token === maskToken.toLowerCase(),
  );
}
