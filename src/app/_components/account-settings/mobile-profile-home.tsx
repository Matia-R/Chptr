"use client";

import { AlignLeft, AtSign, ChevronRight, User } from "lucide-react";

import {
  MobileActionButtonRow,
  MobileActionGroup,
} from "~/app/_components/mobile-action-rows";
import { MobileDrawerNavHeader } from "~/app/_components/mobile-drawer";
import { SaveFeedbackLabel } from "~/app/_components/save-feedback-label";
import type { SaveFeedbackState } from "~/hooks/use-save-feedback";
import { useBrowserOffline } from "~/hooks/use-browser-offline";
import { normalizeAuthorBio } from "~/lib/account-schema";
import { authorDisplayName } from "~/lib/published-author";

import { AvatarField } from "./avatar-field";
import { OfflineProfileNotice } from "./offline-notices";
import type { AccountSettingsProfile } from "./use-account-settings-form";
import type { useAvatarDraft } from "./use-avatar-draft";

type AvatarDraft = ReturnType<typeof useAvatarDraft>;

function RowTrailing({ value }: { value?: string }) {
  return (
    <span className="flex items-center gap-1.5">
      {value ? (
        <span className="max-w-[9rem] truncate text-[15px]">{value}</span>
      ) : null}
      <ChevronRight className="size-5 shrink-0" aria-hidden />
    </span>
  );
}

/** Photo, author name, handle, and bio screen inside the mobile profile drawer. */
export function MobileProfileHome({
  profile,
  avatar,
  submit,
  isSaving,
  isBusy,
  saveDisabled,
  saveState,
  onBack,
  onEditAuthorName,
  onEditHandle,
  onEditBio,
}: {
  profile: AccountSettingsProfile;
  avatar: AvatarDraft;
  submit: () => void;
  isSaving: boolean;
  isBusy: boolean;
  saveDisabled: boolean;
  saveState: SaveFeedbackState;
  onBack: () => void;
  onEditAuthorName: () => void;
  onEditHandle: () => void;
  onEditBio: () => void;
}) {
  const isOffline = useBrowserOffline();

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <MobileDrawerNavHeader
        title="Profile"
        backLabel="Back"
        doneLabel={<SaveFeedbackLabel state={saveState} />}
        disabled={isSaving}
        // Save is only for avatar changes on this screen.
        doneDisabled={isOffline || saveDisabled || isBusy || !avatar.isDirty}
        doneClassName={isBusy ? "disabled:opacity-100" : undefined}
        onBack={onBack}
        onDone={submit}
      />
      <div className="flex flex-col gap-6 px-4 pb-8 pt-2">
        {isOffline ? <OfflineProfileNotice /> : null}
        <AvatarField
          draft={avatar}
          name={authorDisplayName(profile) ?? ""}
          defaultAvatarColor={profile.default_avatar_background_color}
          disabled={isOffline || isSaving}
        />
        <MobileActionGroup>
          <MobileActionButtonRow
            icon={User}
            label="Author name"
            trailing={<RowTrailing value={profile.author_name ?? undefined} />}
            disabled={isOffline || isBusy}
            onClick={onEditAuthorName}
          />
          <MobileActionButtonRow
            icon={AtSign}
            label="Handle"
            trailing={
              <RowTrailing
                value={profile.username ? `@${profile.username}` : undefined}
              />
            }
            disabled={isOffline || isBusy}
            onClick={onEditHandle}
          />
          <MobileActionButtonRow
            icon={AlignLeft}
            label="Bio"
            trailing={
              <RowTrailing
                value={normalizeAuthorBio(profile.bio) ?? undefined}
              />
            }
            disabled={isOffline || isBusy}
            onClick={onEditBio}
          />
        </MobileActionGroup>
      </div>
    </form>
  );
}
