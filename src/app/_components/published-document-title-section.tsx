import Link from "next/link";

import { UserAvatar } from "~/app/_components/user-avatar";
import {
  authorDisplayLabel,
  authorInitials,
  formatPublishedDate,
  type PublishedAuthorProfileRow,
} from "~/lib/published-author";
import { cn } from "~/lib/utils";

export type PublishedDocumentTitleSectionProps = {
  title: string;
  authorProfile: PublishedAuthorProfileRow | null;
  ownerUsername: string;
  publishedAt: string;
  /** Phone-width preview: keep the smaller title even on a wide screen. */
  compact?: boolean;
  /** Optional. Omitted on published pages. */
  authorNameClassName?: string;
  /** Optional. Omitted on published pages. */
  avatarClassName?: string;
  /** Optional. Omitted on published pages; otherwise derived from the byline. */
  initials?: string;
  /**
   * Public author archive. Set on published articles so the name and avatar
   * link there. Omitted in previews.
   */
  authorHref?: string;
};

export function PublishedDocumentTitleSection({
  title,
  authorProfile,
  ownerUsername,
  publishedAt,
  compact = false,
  authorNameClassName,
  avatarClassName,
  initials,
  authorHref,
}: PublishedDocumentTitleSectionProps) {
  const authorLabel = authorDisplayLabel(authorProfile, ownerUsername);
  const dateLabel = formatPublishedDate(publishedAt);
  const avatar = (
    <UserAvatar
      name={authorLabel}
      avatar_url={authorProfile?.avatar_url ?? null}
      default_avatar_background_color={
        authorProfile?.default_avatar_background_color ?? null
      }
      alt={authorHref ? "" : authorLabel}
      initials={initials ?? authorInitials(authorLabel)}
      className={cn("h-12 w-12 rounded-full", avatarClassName)}
    />
  );

  return (
    <section
      className={cn("mx-auto max-w-3xl px-4 pt-10", !compact && "md:pt-14")}
    >
      <h1
        className={cn(
          "document-title mb-6 break-words text-3xl font-semibold tracking-tight text-foreground",
          !compact && "md:text-4xl",
        )}
      >
        {title}
      </h1>
      <div className="mb-10 flex items-center gap-3 border-b pb-4 font-sans">
        {authorHref ? (
          <Link
            href={authorHref}
            tabIndex={-1}
            aria-hidden
            className="shrink-0 rounded-full transition-opacity hover:opacity-80"
          >
            {avatar}
          </Link>
        ) : (
          avatar
        )}
        <div className="min-w-0 text-left">
          {authorHref ? (
            <Link
              href={authorHref}
              className={cn(
                "text-sm font-medium text-foreground underline-offset-4 hover:underline",
                authorNameClassName,
              )}
            >
              {authorLabel}
            </Link>
          ) : (
            <p
              className={cn(
                "text-sm font-medium text-foreground",
                authorNameClassName,
              )}
            >
              {authorLabel}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            <time dateTime={publishedAt}>{dateLabel}</time>
          </p>
        </div>
      </div>
    </section>
  );
}
