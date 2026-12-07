"use client";

import { Button } from "~/app/_components/button";
import { SaveFeedbackLabel } from "~/app/_components/save-feedback-label";
import type { SaveFeedbackState } from "~/hooks/use-save-feedback";
import { useBrowserOffline } from "~/hooks/use-browser-offline";
import { formSpacing } from "~/lib/form-spacing";
import { cn } from "~/lib/utils";

import { ProfileFields } from "./account-settings-fields";
import { OfflineProfileNotice } from "./offline-notices";
import {
  useAccountSettingsForm,
  type AccountSettingsProfile,
} from "./use-account-settings-form";

export const PROFILE_EDITOR_FORM_ID = "account-settings-profile-form";

export const settingsDialogFooterClassName =
  "flex shrink-0 items-center justify-end gap-2 px-6 py-4";

export type ProfileEditor = ReturnType<typeof useAccountSettingsForm>;

/**
 * Shared profile form. The account dialog adds a section heading; the public
 * author page renders the fields alone.
 */
export function ProfileEditorForm({
  editor,
  profile,
  formId = PROFILE_EDITOR_FORM_ID,
  heading,
}: {
  editor: ProfileEditor;
  profile: AccountSettingsProfile;
  formId?: string;
  heading?: { title: string; description: string };
}) {
  const isOffline = useBrowserOffline();
  const fields = (
    <ProfileFields
      form={editor.form}
      surface="dialog"
      avatar={editor.avatar}
      defaultAvatarColor={profile.default_avatar_background_color}
      isSaving={editor.isSaving}
      disabled={isOffline}
      usernameAvailabilityStatus={editor.usernameAvailabilityStatus}
      usernameSuggestion={editor.usernameSuggestion}
    />
  );
  const notice = isOffline ? <OfflineProfileNotice /> : null;

  return (
    <form id={formId} onSubmit={editor.submit}>
      {heading ? (
        <section className={formSpacing.stack}>
          <div className={formSpacing.tight}>
            <h3 className="text-base font-semibold tracking-tight text-sidebar-foreground">
              {heading.title}
            </h3>
            <p className="text-xs text-muted-foreground">{heading.description}</p>
            {notice}
          </div>
          {fields}
        </section>
      ) : (
        <div className={notice ? formSpacing.stack : undefined}>
          {notice}
          {fields}
        </div>
      )}
    </form>
  );
}

export function SettingsSaveButton({
  formId,
  idleLabel,
  savingLabel,
  savedLabel,
  saveState,
  disabled,
  isBusy,
}: {
  formId: string;
  idleLabel: string;
  savingLabel: string;
  savedLabel: string;
  saveState: SaveFeedbackState;
  disabled: boolean;
  isBusy: boolean;
}) {
  return (
    <Button
      type="submit"
      form={formId}
      size="sm"
      className={cn(
        "active:scale-[0.98]",
        isBusy &&
          "transition-[transform,background-color,color,opacity] duration-200 ease-out disabled:opacity-100",
      )}
      disabled={disabled}
    >
      <SaveFeedbackLabel
        state={saveState}
        idleLabel={idleLabel}
        savingLabel={savingLabel}
        savedLabel={savedLabel}
      />
    </Button>
  );
}
