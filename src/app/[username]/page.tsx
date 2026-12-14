import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { AuthorProfileEditModals } from "~/app/_components/author-profile-edit";
import { PublicAuthorView } from "~/app/_components/public-author-view";
import { authorDisplayLabel } from "~/lib/published-author";
import { getPublicAuthorPage } from "~/server/db/document-publications";
import { createClient } from "~/utils/supabase/server";

export const revalidate = 3600;

type PageProps = {
  params: Promise<{ username: string }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { username } = await params;
  const author = await getPublicAuthorPage(username);

  if (!author) {
    return { title: "Not found — Chptr" };
  }

  const name = authorDisplayLabel(author.profile, author.handle);
  const path = `/${author.handle}`;
  const title = `${name} — Chptr`;
  const description = `Writing by ${name} on Chptr.`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      type: "profile",
      username: author.handle,
      url: path,
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
    },
    alternates: {
      canonical: path,
    },
  };
}

/** True only when this request's session belongs to the profile being viewed. */
async function viewerOwnsProfile(profileId: string): Promise<boolean> {
  const cookieStore = await cookies();
  const hasSession = cookieStore
    .getAll()
    .some((cookie) => cookie.name.includes("-auth-token"));
  if (!hasSession) return false;

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return user?.id === profileId;
}

export default async function PublicAuthorPage({ params }: PageProps) {
  const { username } = await params;
  const author = await getPublicAuthorPage(username);

  if (!author) {
    notFound();
  }

  const name = authorDisplayLabel(author.profile, author.handle);
  const canEdit = await viewerOwnsProfile(author.profileId);

  return (
    <>
      <PublicAuthorView
        name={name}
        handle={author.handle}
        avatarUrl={author.profile.avatar_url}
        avatarColor={author.profile.default_avatar_background_color}
        bio={author.profile.bio}
        canEdit={canEdit}
        writing={author.writing.map((piece) => ({
          title: piece.title,
          href: `/${piece.owner_username}/${piece.slug}`,
          publishedAt: piece.published_at,
        }))}
      />
      {canEdit ? <AuthorProfileEditModals /> : null}
    </>
  );
}
