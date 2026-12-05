import { notFound } from "next/navigation";
import type { Metadata } from "next";

import { PublicAuthorView } from "~/app/_components/public-author-view";
import { authorDisplayLabel } from "~/lib/published-author";
import { getPublicAuthorPage } from "~/server/db/document-publications";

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

export default async function PublicAuthorPage({ params }: PageProps) {
  const { username } = await params;
  const author = await getPublicAuthorPage(username);

  if (!author) {
    notFound();
  }

  const name = authorDisplayLabel(author.profile, author.handle);

  return (
    <PublicAuthorView
      name={name}
      handle={author.handle}
      avatarUrl={author.profile.avatar_url}
      avatarColor={author.profile.default_avatar_background_color}
      writing={author.writing.map((piece) => ({
        title: piece.title,
        href: `/${piece.owner_username}/${piece.slug}`,
        publishedAt: piece.published_at,
      }))}
    />
  );
}
