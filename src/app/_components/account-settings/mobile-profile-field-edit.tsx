"use client";

import * as React from "react";

import { Input } from "~/app/_components/input";
import {
  MOBILE_DRAWER_FIELD_INPUT_CLASS,
  MobileDrawerFieldView,
  useMobileDrawerLeave,
} from "~/app/_components/mobile-drawer";
import { SaveFeedbackLabel } from "~/app/_components/save-feedback-label";
import {
  SAVE_FEEDBACK_SETTLE_MS,
  useSaveFeedback,
} from "~/hooks/use-save-feedback";
import { useToast } from "~/hooks/use-toast";
import type { AccountProfileField } from "~/hooks/use-account-settings";
import { signupProfileSchema } from "~/lib/account-schema";
import { authorDisplayName } from "~/lib/published-author";
import { publicHandleUrl } from "~/lib/public-url";
import { spacesToHyphens } from "~/lib/slug";
import { api } from "~/trpc/react";

import type { AccountSettingsProfile } from "./use-account-settings-form";
import {
  useHandleSuggestion,
  useUsernameAvailability,
} from "./use-username-availability";
import { UsernameAvailabilityFeedback } from "./username-availability-feedback";

const FIELD_COPY: Record<
  AccountProfileField,
  { title: string; helperText: string; autoComplete: string }
> = {
  author_name: {
    title: "Author name",
    helperText:
      "The name displayed on your published articles. You can use a pen name.",
    autoComplete: "name",
  },
  username: {
    title: "Handle",
    helperText: `Published articles live at ${publicHandleUrl("your-handle")}.`,
    autoComplete: "username",
  },
};

function errorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : "An unexpected error occurred";
}

function profileFieldValue(
  profile: AccountSettingsProfile,
  field: AccountProfileField,
) {
  if (field === "author_name") {
    return (
      authorDisplayName({
        author_name: profile.author_name,
        first_name: profile.first_name,
        last_name: profile.last_name,
      }) ?? ""
    );
  }
  return profile[field] ?? "";
}

/** Single-field profile editor for the mobile account drawer. */
export function MobileProfileFieldEdit({
  field,
  profile,
  onBack,
  onSaved,
  onSavingChange,
}: {
  field: AccountProfileField;
  profile: AccountSettingsProfile;
  onBack: () => void;
  onSaved: () => void;
  onSavingChange?: (saving: boolean) => void;
}) {
  const copy = FIELD_COPY[field];
  const initialValue = profileFieldValue(profile, field);
  const [draft, setDraft] = React.useState(initialValue);
  const { toast } = useToast();
  const utils = api.useUtils();
  const feedback = useSaveFeedback();
  const leave = useMobileDrawerLeave();
  const updateProfile = api.user.updateProfile.useMutation();

  const availability = useUsernameAvailability(
    field === "username" ? draft : "",
    profile.username,
  );
  const suggestion = useHandleSuggestion(
    field === "username" ? (profile.author_name ?? "") : "",
    field === "username" ? draft : "set",
  );

  React.useEffect(() => {
    setDraft(initialValue);
  }, [initialValue, field]);

  const trimmed = draft.trim();
  const dirty = trimmed !== initialValue.trim();
  const parsed =
    field === "author_name"
      ? signupProfileSchema.shape.author_name.safeParse(trimmed)
      : signupProfileSchema.shape.username.safeParse(trimmed);
  const fieldInvalid = !parsed.success;
  const isBusy =
    feedback.inFlight ||
    feedback.state === "saving" ||
    feedback.state === "saved";
  const isSaving = feedback.inFlight || feedback.state === "saving";

  React.useEffect(() => {
    onSavingChange?.(isSaving);
    return () => onSavingChange?.(false);
  }, [isSaving, onSavingChange]);

  const saveDisabled =
    !dirty ||
    isBusy ||
    fieldInvalid ||
    (field === "username" && (availability.isTaken || availability.isChecking));

  const save = async () => {
    if (
      !dirty ||
      fieldInvalid ||
      availability.isTaken ||
      availability.isChecking ||
      feedback.inFlight ||
      feedback.state === "saving"
    ) {
      return;
    }

    feedback.start();

    try {
      await updateProfile.mutateAsync({
        author_name:
          field === "author_name"
            ? trimmed
            : profileFieldValue(profile, "author_name"),
        username: field === "username" ? trimmed : (profile.username ?? ""),
      });
      await utils.user.getCurrentUserProfile.invalidate();
      await utils.document.getPublicationByDocumentId.invalidate();
      await utils.document.getPublicationOwnerPathSegment.invalidate();
      await feedback.settle("saved");
      feedback.runAfterResult(() => {
        leave(onSaved);
      }, SAVE_FEEDBACK_SETTLE_MS);
    } catch (error) {
      toast({
        variant: "destructive",
        title: "Couldn't update profile",
        description: errorMessage(error),
      });
      await feedback.settle("failed");
    }
  };

  const schemaError = fieldInvalid
    ? parsed.error.issues[0]?.message
    : undefined;

  const inputId = `account-settings-${field}`;
  const helperTextId = `${inputId}-helper`;
  const descriptionId = `${inputId}-description`;
  const showAvailability =
    field === "username" && availability.status !== "idle";
  const description = schemaError ? (
    <p className="text-[0.8rem] font-medium text-destructive">{schemaError}</p>
  ) : showAvailability ? (
    <UsernameAvailabilityFeedback status={availability.status} />
  ) : suggestion ? (
    <p className="text-[0.8rem] text-muted-foreground">
      Suggested:{" "}
      <button
        type="button"
        className="font-medium text-foreground underline-offset-2 hover:underline"
        onClick={() => setDraft(suggestion)}
      >
        {suggestion}
      </button>
    </p>
  ) : undefined;
  const describedBy = [
    description ? descriptionId : null,
    !description ? helperTextId : null,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <MobileDrawerFieldView
      title={copy.title}
      helperText={description ? undefined : copy.helperText}
      helperTextId={description ? undefined : helperTextId}
      description={description}
      descriptionId={description ? descriptionId : undefined}
      doneLabel={<SaveFeedbackLabel state={feedback.state} />}
      disabled={feedback.inFlight || feedback.state === "saving"}
      doneDisabled={saveDisabled}
      doneClassName={isBusy ? "disabled:opacity-100" : undefined}
      dismissKeyboardOnDone={false}
      onBack={onBack}
      onDone={() => {
        void save();
      }}
    >
      <Input
        id={inputId}
        autoComplete={copy.autoComplete}
        placeholder={field === "username" ? "janemitchell" : "Jane Mitchell"}
        autoCapitalize={field === "username" ? "none" : undefined}
        spellCheck={field === "username" ? false : undefined}
        value={draft}
        disabled={feedback.inFlight || feedback.state === "saving"}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(field === "username" ? spacesToHyphens(next) : next);
        }}
        className={MOBILE_DRAWER_FIELD_INPUT_CLASS}
        aria-invalid={Boolean(schemaError) || availability.isTaken}
        aria-describedby={describedBy || undefined}
      />
    </MobileDrawerFieldView>
  );
}
