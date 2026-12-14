import { TRPCError } from "@trpc/server";
import { revalidatePath } from "next/cache";
import { cache } from "react";

import { createClient } from "~/utils/supabase/server";

import {
  parsePublishedBlocks,
  publishedBlocksHaveContent,
} from "~/app/[username]/[slug]/blocks/parse";
import { publishedBlocksToHtml } from "~/app/[username]/[slug]/blocks/to-html";
import type { PublishedAuthorProfileRow } from "~/lib/published-author";
import { planOwnerHandleChange } from "~/lib/publication-handle-change";
import {
  isValidOwnerPathSegment,
  isValidPublicationSlug,
  normalizePublicationUsername,
  publicationOwnerPathSegment,
  slugifyTitle,
} from "~/lib/slug";

import { isDocumentFontId } from "~/lib/document-fonts";

import type { AuthContext } from "./shared";

export type DocumentPublicationRow = {
  document_id: string;
  creator_id: string;
  owner_username: string;
  slug: string;
  title: string;
  body_html: string;
  blocks_json: unknown;
  /** Stable font id. Null on snapshots published before document fonts. */
  font: string | null;
  published_at: string;
  updated_at: string;
};

export type { PublishedAuthorProfileRow };
export { authorDisplayLabel } from "~/lib/published-author";

type DocRow = {
  id: string;
  creator_id: string;
  name: string | null;
};

type ProfileNameRow = {
  username: string | null;
  author_name?: string | null;
};

type PublicationIdRow = {
  document_id: string;
};

type PriorPublicationRow = {
  published_at: string;
  owner_username: string;
  slug: string;
};

type PublicationSlugRow = {
  owner_username: string;
  slug: string;
};

type PublicationSlugWithDocumentRow = PublicationSlugRow & {
  document_id: string;
};

type PublicationRedirectTargetRow = {
  to_owner_username: string;
  to_slug: string;
};

type PublicationRedirectFromRow = {
  from_owner_username: string;
  from_slug: string;
};

/**
 * Records a path-exact redirect and collapses any existing redirects that
 * pointed at the old path so old URLs resolve in one hop to the latest path.
 */
async function recordPublicationPathRedirect(
  supabase: AuthContext["supabase"],
  input: {
    fromOwnerUsername: string;
    fromSlug: string;
    toOwnerUsername: string;
    toSlug: string;
    documentId: string;
    creatorId: string;
  },
): Promise<void> {
  const fromU = normalizePublicationUsername(input.fromOwnerUsername);
  const toU = normalizePublicationUsername(input.toOwnerUsername);
  const fromS = input.fromSlug.trim().toLowerCase();
  const toS = input.toSlug.trim().toLowerCase();

  if (fromU === toU && fromS === toS) return;
  if (!isValidOwnerPathSegment(fromU) || !isValidOwnerPathSegment(toU)) return;
  if (!isValidPublicationSlug(fromS) || !isValidPublicationSlug(toS)) return;

  const now = new Date().toISOString();

  // Would-be identity after collapse: delete instead of updating.
  const { error: identityDeleteError } = await supabase
    .from("document_publication_redirects")
    .delete()
    .eq("to_owner_username", fromU)
    .eq("to_slug", fromS)
    .eq("from_owner_username", toU)
    .eq("from_slug", toS);

  if (identityDeleteError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: identityDeleteError.message,
    });
  }

  const { error: collapseError } = await supabase
    .from("document_publication_redirects")
    .update({
      to_owner_username: toU,
      to_slug: toS,
      updated_at: now,
    })
    .eq("to_owner_username", fromU)
    .eq("to_slug", fromS);

  if (collapseError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: collapseError.message,
    });
  }

  // Destination path must not redirect away (avoids loops).
  const { error: destDeleteError } = await supabase
    .from("document_publication_redirects")
    .delete()
    .eq("from_owner_username", toU)
    .eq("from_slug", toS);

  if (destDeleteError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: destDeleteError.message,
    });
  }

  const { error: upsertError } = await supabase
    .from("document_publication_redirects")
    .upsert(
      {
        from_owner_username: fromU,
        from_slug: fromS,
        to_owner_username: toU,
        to_slug: toS,
        document_id: input.documentId,
        creator_id: input.creatorId,
        updated_at: now,
      },
      { onConflict: "from_owner_username,from_slug" },
    );

  if (upsertError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: upsertError.message,
    });
  }
}

async function allocateSlug(
  supabase: AuthContext["supabase"],
  ownerUsername: string,
  baseSlug: string,
  documentId: string,
): Promise<string> {
  if (!isValidPublicationSlug(baseSlug)) {
    baseSlug = "untitled";
  }

  for (let i = 0; i < 64; i++) {
    const candidate = i === 0 ? baseSlug : `${baseSlug}-${i + 1}`;
    if (!isValidPublicationSlug(candidate)) continue;

    const { data: slugRowRaw, error: slugLookupError } = await supabase
      .from("document_publications")
      .select("document_id")
      .eq("owner_username", ownerUsername)
      .eq("slug", candidate)
      .maybeSingle();

    if (slugLookupError) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Slug check failed: ${slugLookupError.message}`,
      });
    }

    const data = slugRowRaw as PublicationIdRow | null;
    if (data && data.document_id !== documentId) {
      continue;
    }

    // Redirect targets reserve old paths so another doc can't claim them.
    const { data: redirectRowRaw, error: redirectLookupError } = await supabase
      .from("document_publication_redirects")
      .select("document_id")
      .eq("from_owner_username", ownerUsername)
      .eq("from_slug", candidate)
      .maybeSingle();

    if (redirectLookupError) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Slug redirect check failed: ${redirectLookupError.message}`,
      });
    }

    const redirectRow = redirectRowRaw as PublicationIdRow | null;
    if (redirectRow && redirectRow.document_id !== documentId) {
      continue;
    }

    return candidate;
  }

  throw new TRPCError({
    code: "BAD_REQUEST",
    message: "Could not allocate a unique slug; try a different title.",
  });
}

/**
 * Path-exact publication redirect. Checked before live publication lookup so
 * vacated usernames keep resolving even if another user later claims the path.
 */
export async function getPublicationRedirectByUsernameSlug(
  ownerUsername: string,
  slug: string,
  supabase: AuthContext["supabase"],
): Promise<{ toOwnerUsername: string; toSlug: string } | null> {
  const u = normalizePublicationUsername(ownerUsername);
  const s = slug.trim().toLowerCase();
  if (!isValidOwnerPathSegment(u) || !isValidPublicationSlug(s)) return null;

  const redirectResult = await supabase
    .from("document_publication_redirects")
    .select("to_owner_username, to_slug")
    .eq("from_owner_username", u)
    .eq("from_slug", s)
    .maybeSingle();

  if (redirectResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: redirectResult.error.message,
    });
  }

  const row = redirectResult.data as PublicationRedirectTargetRow | null;
  if (!row) return null;

  return {
    toOwnerUsername: row.to_owner_username,
    toSlug: row.to_slug,
  };
}

export async function getPublicationByUsernameSlug(
  ownerUsername: string,
  slug: string,
  supabase: AuthContext["supabase"],
): Promise<DocumentPublicationRow | null> {
  const u = normalizePublicationUsername(ownerUsername);
  const s = slug.trim().toLowerCase();
  if (!isValidPublicationSlug(s)) return null;

  const pubResult = await supabase
    .from("document_publications")
    .select("*")
    .eq("owner_username", u)
    .eq("slug", s)
    .maybeSingle();

  if (pubResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: pubResult.error.message,
    });
  }

  return pubResult.data as DocumentPublicationRow | null;
}

/**
 * Publication row plus creator profile for public `/[username]/[slug]`.
 * Wrapped in `cache()` so `generateMetadata` and the page share one DB round-trip per request.
 * Uses only `(username, slug)` as the cache key (not the Supabase client instance).
 */
export const getPublicationWithAuthorByUsernameSlug = cache(
  async (
    ownerUsername: string,
    slug: string,
  ): Promise<{
    publication: DocumentPublicationRow;
    authorProfile: PublishedAuthorProfileRow | null;
  } | null> => {
    const supabase = await createClient();
    const publication = await getPublicationByUsernameSlug(
      ownerUsername,
      slug,
      supabase,
    );
    if (!publication) return null;

    const profileResult = await supabase
      .from("profiles")
      .select(
        "username, author_name, first_name, last_name, avatar_url, default_avatar_background_color",
      )
      .eq("id", publication.creator_id)
      .maybeSingle();

    if (profileResult.error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: profileResult.error.message,
      });
    }

    return {
      publication,
      authorProfile: profileResult.data as PublishedAuthorProfileRow | null,
    };
  },
);

/**
 * Cached redirect lookup for public `/[username]/[slug]` (shared by page + metadata).
 */
export const getCachedPublicationRedirectByUsernameSlug = cache(
  async (
    ownerUsername: string,
    slug: string,
  ): Promise<{ toOwnerUsername: string; toSlug: string } | null> => {
    const supabase = await createClient();
    return getPublicationRedirectByUsernameSlug(ownerUsername, slug, supabase);
  },
);

export type PublicAuthorWriting = {
  title: string;
  slug: string;
  published_at: string;
  owner_username: string;
};

export type PublicAuthorPageData = {
  profile: PublishedAuthorProfileRow;
  /** Profile id for the owner check. Not rendered on the public page. */
  profileId: string;
  handle: string;
  writing: PublicAuthorWriting[];
};

/** Drops the cached public author archive at `/{handle}`. */
export function revalidatePublicAuthorPath(ownerUsername: string): void {
  const handle = normalizePublicationUsername(ownerUsername);
  if (!isValidOwnerPathSegment(handle)) return;
  revalidatePath(`/${handle}`);
}

/**
 * Public `/{handle}` archive: profile fields for the byline, plus published
 * article titles and dates. Drafts and trashed documents have no publication
 * row, so they never appear. `cache()` shares one lookup between metadata and
 * the page. `imatch` is an exact, case-insensitive match — `ilike` would treat
 * `_` in a handle as a wildcard.
 */
export const getPublicAuthorPage = cache(
  async (ownerUsername: string): Promise<PublicAuthorPageData | null> => {
    const requested = normalizePublicationUsername(ownerUsername);
    if (!isValidOwnerPathSegment(requested)) return null;

    const supabase = await createClient();
    const profileResult = await supabase
      .from("profiles")
      .select(
        "id, username, author_name, first_name, last_name, avatar_url, default_avatar_background_color, bio",
      )
      .filter("username", "imatch", `^${requested}$`)
      .maybeSingle();

    if (profileResult.error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: profileResult.error.message,
      });
    }

    const profile = profileResult.data as
      | (PublishedAuthorProfileRow & { id: string })
      | null;
    if (!profile) return null;

    const handle = publicationOwnerPathSegment({ username: profile.username });
    if (handle !== requested) return null;

    // By creator, not the current handle. A handle sync can leave some rows on
    // the previous owner_username; each article link uses that stored value.
    const writingResult = await supabase
      .from("document_publications")
      .select("title, slug, published_at, owner_username")
      .eq("creator_id", profile.id)
      .order("published_at", { ascending: false })
      .order("slug", { ascending: true });

    if (writingResult.error) {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: writingResult.error.message,
      });
    }

    return {
      profile,
      profileId: profile.id,
      handle,
      writing: (writingResult.data ?? []) as PublicAuthorWriting[],
    };
  },
);

export async function getPublicationByDocumentId(
  documentId: string,
  auth: AuthContext,
): Promise<DocumentPublicationRow | null> {
  const { supabase, userId } = auth;

  const { data: permission, error: permError } = await supabase
    .from("document_permissions")
    .select("id")
    .eq("document_id", documentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (permError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: permError.message,
    });
  }

  if (!permission) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to view this document",
    });
  }

  const pubByDoc = await supabase
    .from("document_publications")
    .select("*")
    .eq("document_id", documentId)
    .maybeSingle();

  if (pubByDoc.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: pubByDoc.error.message,
    });
  }

  return pubByDoc.data as DocumentPublicationRow | null;
}

/**
 * Resolved first path segment for a document's public URL (`/[segment]/[title-slug]`),
 * from the document **owner's** profile (username if set and valid, else first+last).
 * Editors with permission only.
 */
export async function getPublicationOwnerPathSegmentForDocument(
  documentId: string,
  auth: AuthContext,
): Promise<{ ownerSegment: string | null }> {
  const { supabase, userId } = auth;

  const { data: permission, error: permError } = await supabase
    .from("document_permissions")
    .select("id")
    .eq("document_id", documentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (permError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: permError.message,
    });
  }

  if (!permission) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to view this document",
    });
  }

  const docResult = await supabase
    .from("documents")
    .select("creator_id")
    .eq("id", documentId)
    .is("deleted_at", null)
    .maybeSingle();

  if (docResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: docResult.error.message,
    });
  }
  const doc = docResult.data as { creator_id: string } | null;
  if (!doc) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  }

  const profileResult = await supabase
    .from("profiles")
    .select("username")
    .eq("id", doc.creator_id)
    .maybeSingle();

  if (profileResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: profileResult.error.message,
    });
  }

  const profile = profileResult.data as ProfileNameRow | null;
  const segment = publicationOwnerPathSegment({
    username: profile?.username,
  });

  return {
    ownerSegment: isValidOwnerPathSegment(segment) ? segment : null,
  };
}

/**
 * Creates or refreshes the published snapshot. Optional `slug` is used only on
 * first publish; a later update leaves the stored path alone.
 */
export async function publishDocument(
  input: {
    documentId: string;
    slug?: string;
    title: string;
    blocksJson: string;
    font: string;
  },
  auth: AuthContext,
) {
  const { supabase, userId } = auth;

  const { data: permission, error: permError } = await supabase
    .from("document_permissions")
    .select("id")
    .eq("document_id", input.documentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (permError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: permError.message,
    });
  }

  if (!permission) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to publish this document",
    });
  }

  const docResult = await supabase
    .from("documents")
    .select("id, creator_id, name")
    .eq("id", input.documentId)
    .is("deleted_at", null)
    .single();

  if (docResult.error) {
    if (docResult.error.code === "PGRST116") {
      throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
    }
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: docResult.error.message,
    });
  }
  const doc = docResult.data as DocRow | null;
  if (!doc) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Document not found" });
  }

  const profileResult = await supabase
    .from("profiles")
    .select("username, author_name")
    .eq("id", doc.creator_id)
    .maybeSingle();

  if (profileResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: profileResult.error.message,
    });
  }

  const profile = profileResult.data as ProfileNameRow | null;
  const ownerUsername = publicationOwnerPathSegment({
    username: profile?.username,
  });
  const authorName = profile?.author_name?.trim() ?? "";

  if (authorName.length === 0 || !isValidOwnerPathSegment(ownerUsername)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        "The document owner needs an author name and a handle before this document can be published. Update it in Account settings.",
    });
  }

  let blocksParsed: unknown;
  try {
    blocksParsed = JSON.parse(input.blocksJson) as unknown;
  } catch {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Invalid blocks payload",
    });
  }

  if (!isDocumentFontId(input.font)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Unknown document font",
    });
  }

  if (!Array.isArray(blocksParsed)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Blocks payload must be a JSON array",
    });
  }

  const blocks = parsePublishedBlocks(blocksParsed);
  if (!publishedBlocksHaveContent(blocks)) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Nothing to publish (empty content).",
    });
  }

  const bodyHtml = await publishedBlocksToHtml(blocks);
  if (bodyHtml.length > 3_000_000) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Published document is too large.",
    });
  }

  const titleInput = input.title.trim();
  const title =
    titleInput.length > 0 ? titleInput : (doc.name?.trim() ?? "Untitled");
  const slugInput = input.slug?.trim();

  const priorResult = await supabase
    .from("document_publications")
    .select("published_at, owner_username, slug")
    .eq("document_id", input.documentId)
    .maybeSingle();

  if (priorResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: priorResult.error.message,
    });
  }

  const priorPub = priorResult.data as PriorPublicationRow | null;

  // Republish never changes the public path. Slug is only chosen on create;
  // later renames go through updatePublicationSlug.
  if (priorPub) {
    const updateResult = await supabase
      .from("document_publications")
      .update({
        creator_id: doc.creator_id,
        owner_username: ownerUsername,
        title,
        body_html: bodyHtml,
        blocks_json: blocksParsed,
        font: input.font,
        updated_at: new Date().toISOString(),
      })
      .eq("document_id", input.documentId)
      .select()
      .single();

    if (updateResult.error) {
      if (updateResult.error.code === "PGRST116") {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "This document is not published",
        });
      }
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: updateResult.error.message,
      });
    }

    const updated = updateResult.data as DocumentPublicationRow;
    if (priorPub.owner_username !== ownerUsername) {
      await recordPublicationPathRedirect(supabase, {
        fromOwnerUsername: priorPub.owner_username,
        fromSlug: priorPub.slug,
        toOwnerUsername: ownerUsername,
        toSlug: updated.slug,
        documentId: input.documentId,
        creatorId: doc.creator_id,
      });
      revalidatePath(`/${priorPub.owner_username}/${priorPub.slug}`);
      revalidatePublicAuthorPath(priorPub.owner_username);

      const { error: liveRedirectDeleteError } = await supabase
        .from("document_publication_redirects")
        .delete()
        .eq("from_owner_username", ownerUsername)
        .eq("from_slug", updated.slug);

      if (liveRedirectDeleteError) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: liveRedirectDeleteError.message,
        });
      }
    }

    const path = `/${updated.owner_username}/${updated.slug}`;
    revalidatePath(path);
    revalidatePublicAuthorPath(updated.owner_username);

    return {
      success: true as const,
      publication: updated,
      publicPath: path,
    };
  }

  const baseSlug = slugInput ? slugifyTitle(slugInput) : slugifyTitle(title);
  const finalSlug = await allocateSlug(
    supabase,
    ownerUsername,
    baseSlug,
    input.documentId,
  );

  const row = {
    document_id: input.documentId,
    creator_id: doc.creator_id,
    owner_username: ownerUsername,
    slug: finalSlug,
    title,
    body_html: bodyHtml,
    blocks_json: blocksParsed,
    font: input.font,
    published_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };

  const insertResult = await supabase
    .from("document_publications")
    .insert(row)
    .select()
    .single();

  if (insertResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: insertResult.error.message,
    });
  }

  const inserted = insertResult.data as DocumentPublicationRow;

  // Live publication path must not also be a redirect source.
  const { error: liveRedirectDeleteError } = await supabase
    .from("document_publication_redirects")
    .delete()
    .eq("from_owner_username", ownerUsername)
    .eq("from_slug", finalSlug);

  if (liveRedirectDeleteError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: liveRedirectDeleteError.message,
    });
  }

  const path = `/${ownerUsername}/${finalSlug}`;
  revalidatePath(path);
  revalidatePublicAuthorPath(ownerUsername);

  return {
    success: true as const,
    publication: inserted,
    publicPath: path,
  };
}

/**
 * Changes the public path only. Content, title, and publish time stay as they are.
 * The slug update and redirect bookkeeping commit in one database function.
 */
export async function updatePublicationSlug(
  input: { documentId: string; slug: string },
  auth: AuthContext,
) {
  const { supabase, userId } = auth;

  const { data: permission, error: permError } = await supabase
    .from("document_permissions")
    .select("id")
    .eq("document_id", input.documentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (permError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: permError.message,
    });
  }

  if (!permission) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to edit this document",
    });
  }

  const { data: existingRaw, error: existingError } = await supabase
    .from("document_publications")
    .select("document_id, creator_id, owner_username, slug")
    .eq("document_id", input.documentId)
    .maybeSingle();

  if (existingError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: existingError.message,
    });
  }

  const existing = existingRaw as Pick<
    DocumentPublicationRow,
    "document_id" | "creator_id" | "owner_username" | "slug"
  > | null;

  if (!existing) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "This document is not published",
    });
  }

  const requested = input.slug.trim();
  if (!requested) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: "Enter a URL slug",
    });
  }

  const finalSlug = await allocateSlug(
    supabase,
    existing.owner_username,
    slugifyTitle(requested),
    input.documentId,
  );

  if (finalSlug === existing.slug) {
    return {
      success: true as const,
      slug: finalSlug,
      publicPath: `/${existing.owner_username}/${finalSlug}`,
    };
  }

  const { error: slugUpdateError } = (await supabase.rpc(
    "update_publication_slug_with_redirect",
    {
      p_document_id: input.documentId,
      p_slug: finalSlug,
    },
  )) as { error: { code?: string; message: string } | null };

  if (slugUpdateError) {
    if (slugUpdateError.code === "23505") {
      throw new TRPCError({
        code: "CONFLICT",
        message: "That URL is already in use. Try a different slug.",
      });
    }
    if (slugUpdateError.code === "42501") {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "You do not have permission to edit this document",
      });
    }
    if (slugUpdateError.code === "P0002") {
      throw new TRPCError({
        code: "NOT_FOUND",
        message: "This document is not published",
      });
    }
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: slugUpdateError.message,
    });
  }

  revalidatePath(`/${existing.owner_username}/${existing.slug}`);
  const publicPath = `/${existing.owner_username}/${finalSlug}`;
  revalidatePath(publicPath);
  revalidatePublicAuthorPath(existing.owner_username);

  return { success: true as const, slug: finalSlug, publicPath };
}

export async function unpublishDocument(documentId: string, auth: AuthContext) {
  const { supabase, userId } = auth;

  const { data: permission, error: permError } = await supabase
    .from("document_permissions")
    .select("id")
    .eq("document_id", documentId)
    .eq("user_id", userId)
    .maybeSingle();

  if (permError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: permError.message,
    });
  }

  if (!permission) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "You do not have permission to unpublish this document",
    });
  }

  const existingResult = await supabase
    .from("document_publications")
    .select("owner_username, slug")
    .eq("document_id", documentId)
    .maybeSingle();

  const existing = existingResult.data as PublicationSlugRow | null;

  const redirectsResult = await supabase
    .from("document_publication_redirects")
    .select("from_owner_username, from_slug")
    .eq("document_id", documentId);

  if (redirectsResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: redirectsResult.error.message,
    });
  }

  const redirects = (redirectsResult.data ??
    []) as PublicationRedirectFromRow[];

  const { error: delError } = await supabase
    .from("document_publications")
    .delete()
    .eq("document_id", documentId);

  if (delError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: delError.message,
    });
  }

  const { error: redirectDelError } = await supabase
    .from("document_publication_redirects")
    .delete()
    .eq("document_id", documentId);

  if (redirectDelError) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: redirectDelError.message,
    });
  }

  if (existing) {
    revalidatePath(`/${existing.owner_username}/${existing.slug}`);
    revalidatePublicAuthorPath(existing.owner_username);
  }
  for (const row of redirects) {
    revalidatePath(`/${row.from_owner_username}/${row.from_slug}`);
  }

  return { success: true as const };
}

/**
 * Rewrites `document_publications.owner_username` for every publication owned by
 * this user so public URLs track the current handle. Writes path-exact redirects
 * from old URLs and collapses redirect chains. Called after profile updates that
 * change that segment. The old handle itself is reserved by the database trigger.
 */
export async function syncPublicationOwnerUsernameForCreator(
  auth: AuthContext,
  nextOwnerUsername: string,
): Promise<void> {
  if (!isValidOwnerPathSegment(nextOwnerUsername)) {
    return;
  }

  const { supabase, userId } = auth;

  const existingResult = await supabase
    .from("document_publications")
    .select("document_id, owner_username, slug")
    .eq("creator_id", userId);

  if (existingResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: existingResult.error.message,
    });
  }

  const existing = (existingResult.data ??
    []) as PublicationSlugWithDocumentRow[];
  const stale = existing.filter(
    (row) => row.owner_username !== nextOwnerUsername,
  );
  if (stale.length === 0) {
    return;
  }

  const blockingResult = await supabase
    .from("document_publication_redirects")
    .select("document_id, from_slug")
    .eq("from_owner_username", nextOwnerUsername)
    .in(
      "from_slug",
      stale.map((row) => row.slug),
    );

  if (blockingResult.error) {
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: blockingResult.error.message,
    });
  }

  const blockingRedirects = (blockingResult.data ?? []) as {
    document_id: string;
    from_slug: string;
  }[];

  const plan = planOwnerHandleChange({
    publications: existing.map((row) => ({
      documentId: row.document_id,
      ownerUsername: row.owner_username,
      slug: row.slug,
    })),
    nextOwnerUsername,
    blockingRedirects: blockingRedirects.map((row) => ({
      documentId: row.document_id,
      slug: row.from_slug,
    })),
  });

  if (!plan.ok) {
    throw new TRPCError({
      code: "CONFLICT",
      message:
        "That handle conflicts with a reserved published URL. Unpublish or rename the conflicting document, then try again.",
    });
  }

  const { error: updateError } = await supabase
    .from("document_publications")
    .update({
      owner_username: nextOwnerUsername,
      updated_at: new Date().toISOString(),
    })
    .eq("creator_id", userId)
    .neq("owner_username", nextOwnerUsername);

  if (updateError) {
    if (updateError.code === "23505") {
      throw new TRPCError({
        code: "CONFLICT",
        message:
          "That handle conflicts with an existing published URL. Unpublish or rename the conflicting document, then try again.",
      });
    }
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: updateError.message,
    });
  }

  for (const move of plan.moves) {
    await recordPublicationPathRedirect(supabase, {
      fromOwnerUsername: move.fromOwnerUsername,
      fromSlug: move.fromSlug,
      toOwnerUsername: move.toOwnerUsername,
      toSlug: move.toSlug,
      documentId: move.documentId,
      creatorId: userId,
    });
    revalidatePath(`/${move.fromOwnerUsername}/${move.fromSlug}`);
    revalidatePath(`/${move.toOwnerUsername}/${move.toSlug}`);
    revalidatePublicAuthorPath(move.fromOwnerUsername);
    revalidatePublicAuthorPath(move.toOwnerUsername);
  }
}
