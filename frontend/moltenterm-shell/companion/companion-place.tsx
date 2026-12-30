// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, a row each in its card (FR-CONV-001, #3159): the project, the worktree, the branch, the checks,
// the pull request and the account. The header of its terminal said all this in one line; its bar only names what is
// unusual, and a click here opens what a click there opened. Read from the same probe as a terminal's header
// (header/term-tree.ts): with nothing known, there is no row.

import type { ReactNode } from "react";
import { runContextClick } from "../header/context-click";
import type { HeaderContextPart } from "../header/header-model";
import { treeParts, useTermTree } from "../header/term-tree";
import { useT } from "../i18n/i18n";
import { usePanelOrigin } from "../panel-cta";
import { accountTagProps } from "../settings/agent-accounts-model";
import { requestAccountMenu } from "../settings/agent-accounts-pane";
import { useScopedAccount } from "../settings/agent-accounts-view";
import { shortSha } from "../status-bar-model";
import { AccountNamed, AccountOffMark } from "../suite/account-tag";
import { BlockRows } from "../suite/suite";

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export type PlaceRow = {
    key: string;
    label: string;
    value: string;
    // Muted, at the end of the row: what kind of folder it is, the commits not pushed, the commit that was checked.
    meta?: string;
    tip?: string;
    // The tree has changes that are not committed.
    dirty?: boolean;
    // A check failed, or the worktree is gone.
    wrong?: boolean;
    part?: HeaderContextPart;
};

const PlaceKeys = ["project", "worktree", "branch", "ci", "pr"];

export function placeRows(parts: HeaderContextPart[], t: Translate): PlaceRow[] {
    const rows: PlaceRow[] = [];
    for (const part of parts.filter((p) => PlaceKeys.includes(p.key))) {
        const row: PlaceRow = {
            key: part.key,
            label: t(`companion.place.${part.key}`),
            value: part.text,
            tip: part.title,
            part: part.click != null ? part : undefined,
        };
        switch (part.key) {
            case "worktree":
                row.wrong = part.marker?.kind === "missing";
                row.meta = row.wrong ? undefined : t("companion.place.isWorktree");
                break;
            case "branch":
                row.meta = part.ahead > 0 ? `↑${part.ahead}` : undefined;
                row.dirty = part.dirty;
                break;
            case "ci":
                row.value = t(`companion.place.checks.${part.ci.status}`);
                row.meta = part.sha ? shortSha(part.sha) : undefined;
                row.wrong = part.ci.status === "failure";
                break;
            case "pr":
                row.meta = part.pr?.draft ? t("companion.place.draft") : undefined;
                break;
        }
        rows.push(row);
    }
    return rows;
}

export function withBranch(rows: PlaceRow[], branch: string, t: Translate): PlaceRow[] {
    if (!branch || rows.some((row) => row.key === "branch")) {
        return rows;
    }
    return [...rows, { key: "branch", label: t("companion.place.branch"), value: branch }];
}

function Row({
    label,
    tip,
    meta,
    onClick,
    testId,
    children,
}: {
    label: string;
    tip?: string;
    meta?: ReactNode;
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    testId: string;
    children: ReactNode;
}) {
    const body = (
        <>
            <span className="mt-cdash-place-k">{label}</span>
            <span className="mt-cdash-place-v">{children}</span>
            {meta ? <span className="mt-cdash-place-m">{meta}</span> : null}
        </>
    );
    if (onClick == null) {
        return (
            <div className="mt-cdash-place-row" data-tip={tip} data-testid={testId}>
                {body}
            </div>
        );
    }
    return (
        <button
            type="button"
            className="mt-cdash-place-row"
            data-tip={tip}
            onClick={(e) => {
                e.stopPropagation();
                onClick(e);
            }}
            data-testid={testId}
        >
            {body}
        </button>
    );
}

// The account the agent runs on, once it has two or more (FR-ACCT-015): its menu is the one its pane has.
function AccountRow({ blockId }: { blockId: string }) {
    const t = useT();
    const view = useScopedAccount();
    if (view == null) {
        return null;
    }
    const off = view.framed ? { label: t("accounts.tag.off") } : undefined;
    return (
        <Row
            label={t("companion.place.account")}
            tip={view.title}
            onClick={(e) => requestAccountMenu(blockId, e.currentTarget)}
            testId="companion-place-account"
        >
            {view.account == null ? (
                <span className="df-acct-named" data-testid="companion-account">
                    <span className="df-acct-name">{view.name}</span>
                    {off ? <AccountOffMark aria-label={off.label} /> : null}
                </span>
            ) : (
                <AccountNamed
                    name={view.name}
                    {...accountTagProps(view.account, t)}
                    off={off}
                    data-testid="companion-account"
                />
            )}
        </Row>
    );
}

// blockId: the agent's terminal. branch: the one the session names, said when the probe of the folder gives none (a terminal
// that is not on this computer).
export function CompanionPlace({ blockId, branch }: { blockId: string; branch?: string }) {
    const t = useT();
    const origin = usePanelOrigin();
    const hasAccount = useScopedAccount() != null;
    const rows = withBranch(placeRows(treeParts(useTermTree(blockId)), t), branch, t);
    if (rows.length === 0 && !hasAccount) {
        return null;
    }
    return (
        <BlockRows className="mt-cdash-place" data-testid="companion-place">
            {rows.map((row) => (
                <Row
                    key={row.key}
                    label={row.label}
                    tip={row.tip}
                    meta={row.meta}
                    onClick={row.part != null ? (e) => runContextClick(row.part, origin(e)) : undefined}
                    testId={`companion-place-${row.key}`}
                >
                    <span className="truncate" data-wrong={row.wrong ? "" : undefined}>
                        {row.value}
                    </span>
                    {row.dirty ? (
                        <span
                            className="shrink-0 text-warning"
                            role="img"
                            data-tip={t("shell.header.dirty")}
                            aria-label={t("shell.header.dirty")}
                        >
                            ●
                        </span>
                    ) : null}
                </Row>
            ))}
            <AccountRow blockId={blockId} />
        </BlockRows>
    );
}
