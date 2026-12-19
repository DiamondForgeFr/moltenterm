// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

import { MessageModal } from "@/app/modals/messagemodal";
import { onDemandComponent } from "../../moltenterm-shell/lazy/component-lazy"; // MOLTENTERM-PATCH (#3022)
import { MoltentermCommandPaletteModal } from "../../moltenterm-shell/palette/palette-modal"; // MOLTENTERM-PATCH (#111)
import { MoltentermShortcutsSheet } from "../../moltenterm-shell/shortcuts/shortcuts-sheet"; // MOLTENTERM-PATCH (#370)
import { AboutModal } from "./moltenterm-about"; // MOLTENTERM-PATCH (#4): Moltenterm's About panel
import { UserInputModal } from "./userinputmodal";

// MOLTENTERM-PATCH (#3022): Wave's onboarding and the app builder's dialogs load when they are first drawn (the builder's
// window pushes them), out of the JS every tab view evaluates. The keys are the displayNames the components set.
const modalRegistry: { [key: string]: React.ComponentType<any> } = {
    NewInstallOnboardingModal: onDemandComponent(() =>
        import("@/app/onboarding/onboarding").then((m) => m.NewInstallOnboardingModal)
    ),
    // MOLTENTERM-PATCH (#2827): no upgrade onboarding modals; they were never mounted since #161 and linked to
    // Wave's online docs (docs.waveterm.dev).
    [UserInputModal.displayName || "UserInputModal"]: UserInputModal,
    [AboutModal.displayName || "AboutModal"]: AboutModal,
    [MessageModal.displayName || "MessageModal"]: MessageModal,
    PublishAppModal: onDemandComponent(() => import("@/builder/builder-apppanel").then((m) => m.PublishAppModal)),
    RenameFileModal: onDemandComponent(() => import("@/builder/builder-apppanel").then((m) => m.RenameFileModal)),
    DeleteFileModal: onDemandComponent(() => import("@/builder/builder-apppanel").then((m) => m.DeleteFileModal)),
    SetSecretDialog: onDemandComponent(() => import("@/builder/tabs/builder-secrettab").then((m) => m.SetSecretDialog)),
    // MOLTENTERM-PATCH (#111): the global command palette (frontend/moltenterm-shell/palette/)
    [MoltentermCommandPaletteModal.displayName]: MoltentermCommandPaletteModal,
    // MOLTENTERM-PATCH (#370): the shortcuts sheet (frontend/moltenterm-shell/shortcuts/)
    [MoltentermShortcutsSheet.displayName]: MoltentermShortcutsSheet,
};

export const getModalComponent = (key: string): React.ComponentType<any> | undefined => {
    return modalRegistry[key];
};
