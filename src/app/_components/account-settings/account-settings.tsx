"use client";

import * as React from "react";
import {
  ChevronRight,
  Lock,
  LogOut,
  Moon,
  Sun,
  Trash2,
  User,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";

import {
  AppModalFrame,
  appModalHeaderClassName,
} from "~/app/_components/app-modal";
import { DialogTitle } from "~/app/_components/dialog";
import {
  MobileActionButtonRow,
  MobileActionGroup,
} from "~/app/_components/mobile-action-rows";
import {
  MobileDrawerScreenHeader,
  MobileDrawerViewStack,
  MobileMenuDrawer,
  useMobileDrawerStage,
} from "~/app/_components/mobile-drawer";
import { PanelHeader } from "~/app/_components/panel-header";
import { Skeleton } from "~/app/_components/skeleton";
import {
  useAccountSettingsStore,
  type AccountProfileField,
  type AccountSettingsView,
} from "~/hooks/use-account-settings";
import { useDocumentTrashStore } from "~/hooks/use-document-trash";
import { useIsMobile } from "~/hooks/use-mobile";
import { useBrowserOffline } from "~/hooks/use-browser-offline";
import { useUserProfile } from "~/hooks/use-user-profile";
import { authorDisplayName } from "~/lib/published-author";
import { formSpacing } from "~/lib/form-spacing";
import { cn } from "~/lib/utils";
import { createClient } from "~/utils/supabase/client";

import {
  ChangePasswordSection,
  MobileChangePassword,
} from "./change-password-form";
import { MobileProfileFieldEdit } from "./mobile-profile-field-edit";
import { MobileProfileHome } from "./mobile-profile-home";
import {
  PROFILE_EDITOR_FORM_ID,
  ProfileEditorForm,
  SettingsSaveButton,
  settingsDialogFooterClassName,
} from "./profile-editor-form";
import {
  useAccountSettingsForm,
  type AccountSettingsProfile,
} from "./use-account-settings-form";
import { useChangePassword } from "./use-change-password";
import { OfflinePasswordUnavailable } from "./offline-notices";

/** Field editors and password open the keyboard; the profile list does not. */
const KEYBOARD_VIEWS: readonly AccountSettingsView[] = [
  "author_name",
  "username",
  "bio",
  "password",
];

const PROFILE_FIELDS: readonly AccountProfileField[] = [
  "author_name",
  "username",
  "bio",
];

function isProfileField(
  view: AccountSettingsView,
): view is AccountProfileField {
  return (PROFILE_FIELDS as readonly string[]).includes(view);
}

type DialogSectionId = "profile" | "password";

const DIALOG_SECTIONS: readonly {
  id: DialogSectionId;
  label: string;
  icon: typeof User;
}[] = [
  { id: "profile", label: "Profile", icon: User },
  { id: "password", label: "Password", icon: Lock },
];

const PASSWORD_FORM_ID = "account-settings-password-form";

/** Tall enough for photo, name, handle, and bio; short screens scroll. */
const DIALOG_SHELL_HEIGHT = "h-[min(90vh,42rem)]";
/** +1% so the extra offline notice line fits without clipping. */
const DIALOG_SHELL_HEIGHT_OFFLINE = "h-[min(91vh,42.42rem)]";

function LoadingFields({ rows }: { rows: number }) {
  return (
    <div className="space-y-4 px-6 py-6">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="space-y-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-9 w-full" />
        </div>
      ))}
    </div>
  );
}

function UnavailableBody() {
  return (
    <p className="px-6 py-8 text-center text-sm text-muted-foreground">
      We couldn&apos;t load your account details. Try again in a moment.
    </p>
  );
}

function DialogSection({
  title,
  description,
  notice,
  children,
}: {
  title: string;
  description: string;
  notice?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={formSpacing.stack}>
      <div className={formSpacing.tight}>
        <h3 className="text-base font-semibold tracking-tight text-sidebar-foreground">
          {title}
        </h3>
        <p className="text-xs text-muted-foreground">{description}</p>
        {notice}
      </div>
      {children}
    </section>
  );
}

function AccountSettingsDialogNav({
  section,
  onSectionChange,
}: {
  section: DialogSectionId;
  onSectionChange: (section: DialogSectionId) => void;
}) {
  return (
    <nav
      aria-label="Account sections"
      className="flex w-44 shrink-0 flex-col gap-1 p-3"
    >
      {DIALOG_SECTIONS.map(({ id, label, icon: Icon }) => {
        const isActive = section === id;
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSectionChange(id)}
            className={cn(
              "flex items-center gap-2 rounded-sm px-2.5 py-2 text-left text-sm transition-colors",
              "outline-none focus-visible:ring-1 focus-visible:ring-ring",
              isActive
                ? "bg-sidebar-accent font-medium text-sidebar-accent-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
            )}
            aria-current={isActive ? "page" : undefined}
          >
            <Icon className="size-4 shrink-0" aria-hidden />
            {label}
          </button>
        );
      })}
    </nav>
  );
}

function AccountSettingsDialogBody({
  profile,
  onSavingChange,
}: {
  profile: AccountSettingsProfile;
  onSavingChange?: (saving: boolean) => void;
}) {
  const [section, setSection] = React.useState<DialogSectionId>("profile");
  const isOffline = useBrowserOffline();

  const profileForm = useAccountSettingsForm({ profile });
  const passwordForm = useChangePassword();
  const isSaving = profileForm.isSaving || passwordForm.isSaving;

  React.useEffect(() => {
    onSavingChange?.(isSaving);
    return () => onSavingChange?.(false);
  }, [isSaving, onSavingChange]);

  const active =
    section === "profile"
      ? {
          formId: PROFILE_EDITOR_FORM_ID,
          saveDisabled: profileForm.saveDisabled,
          isBusy: profileForm.isBusy,
          saveState: profileForm.saveState,
          idleLabel: "Save Profile",
          savingLabel: "Saving…",
          savedLabel: "Saved",
        }
      : {
          formId: PASSWORD_FORM_ID,
          saveDisabled: passwordForm.saveDisabled,
          isBusy: passwordForm.isBusy,
          saveState: passwordForm.saveState,
          idleLabel: "Update Password",
          savingLabel: "Updating…",
          savedLabel: "Updated",
        };

  return (
    <>
      <PanelHeader
        titleAs={DialogTitle}
        title="Account"
        className={appModalHeaderClassName}
      />

      <div className="flex min-h-0 flex-1">
        <AccountSettingsDialogNav
          section={section}
          onSectionChange={setSection}
        />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-6 py-3">
          {/* Keep both mounted so in-progress edits survive section switches. */}
          <div hidden={section !== "profile"}>
            <ProfileEditorForm
              editor={profileForm}
              profile={profile}
              heading={{
                title: "Profile",
                description:
                  "Your photo, name, the handle used in your public document URLs, and an optional bio.",
              }}
            />
          </div>
          <div hidden={section !== "password"}>
            {isOffline ? (
              <OfflinePasswordUnavailable />
            ) : (
              <DialogSection
                title="Password"
                description="Confirm your current password, then choose a new one of at least 8 characters."
              >
                <ChangePasswordSection
                  form={passwordForm.form}
                  formId={PASSWORD_FORM_ID}
                  onSubmit={passwordForm.submit}
                  reauthRequired={passwordForm.reauthRequired}
                  successMessage={
                    passwordForm.saveState === "saved"
                      ? "Password updated"
                      : null
                  }
                />
              </DialogSection>
            )}
          </div>
        </div>
      </div>

      {isOffline && section === "password" ? null : (
        <div className={settingsDialogFooterClassName}>
          <SettingsSaveButton
            formId={active.formId}
            idleLabel={active.idleLabel}
            savingLabel={active.savingLabel}
            savedLabel={active.savedLabel}
            saveState={active.saveState}
            disabled={isOffline || active.saveDisabled}
            isBusy={active.isBusy}
          />
        </div>
      )}
    </>
  );
}

function AccountSettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: profile, isLoading } = useUserProfile();
  const [isSaving, setIsSaving] = React.useState(false);
  const isOffline = useBrowserOffline();

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next && isSaving) return;
      onOpenChange(next);
    },
    [isSaving, onOpenChange],
  );

  const preventDismissWhileSaving = React.useCallback(
    (event: Event) => {
      if (isSaving) event.preventDefault();
    },
    [isSaving],
  );

  return (
    <AppModalFrame
      open={open}
      onOpenChange={handleOpenChange}
      srDescription="Manage your profile and password."
      className={isOffline ? DIALOG_SHELL_HEIGHT_OFFLINE : DIALOG_SHELL_HEIGHT}
      onEscapeKeyDown={preventDismissWhileSaving}
      onPointerDownOutside={preventDismissWhileSaving}
      onInteractOutside={preventDismissWhileSaving}
    >
      {profile ? (
        <AccountSettingsDialogBody
          profile={profile}
          onSavingChange={setIsSaving}
        />
      ) : (
        <>
          <PanelHeader
            titleAs={DialogTitle}
            title="Account"
            className={appModalHeaderClassName}
          />
          <div className="min-h-0 flex-1">
            {isLoading ? <LoadingFields rows={3} /> : <UnavailableBody />}
          </div>
        </>
      )}
    </AppModalFrame>
  );
}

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

function AccountSettingsDrawerBody({
  profile,
  onSavingChange,
}: {
  profile: AccountSettingsProfile;
  onSavingChange?: (saving: boolean) => void;
}) {
  const view = useAccountSettingsStore((state) => state.view);
  const setView = useAccountSettingsStore((state) => state.setView);
  const closeAccount = useAccountSettingsStore((state) => state.close);
  const openTrash = useDocumentTrashStore((state) => state.open);

  const stage = useMobileDrawerStage<AccountSettingsView>({
    view,
    setView,
    mainView: "main",
    keyboardView: KEYBOARD_VIEWS,
    measureDeps: [profile],
  });

  const { avatar, submit, isSaving, isBusy, saveDisabled, saveState } =
    useAccountSettingsForm({
      profile,
    });
  const isOffline = useBrowserOffline();
  const [childSaving, setChildSaving] = React.useState(false);
  const dismissLocked = isSaving || childSaving;
  const { theme, setTheme } = useTheme();
  const router = useRouter();
  const queryClient = useQueryClient();

  React.useEffect(() => {
    onSavingChange?.(dismissLocked);
    return () => onSavingChange?.(false);
  }, [dismissLocked, onSavingChange]);

  const openSubView = React.useCallback(
    (next: AccountSettingsView) => {
      stage.measureMainStage();
      stage.goToView(next, 1);
    },
    [stage],
  );

  const returnToProfile = React.useCallback(() => {
    stage.returnToView("profile");
  }, [stage]);

  const returnToMain = React.useCallback(() => {
    stage.returnToMainView();
  }, [stage]);

  const fullName = authorDisplayName(profile) ?? "";

  const handleSignOut = async () => {
    if (isOffline) return;
    const supabase = createClient();
    await supabase.auth.signOut();
    queryClient.clear();
    router.push("/login");
  };

  const renderMainView = () => (
    <div className="pb-6">
      <MobileDrawerScreenHeader
        title="Account"
        description="Manage your profile and password."
      />
      <div className={cn("px-4", formSpacing.stack)}>
        <MobileActionGroup>
          <MobileActionButtonRow
            icon={User}
            label="Profile"
            trailing={<RowTrailing value={fullName} />}
            onClick={() => openSubView("profile")}
          />
          <MobileActionButtonRow
            icon={Lock}
            label="Password"
            trailing={<RowTrailing />}
            onClick={() => openSubView("password")}
          />
          <MobileActionButtonRow
            icon={theme === "dark" ? Sun : Moon}
            label={theme === "dark" ? "Light mode" : "Dark mode"}
            onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          />
        </MobileActionGroup>
        <MobileActionGroup>
          <MobileActionButtonRow
            icon={Trash2}
            label="Trash"
            onClick={() => {
              openTrash();
              window.setTimeout(() => closeAccount(), 0);
            }}
          />
          <MobileActionButtonRow
            icon={LogOut}
            label="Log out"
            disabled={isOffline}
            onClick={() => {
              void handleSignOut();
            }}
          />
        </MobileActionGroup>
      </div>
    </div>
  );

  const renderProfileView = () => (
    <MobileProfileHome
      profile={profile}
      avatar={avatar}
      submit={() => {
        void submit();
      }}
      isSaving={isSaving}
      isBusy={isBusy}
      saveDisabled={saveDisabled}
      saveState={saveState}
      onBack={stage.returnToMainView}
      onEditAuthorName={() => openSubView("author_name")}
      onEditHandle={() => openSubView("username")}
      onEditBio={() => openSubView("bio")}
    />
  );

  return (
    <MobileDrawerViewStack
      view={view}
      direction={stage.direction}
      stageMinHeight={stage.stageMinHeight}
      stageIsMeasured={stage.stageIsMeasured}
      stageRef={stage.stageRef}
      getMotionRef={stage.getMotionRef}
      renderView={(currentView) => {
        if (currentView === "profile") {
          return renderProfileView();
        }

        if (isProfileField(currentView)) {
          return (
            <MobileProfileFieldEdit
              field={currentView}
              profile={profile}
              onBack={returnToProfile}
              onSaved={returnToProfile}
              onSavingChange={setChildSaving}
            />
          );
        }

        if (currentView === "password") {
          return (
            <MobileChangePassword
              onBack={returnToMain}
              onSaved={returnToMain}
              onSavingChange={setChildSaving}
            />
          );
        }

        return renderMainView();
      }}
    />
  );
}

function AccountSettingsDrawer({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { data: profile, isLoading } = useUserProfile();
  const [isSaving, setIsSaving] = React.useState(false);

  const handleOpenChange = React.useCallback(
    (next: boolean) => {
      if (!next && isSaving) return;
      onOpenChange(next);
    },
    [isSaving, onOpenChange],
  );

  return (
    <MobileMenuDrawer
      open={open}
      onOpenChange={handleOpenChange}
      dismissible={!isSaving}
    >
      {profile ? (
        <AccountSettingsDrawerBody
          profile={profile}
          onSavingChange={setIsSaving}
        />
      ) : (
        <div className="pb-6">
          <MobileDrawerScreenHeader
            title="Account"
            description="Manage your profile and password."
          />
          {isLoading ? <LoadingFields rows={2} /> : <UnavailableBody />}
        </div>
      )}
    </MobileMenuDrawer>
  );
}

/** Account settings: a centered modal on desktop, a bottom drawer on mobile. */
export function AccountSettings() {
  const isOpen = useAccountSettingsStore((state) => state.isOpen);
  const setOpen = useAccountSettingsStore((state) => state.setOpen);
  const isMobile = useIsMobile();

  if (isMobile) {
    return <AccountSettingsDrawer open={isOpen} onOpenChange={setOpen} />;
  }

  return <AccountSettingsDialog open={isOpen} onOpenChange={setOpen} />;
}
