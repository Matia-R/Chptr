import Link from "next/link";

import { UserAvatar } from "~/app/_components/user-avatar";
import { formatPublishedDate } from "~/lib/published-author";

export type PublicAuthorWritingItem = {
  title: string;
  href: string;
  publishedAt: string;
};

/**
 * Public author archive. Same chrome as a published article: header, column,
 * and type. Rules sit only between pieces, so a single essay has none.
 */
export function PublicAuthorView({
  name,
  handle,
  avatarUrl,
  avatarColor,
  writing,
}: {
  name: string;
  handle: string;
  avatarUrl: string | null;
  avatarColor: string | null;
  writing: PublicAuthorWritingItem[];
}) {
  return (
    <div className="min-h-screen bg-background font-sans text-foreground">
      <header className="border-b border-border/60 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80">
        <div className="mx-auto flex max-w-3xl items-center px-4 py-4">
          <p className="min-w-0 truncate text-left text-sm text-foreground/90">
            {handle}
          </p>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 pb-24 pt-10 md:pt-14">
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

        <section className="mt-10 md:mt-12">
          <h2 className="text-sm font-medium text-muted-foreground">
            Writing
          </h2>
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
                    className="-mx-3 block cursor-pointer rounded-md px-3 py-5 transition-colors duration-150 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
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
    </div>
  );
}
