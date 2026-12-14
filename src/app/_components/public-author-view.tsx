import Link from "next/link";

import { AuthorBio } from "~/app/_components/author-bio";
import { AuthorProfileEditSurface } from "~/app/_components/author-profile-edit";
import { UserAvatar } from "~/app/_components/user-avatar";
import { authorBioText, formatPublishedDate } from "~/lib/published-author";

export type PublicAuthorWritingItem = {
  title: string;
  href: string;
  publishedAt: string;
};

/**
 * Public author archive. A personal column, not the article path header.
 * Rules sit only between pieces, so a single essay has none.
 */
export function PublicAuthorView({
  name,
  handle,
  avatarUrl,
  avatarColor,
  bio,
  writing,
  canEdit = false,
}: {
  name: string;
  handle: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  bio?: string | null;
  writing: PublicAuthorWritingItem[];
  /** Signed-in viewer is this author. */
  canEdit?: boolean;
}) {
  const bioNode = <AuthorBio text={authorBioText(bio)} />;

  const identity = (
    <div className="flex items-center gap-4">
      <UserAvatar
        name={name}
        avatar_url={avatarUrl}
        default_avatar_background_color={avatarColor}
        alt=""
        className="h-16 w-16 text-lg"
      />
      <div className="min-w-0">
        <h1 className="break-words font-lora text-2xl font-medium leading-tight tracking-tight text-foreground md:text-3xl">
          {name}
        </h1>
        <p className="mt-1 break-words text-sm text-muted-foreground">
          @{handle}
        </p>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen flex-col bg-background font-sans text-foreground">
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 pt-12 md:pt-24">
        {canEdit ? (
          <AuthorProfileEditSurface extra={bioNode}>
            {identity}
          </AuthorProfileEditSurface>
        ) : (
          <>
            {identity}
            {bioNode}
          </>
        )}

        <section className="mt-10 md:mt-12">
          <h2 className="text-sm font-medium text-muted-foreground">Writing</h2>
          {writing.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">
              No published writing yet.
            </p>
          ) : (
            <ul className="mt-5 divide-y divide-border/60">
              {writing.map((piece) => (
                <li key={piece.href}>
                  <Link
                    href={piece.href}
                    className="-mx-3 block cursor-pointer rounded-none px-3 py-5 transition-colors duration-150 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    <span className="block break-words font-lora text-xl font-medium leading-snug tracking-tight text-foreground">
                      {piece.title}
                    </span>
                    <time
                      dateTime={piece.publishedAt}
                      className="mt-1 block text-sm text-muted-foreground"
                    >
                      {formatPublishedDate(piece.publishedAt)}
                    </time>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
      <footer className="px-4 pb-10 pt-16 text-center text-xs text-muted-foreground md:pb-12 md:pt-24">
        Published with{" "}
        <Link
          href="/"
          className="font-medium underline-offset-4 transition-colors hover:text-foreground hover:underline"
        >
          Chptr
        </Link>
      </footer>
    </div>
  );
}
