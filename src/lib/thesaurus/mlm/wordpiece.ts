const UNK = "[UNK]";

export type WordPieceVocab = {
  tokenToId: Map<string, number>;
  idToToken: string[];
};

export function parseVocab(text: string): WordPieceVocab {
  const idToToken = text.split(/\r?\n/).filter((line, index, all) => {
    return line.length > 0 || index < all.length - 1;
  });
  if (idToToken.at(-1) === "") idToToken.pop();
  const tokenToId = new Map<string, number>();
  idToToken.forEach((token, index) => tokenToId.set(token, index));
  return { tokenToId, idToToken };
}

export function stripAccents(value: string): string {
  return value.normalize("NFD").replace(/\p{M}+/gu, "");
}

export function normalizeEmbeddingSurface(value: string): string {
  return stripAccents(value.trim().toLowerCase());
}

function wordPieceToken(token: string, vocab: WordPieceVocab): string[] {
  if (!token) return [];
  if (vocab.tokenToId.has(token)) return [token];
  const chars = [...token];
  const pieces: string[] = [];
  let start = 0;
  while (start < chars.length) {
    let end = chars.length;
    let current: string | null = null;
    while (start < end) {
      const piece =
        (start > 0 ? "##" : "") + chars.slice(start, end).join("");
      if (vocab.tokenToId.has(piece)) {
        current = piece;
        break;
      }
      end -= 1;
    }
    if (!current) return [UNK];
    pieces.push(current);
    start = end;
  }
  return pieces;
}

export function wordPieceSurface(
  surface: string,
  vocab: WordPieceVocab,
): { tokens: string[]; ids: number[]; unknown: boolean } {
  const normalized = normalizeEmbeddingSurface(surface);
  const rawTokens = normalized.split(/[^a-z0-9']+/).filter(Boolean);
  const tokens = rawTokens.flatMap((token) => wordPieceToken(token, vocab));
  const ids = tokens.map((token) => vocab.tokenToId.get(token) ?? vocab.tokenToId.get(UNK) ?? 100);
  return {
    tokens,
    ids,
    unknown: tokens.length === 0 || tokens.includes(UNK),
  };
}
