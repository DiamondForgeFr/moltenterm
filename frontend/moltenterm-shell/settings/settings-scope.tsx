// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Who a settings block applies to (FR-SHELL-101): a tag on the top border of every block of Preferences and of the
// workspace sheet, across from the block's name, and the notice on an app setting that workspaces replace with their
// own value. The workspace scope takes the workspace's colour (--mt-place marks the place, #1319); the app scope stays
// neutral.

import { cn } from "@/util/util";
import { useT, useTCount } from "../i18n/i18n";
import { BlockCount } from "../suite/suite";

export type SettingsScopeKind = "app" | "workspace" | "project";

const ScopeIcons: Record<SettingsScopeKind, string> = {
    app: "globe",
    workspace: "layer-group",
    project: "folder",
};

export function ScopeLine({ scope, className }: { scope: SettingsScopeKind; className?: string }) {
    const t = useT();
    return (
        <span
            data-scope={scope}
            className={cn(
                "flex items-center gap-1.5 text-11 leading-4",
                scope === "app" ? "text-muted" : "text-(--mt-place)",
                className
            )}
        >
            <i className={`fa fa-solid fa-${ScopeIcons[scope]} shrink-0 text-10`} aria-hidden />
            <span className="min-w-0 truncate">{t(`settings.scope.${scope}`)}</span>
        </span>
    );
}

// The scope on a suite block's top line, after its label: passed as the block's count (#2629), so it costs the block no
// height and sits on the left of the line with the other counts. It is the suite's one count pill (BlockCount, #2645),
// which has no fill of its own: the line is cut where it sits (suite.css).
export function BlockScopeTag({ scope }: { scope: SettingsScopeKind }) {
    const t = useT();
    return (
        <BlockCount
            data-scope={scope}
            className={cn("max-w-[50%] overflow-hidden", scope !== "app" && "text-(--mt-place)")}
        >
            <i className={`fa fa-solid fa-${ScopeIcons[scope]} shrink-0 text-10`} aria-hidden />
            <span className="min-w-0 truncate">{t(`settings.scope.${scope}`)}</span>
        </BlockCount>
    );
}

// What a block stands for, on its line after its label: the emblem chosen, "optional", how many are ticked. It is the
// suite's count pill with any content, passed as the block's count (#2629, #2645).
export function BlockTag({ children, className, ...rest }: React.HTMLAttributes<HTMLSpanElement>) {
    return (
        <BlockCount {...rest} className={cn("max-w-[55%] overflow-hidden", className)}>
            {children}
        </BlockCount>
    );
}

// "Overridden in 2 workspaces" on an app setting, the workspaces' names on hover.
export function OverriddenNotice({ names }: { names: string[] }) {
    const t = useT();
    const tCount = useTCount();
    if (names == null || names.length === 0) {
        return null;
    }
    const text = tCount("settings.overridden", names.length);
    return (
        <div
            data-overridden={names.length}
            className="flex min-w-0 items-center gap-1.5 text-11 leading-4 text-(--mt-place)"
            data-tip={t("settings.overridden.title", { names: names.join(", ") })}
        >
            <i className="fa fa-solid fa-layer-group text-10" aria-hidden />
            <span className="truncate">{text}</span>
        </div>
    );
}
