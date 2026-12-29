// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The frame every panel of Brokk's group wears (FR-BOSS-009, AC18, #2032): a one-line header (the title and its count,
// what sits next to the title, then compact icon buttons with tooltips and the close control) and the body that scrolls
// inside. The group measures the header and the content to give the panel the height it needs (brokk-group-model.ts
// panelHeight), so both carry a data attribute for that.

import { cn, makeIconClass } from "@/util/util";
import { ReactNode } from "react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";

export const PanelHeadAttr = "data-panel-head";
export const PanelContentAttr = "data-panel-content";

// A compact icon button of a header: its label is its tooltip and its accessible name.
export function HeaderIconButton({
    icon,
    label,
    title,
    testId,
    pressed,
    disabled,
    onClick,
}: {
    icon: string;
    label: string;
    title?: string;
    testId: string;
    pressed?: boolean;
    disabled?: boolean;
    onClick: () => void;
}) {
    return (
        <MoltenButton
            type="button"
            variant="icon"
            className={cn("text-11", pressed && "bg-[var(--mt-action-wash)] text-[var(--mt-action-text)]")}
            data-tip={title ?? label}
            aria-label={label}
            aria-pressed={pressed}
            disabled={disabled}
            data-testid={testId}
            onClick={onClick}
        >
            <i className={makeIconClass(icon, true)} aria-hidden />
        </MoltenButton>
    );
}

export function PanelFrame({
    id,
    title,
    count,
    beside,
    actions,
    tools,
    bleed,
    onClose,
    children,
}: {
    id: string;
    title: string;
    // The number of rows the panel lists, when it counts any; the Agents panel adds the launches that wait ("14 · 5 waiting").
    count?: ReactNode;
    // What sits next to the title (the Notifications panel's switch to the archive).
    beside?: ReactNode;
    // The compact icon buttons, before the close control.
    actions?: ReactNode;
    // A bar under the header that stays while the rows scroll (the Agents panel's search and state filter, #2091).
    tools?: ReactNode;
    // The rows go edge to edge: the body takes the panel's side padding back, so a row's own hairline spans the panel.
    bleed?: boolean;
    onClose: () => void;
    children: ReactNode;
}) {
    const t = useT();
    const head = (
        <div className="mt-brokk-gp-head" {...(tools == null ? { [PanelHeadAttr]: "" } : {})}>
            <h2 className="mt-brokk-gp-title" data-testid={`brokk-panel-title-${id}`}>
                {title}
            </h2>
            {count != null ? (
                <span className="mt-brokk-gp-count" data-testid={`brokk-panel-count-${id}`}>
                    {count}
                </span>
            ) : null}
            {beside}
            <span className="flex-1" />
            {actions}
            <HeaderIconButton
                icon="xmark"
                label={t("boss.group.closePanel")}
                testId="brokk-panel-close"
                onClick={onClose}
            />
        </div>
    );
    return (
        <>
            {tools == null ? (
                head
            ) : (
                <div className="mt-brokk-gp-top" {...{ [PanelHeadAttr]: "" }}>
                    {head}
                    {tools}
                </div>
            )}
            <div
                className="mt-brokk-gp-scroll"
                data-bleed={bleed ? "" : undefined}
                data-testid={`brokk-panel-body-${id}`}
            >
                <div {...{ [PanelContentAttr]: "" }}>{children}</div>
            </div>
        </>
    );
}

export function EmptyLine({ text, testId }: { text: string; testId: string }) {
    return (
        <div className="py-3 text-12 text-muted" data-testid={testId}>
            {text}
        </div>
    );
}
