"use client";

import { Loader2, Pencil } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import * as React from "react";
import type { ReactNode } from "react";

import {
  AppModalFrame,
  appModalHeaderClassName,
} from "~/app/_components/app-modal";
import { DialogTitle } from "~/app/_components/dialog";
import {
  MobileDrawerNavHeader,
  MobileDrawerViewStack,
  MobileMenuDrawer,
  useMobileDrawerLeave,
  useMobileDrawerStage,
} from "~/app/_components/mobile-drawer";
import { PanelHeader } from "~/app/_components/panel-header";
import { Toaster } from "~/app/_components/toaster";
import { MobileProfileFieldEdit } from "~/app/_components/account-settings/mobile-profile-field-edit";
import { MobileProfileHome } from "~/app/_components/account-settings/mobile-profile-home";
import {
  PROFILE_EDITOR_FORM_ID,
  ProfileEditorForm,
  SettingsSaveButton,
  settingsDialogFooterClassName,
} from "~/app/_components/account-settings/profile-editor-form";
import {
  useAccountSettingsForm,
  type AccountSettingsProfile,
} from "~/app/_components/account-settings/use-account-settings-form";
import {
  useAccountSettingsStore,
  type AccountProfileField,
  type AccountSettingsView,
} from "~/hooks/use-account-settings";
import { useBrowserOffline } from "~/hooks/use-browser-offline";
import { SAVE_FEEDBACK_SETTLE_MS } from "~/hooks/use-save-feedback";
import { useIsMobile } from "~/hooks/use-mobile";
import { useUserProfile } from "~/hooks/use-user-profile";
import { publicationOwnerPathSegment } from "~/lib/slug";
import { api } from "~/trpc/react";

/**
 * Owner-only edit surface. At rest it matches the public byline.
 * Hover, keyboard focus, or a device without hover reveals the pencil.
 * The pencil is a marker; the whole area is the control.
 */
export function AuthorProfileEditSurface({
  children,
  extra,
}: {
  children: ReactNode;
  /** Sits inside the same hover target, below the avatar and name. */
  extra?: ReactNode;
}) {
  const openAccountSettings = useAccountSettingsStore((state) => state.open);

  return (
    <div className="group relative -mx-5 -my-4 px-5 py-4">
      <div className="relative">
        {children}
        <Pencil
          aria-hidden
          className="pointer-events-none absolute right-0 top-1/2 z-10 size-4 -translate-y-1/2 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100 [@media(hover:none)]:opacity-100"
        />
      </div>
      {extra}
      <button
        type="button"
        aria-label="Edit profile"
        onClick={() => {
          const mobile = window.matchMedia("(max-width: 767px)").matches;
          if (mobile) {
            useAccountSettingsStore.setState({
              isOpen: true,
              view: "profile",
            });
            return;
          }
          openAccountSettings();
        }}
        className="absolute inset-0 cursor-pointer rounded-md transition-colors duration-150 hover:bg-foreground/[0.03] focus-visible:bg-foreground/[0.03] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
    </div>
  );
}

const PROFILE_FIELD_VIEWS = ["author_name", "username", "bio"] as const;

/**
 * Resting profile form: header, photo, name, handle, bio, and save footer.
 * Loading and the error state use the same floor so the shell does not grow
 * when the profile arrives. Short viewports scroll inside the shell.
 */
const EDIT_PROFILE_DIALOG_MIN_HEIGHT = "min-h-[min(38rem,90vh)]";

/** Handle encoded in the author page URL, independent of later profile refetches. */
function routeOwnerHandle(pathname: string): string {
  const segment = pathname.split("/").find((part) => part.length > 0) ?? "";
  return publicationOwnerPathSegment({ username: segment });
}

/** Focused profile editor for the signed-in author. */
export function AuthorProfileEditModals() {
  const isMobile = useIsMobile();

  return (
    <>
      {isMobile ? <EditProfileDrawer /> : <EditProfileDialog />}
      <Toaster />
    </>
  );
}

function EditProfileDialog() {
  const isOpen = useAccountSettingsStore((state) => state.isOpen);
  const setOpen = useAccountSettingsStore((state) => state.setOpen);
  const [isSaving, setIsSaving] = React.useState(false);
  const { data: profile, isLoading } = useUserProfile();

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next && isSaving) return;
      setOpen(next);
    },
    [isSaving, setOpen],
  );

  const preventDismissWhileSaving = React.useCallback(
    (event: Event) => {
      if (isSaving) event.preventDefault();
    },
    [isSaving],
  );

  return (
    <AppModalFrame
      open={isOpen}
      onOpenChange={handleOpenChange}
      srDescription="Edit your profile photo, name, handle, and bio."
      className={`h-auto max-h-[min(90vh,42rem)] max-w-[31.25rem] ${EDIT_PROFILE_DIALOG_MIN_HEIGHT}`}
      onEscapeKeyDown={preventDismissWhileSaving}
      onPointerDownOutside={preventDismissWhileSaving}
      onInteractOutside={preventDismissWhileSaving}
    >
      <EditProfileDialogBody
        profile={profile}
        isLoading={isLoading}
        onSavingChange={setIsSaving}
      />
    </AppModalFrame>
  );
}

function EditProfileDialogBody({
  profile,
  isLoading,
  onSavingChange,
}: {
  profile: AccountSettingsProfile | undefined;
  isLoading: boolean;
  onSavingChange: (saving: boolean) => void;
}) {
  if (!profile) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <PanelHeader
          titleAs={DialogTitle}
          title="Edit profile"
          className={appModalHeaderClassName}
        />
        <div className="flex flex-1 items-center justify-center">
          {isLoading ? <ProfileLoadingSpinner /> : <UnavailableBody />}
        </div>
      </div>
    );
  }

  return <EditProfileForm profile={profile} onSavingChange={onSavingChange} />;
}

function EditProfileForm({
  profile,
  onSavingChange,
}: {
  profile: AccountSettingsProfile;
  onSavingChange: (saving: boolean) => void;
}) {
  const isOffline = useBrowserOffline();
  const router = useRouter();
  const pathname = usePathname();
  const close = useAccountSettingsStore((state) => state.close);
  const routeHandle = React.useRef(routeOwnerHandle(pathname));

  const editor = useAccountSettingsForm({
    profile,
    onSaved: ({ username }) => {
      const next = publicationOwnerPathSegment({ username });
      close();
      if (next && next !== routeHandle.current) {
        router.push(`/${next}`);
        return;
      }
      router.refresh();
    },
  });

  React.useEffect(() => {
    onSavingChange(editor.isSaving);
    return () => onSavingChange(false);
  }, [editor.isSaving, onSavingChange]);

  return (
    <>
      <PanelHeader
        titleAs={DialogTitle}
        title="Edit profile"
        className={appModalHeaderClassName}
      />
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-3">
        <ProfileEditorForm editor={editor} profile={profile} />
      </div>
      <div className={settingsDialogFooterClassName}>
        <SettingsSaveButton
          formId={PROFILE_EDITOR_FORM_ID}
          idleLabel="Save profile"
          savingLabel="Saving…"
          savedLabel="Saved"
          saveState={editor.saveState}
          disabled={isOffline || editor.saveDisabled}
          isBusy={editor.isBusy}
        />
      </div>
    </>
  );
}

function EditProfileDrawer() {
  const isOpen = useAccountSettingsStore((state) => state.isOpen);
  const setOpen = useAccountSettingsStore((state) => state.setOpen);
  const [isSaving, setIsSaving] = React.useState(false);
  const { data: profile, isLoading } = useUserProfile();

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next && isSaving) return;
      setOpen(next);
    },
    [isSaving, setOpen],
  );

  return (
    <MobileMenuDrawer
      open={isOpen}
      onOpenChange={handleOpenChange}
      dismissible={!isSaving}
    >
      {profile ? (
        <EditProfileDrawerForm profile={profile} onSavingChange={setIsSaving} />
      ) : (
        <>
          <MobileDrawerNavHeader
            title="Profile"
            onBack={() => setOpen(false)}
            onDone={() => undefined}
            doneDisabled
          />
          {isLoading ? <ProfileLoadingSpinner /> : <UnavailableBody />}
        </>
      )}
    </MobileMenuDrawer>
  );
}

function EditProfileDrawerForm({
  profile,
  onSavingChange,
}: {
  profile: AccountSettingsProfile;
  onSavingChange: (saving: boolean) => void;
}) {
  const view = useAccountSettingsStore((state) => state.view);
  const setView = useAccountSettingsStore((state) => state.setView);
  const setOpen = useAccountSettingsStore((state) => state.setOpen);
  const close = useAccountSettingsStore((state) => state.close);
  const router = useRouter();
  const utils = api.useUtils();
  const openedHandle = React.useRef(
    publicationOwnerPathSegment({ username: profile.username }),
  );
  const [childSaving, setChildSaving] = React.useState(false);

  const stage = useMobileDrawerStage<AccountSettingsView>({
    view,
    setView,
    mainView: "profile",
    keyboardView: PROFILE_FIELD_VIEWS,
    measureDeps: [profile],
  });

  const editor = useAccountSettingsForm({
    profile,
    onSaved: () => {
      close();
      router.refresh();
    },
  });

  const dismissLocked = editor.isSaving || childSaving;

  React.useEffect(() => {
    onSavingChange(dismissLocked);
    return () => onSavingChange(false);
  }, [dismissLocked, onSavingChange]);

  const openField = (field: AccountProfileField) => {
    stage.measureMainStage();
    stage.goToView(field, 1);
  };

  const afterFieldSave = () => {
    const cached = utils.user.getCurrentUserProfile.getData();
    const next = publicationOwnerPathSegment({
      username: cached?.username,
    });
    const handleChanged = Boolean(next && next !== openedHandle.current);

    if (handleChanged) {
      close();
      router.push(`/${next}`);
      return;
    }

    if (editor.avatar.isDirty) {
      stage.returnToView("profile");
      router.refresh();
      return;
    }

    close();
    router.refresh();
  };

  const afterFieldSaveRef = React.useRef(afterFieldSave);
  afterFieldSaveRef.current = afterFieldSave;
  const leave = useMobileDrawerLeave();
  const followUpTimer = React.useRef<number | null>(null);

  React.useEffect(() => {
    return () => {
      if (followUpTimer.current != null) {
        window.clearTimeout(followUpTimer.current);
      }
    };
  }, []);

  const scheduleAfterFieldSave = () => {
    if (followUpTimer.current != null) {
      window.clearTimeout(followUpTimer.current);
    }
    followUpTimer.current = window.setTimeout(() => {
      followUpTimer.current = null;
      leave(() => {
        afterFieldSaveRef.current();
      });
    }, SAVE_FEEDBACK_SETTLE_MS);
  };

  return (
    <MobileDrawerViewStack
      view={
        view === "author_name" || view === "username" || view === "bio"
          ? view
          : "profile"
      }
      direction={stage.direction}
      stageMinHeight={stage.stageMinHeight}
      stageIsMeasured={stage.stageIsMeasured}
      stageRef={stage.stageRef}
      getMotionRef={stage.getMotionRef}
      renderView={(currentView) => {
        if (
          currentView === "author_name" ||
          currentView === "username" ||
          currentView === "bio"
        ) {
          return (
            <MobileProfileFieldEdit
              field={currentView}
              profile={profile}
              onBack={() => stage.returnToView("profile")}
              onSaved={() => undefined}
              onSaveCommitted={scheduleAfterFieldSave}
              onSavingChange={setChildSaving}
            />
          );
        }

        return (
          <MobileProfileHome
            profile={profile}
            avatar={editor.avatar}
            submit={() => {
              void editor.submit();
            }}
            isSaving={editor.isSaving}
            isBusy={editor.isBusy}
            saveDisabled={editor.saveDisabled}
            saveState={editor.saveState}
            onBack={() => setOpen(false)}
            onEditAuthorName={() => openField("author_name")}
            onEditHandle={() => openField("username")}
            onEditBio={() => openField("bio")}
          />
        );
      }}
    />
  );
}

function ProfileLoadingSpinner() {
  return (
    <div className="flex justify-center px-6 py-16">
      <Loader2
        className="size-5 animate-spin text-muted-foreground"
        aria-label="Loading profile"
      />
    </div>
  );
}

function UnavailableBody() {
  return (
    <p className="px-6 py-8 text-center text-sm text-muted-foreground">
      We couldn&apos;t load your profile. Try again in a moment.
    </p>
  );
}
