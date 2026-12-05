// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite icon (suite/suite-icons.ts, #658) of each settings section and group, so Settings draws the same icon as
// Notulia for a shared concept. Groups are named by their English slug (groupSlug), which does not change with the
// interface language; a group missing here gets the "tools" icon.

import {
    Activity,
    AppWindow,
    ArrowDownAZ,
    Boxes,
    Clock,
    ExternalLink,
    Eye,
    History,
    LayoutGrid,
    Moon,
    Shapes,
    Square,
    Sun,
    SunMoon,
    TextCursor,
    Underline,
    Wand2,
} from "lucide-react";
import type { SuiteIcon } from "../suite/suite";
import type { SuiteIconName } from "../suite/suite-icons";
import type { SettingsSectionId } from "./settings-catalog";

export const SettingsSectionConcepts: Record<SettingsSectionId, SuiteIconName> = {
    general: "settings",
    spaces: "workspace",
    appearance: "appearance",
    terminal: "terminal",
    agents: "agent",
    boss: "boss",
    browser: "web",
    mission: "mission",
    notifications: "notifications",
    keyboard: "keyboard",
    mods: "mods",
    secrets: "secrets",
    learned: "thinking",
    tips: "tips",
    advanced: "tools",
    about: "identity",
};

const GroupConcepts: Record<string, SuiteIconName> = {
    thisWorkspace: "workspace",
    sidebar: "display",
    quittingAndClosing: "quitting",
    startup: "startup",
    panels: "panels",
    newViews: "panels",
    filesAndEditor: "notes",
    energy: "power",
    updates: "updates",
    language: "language",
    window: "window",
    "360View": "overview",
    text: "text",
    magnifiedPanel: "magnify",
    look: "appearance",
    theme: "appearance",
    behaviour: "behaviour",
    shell: "shell",
    connections: "connections",
    terminal: "terminal",
    integration: "integration",
    companion: "companion",
    codeReview: "review",
    agents: "agent",
    avatar: "boss",
    whenHeComesToFetchMe: "boss",
    hisAgent: "boss",
    brainstorms: "boss",
    codingAgent: "agent",
    resources: "resources",
    accounts: "accounts",
    browserPanel: "web",
    openingPages: "openExternal",
    downloads: "folder",
    ciCd: "ci",
    lineMap: "lineMap",
    keys: "keyboard",
    app: "configuration",
    appBuilder: "builder",
    debugging: "debugging",
};

export function settingsGroupIcon(slug: string): SuiteIconName {
    return GroupConcepts[slug] ?? "tools";
}

// The icon of each choice where one says more than the label; a choice missing here has none.
const OptionIcons: Record<string, Record<string, SuiteIcon>> = {
    "browser:default": { app: AppWindow, installed: ExternalLink },
    "preview:defaultsort": { name: ArrowDownAZ, type: Shapes, modtime: Clock },
    "cicd:runs": { live: Activity, history: History, builds: Boxes },
    "term:cursor": { block: Square, bar: TextCursor, underline: Underline },
    "moltenterm:view360": { auto: Wand2, grid: LayoutGrid, always: Eye },
    "moltenterm:theme": { dark: Moon, light: Sun, system: SunMoon },
};

export function settingsOptionIcon(key: string, value: string): SuiteIcon {
    return OptionIcons[key]?.[value];
}
