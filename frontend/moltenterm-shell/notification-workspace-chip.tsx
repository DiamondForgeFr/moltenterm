// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

import { cn } from "@/util/util";
import { useT } from "./i18n/i18n";
import { WorkspaceLabel, workspaceLabelText } from "./notification-workspace";
import { WorkspaceIcon } from "./workspace-icon";

// The workspace an item belongs to, at the start of its meta line (#282): the one chip of the notification centre and of
// Brokk's panels (FR-BOSS-009, AC19, #2032), where every row names its own workspace and leads to it. The badge is the
// rail's resolved icon in the workspace's colour, on a faint tint drawn with an inline style: the panel's text colours
// stay on the name, so no accent foreground lands on a tint (#244). In a narrow popover the name truncates and the badge
// never does. dot swaps the badge for the small coloured dot of Brokk's rows (mt-brokk-ws, brokk-group.css), which
// names the workspace alone.
export function WorkspaceChip({ label, onGo, dot }: { label: WorkspaceLabel; onGo: () => void; dot?: boolean }) {
    const t = useT();
    if (label == null) {
        return null;
    }
    const text = workspaceLabelText(label);
    const mark = dot ? (
        <i
            aria-hidden
            data-testid="workspace-dot"
            className="mt-brokk-ws-dot"
            style={{ background: label.color || "var(--mt-text-3)" }}
        />
    ) : (
        <span
            aria-hidden
            data-testid="workspace-badge"
            className="flex h-4 w-4 shrink-0 items-center justify-center rounded-4 text-11"
            style={{
                background: label.color ? `color-mix(in srgb, ${label.color} 18%, transparent)` : "var(--color-hover)",
            }}
        >
            {label.missing ? (
                <i className="fa fa-solid fa-ghost text-muted" />
            ) : (
                <WorkspaceIcon
                    source={{ icon: label.icon, color: label.color, image: label.image, logo: label.logo }}
                    className="text-11"
                />
            )}
        </span>
    );
    const content = (
        <>
            {mark}
            <span className="min-w-0 truncate" data-testid="workspace-name">
                {label.name}
                {label.project && !dot ? <span className="text-muted"> · {label.project}</span> : null}
            </span>
        </>
    );
    if (label.missing) {
        return (
            <span
                className={dot ? "mt-brokk-ws" : "flex min-w-0 max-w-[60%] items-center gap-1 text-secondary"}
                data-testid="workspace-chip"
                data-tip={text}
            >
                {content}
            </span>
        );
    }
    return (
        <button
            type="button"
            data-tip={label.current ? text : t("notif.workspace.goTo", { name: text })}
            aria-label={t(label.current ? "notif.workspace.label" : "notif.workspace.goToLabel", { name: text })}
            data-testid="workspace-chip"
            data-current={label.current ? "true" : undefined}
            onClick={(e) => {
                e.stopPropagation();
                onGo();
            }}
            className={
                dot
                    ? "mt-brokk-ws cursor-pointer hover:text-primary"
                    : cn(
                          "-mx-1 flex min-w-0 max-w-[60%] cursor-pointer items-center gap-1 rounded-6 px-1 text-secondary",
                          "hover:bg-hover hover:text-primary"
                      )
            }
        >
            {content}
        </button>
    );
}
