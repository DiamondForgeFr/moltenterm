// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, on one wrapping line of its card (FR-CONV-001, #3159, #3199): the project, the worktree, the
// branch, the checks, the pull request and the account, each its icon and its value. A click opens what the same part of a
// terminal's header opens, and a fact that has more to say than the line opens a popover (companion-place-tip.tsx). Read from
// the same probe as that header (header/term-tree.ts): with nothing known, there is no line.

import { cn } from "@/util/util";
import {
    CircleCheck,
    CircleDashed,
    CircleX,
    Folder,
    FolderGit2,
    GitBranch,
    GitPullRequest,
    type LucideIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { runContextClick } from "../header/context-click";
import { treeParts, useTermTree } from "../header/term-tree";
import { useT, useTCount } from "../i18n/i18n";
import { usePanelOrigin } from "../panel-cta";
import { accountTagProps } from "../settings/agent-accounts-model";
import { requestAccountMenu } from "../settings/agent-accounts-pane";
import { useScopedAccount } from "../settings/agent-accounts-view";
import { AccountNamed, AccountOffMark } from "../suite/account-tag";
import { BlockRows } from "../suite/suite";
import { InteractiveTip, useInteractiveTip } from "../suite/tips";
import { factName, type PlaceDetail, type PlaceFact, placeFacts, withBranch } from "./companion-place-model";
import { PlaceTipBody } from "./companion-place-tip";

const FactIcons: Record<string, LucideIcon> = {
    project: Folder,
    worktree: FolderGit2,
    branch: GitBranch,
    pr: GitPullRequest,
};

const CheckIcons: Record<string, LucideIcon> = {
    success: CircleCheck,
    failure: CircleX,
    running: CircleDashed,
};

type FactProps = {
    name: string;
    // An ordinary tip, which its host shows only when it adds something to what the fact shows: a value that is cut.
    tip: string;
    detail?: PlaceDetail;
    icon?: LucideIcon;
    wrong?: boolean;
    className?: string;
    onClick?: (e: React.MouseEvent<HTMLButtonElement>) => void;
    testId: string;
    children: ReactNode;
};

function Fact({ name, tip, detail, icon: Icon, wrong, className, onClick, testId, children }: FactProps) {
    const popover = useInteractiveTip({ placement: "top-start", enabled: detail != null });
    const shared = {
        className: cn("mt-cdash-place-fact", className),
        "data-wrong": wrong ? "" : undefined,
        "aria-label": name,
        "data-testid": testId,
    };
    const body = (
        <>
            {Icon ? <Icon aria-hidden /> : null}
            {children}
        </>
    );
    if (onClick == null && detail == null) {
        return (
            <span role="group" data-tip={tip} {...shared}>
                {body}
            </span>
        );
    }
    const close = () => popover.floating.context.onOpenChange(false);
    return (
        <>
            <button
                type="button"
                ref={popover.setReference}
                data-tip={detail == null ? tip : undefined}
                data-popover={detail != null ? "" : undefined}
                {...shared}
                {...popover.getReferenceProps({
                    onClick: (e) => {
                        e.stopPropagation();
                        if (onClick == null) {
                            return;
                        }
                        close();
                        onClick(e as React.MouseEvent<HTMLButtonElement>);
                    },
                })}
            >
                {body}
            </button>
            {detail != null ? (
                <InteractiveTip tip={popover} testId={`${testId}-tip`}>
                    <PlaceTipBody
                        detail={detail}
                        onEscape={() => {
                            (popover.floating.refs.domReference.current as HTMLElement)?.focus();
                            close();
                        }}
                    />
                </InteractiveTip>
            ) : null}
        </>
    );
}

// The account the agent runs on, once it has two or more (FR-ACCT-015): its menu is the one its pane has.
function AccountFact({ blockId }: { blockId: string }) {
    const t = useT();
    const view = useScopedAccount();
    if (view == null) {
        return null;
    }
    const off = view.framed ? { label: t("accounts.tag.off") } : undefined;
    return (
        <Fact
            name={factName(t("companion.place.account"), [view.name, off?.label])}
            tip={off ? view.title : view.name}
            className="is-account"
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
        </Fact>
    );
}

function FactMarks({ fact }: { fact: PlaceFact }) {
    const t = useT();
    return (
        <>
            {fact.ahead > 0 ? <span className="mt-cdash-place-m">↑{fact.ahead}</span> : null}
            {fact.dirty ? (
                <span className="mt-cdash-place-dirty" role="img" aria-label={t("shell.header.dirty")}>
                    ●
                </span>
            ) : null}
            {fact.draft ? <span className="mt-cdash-place-m">{t("companion.place.draft")}</span> : null}
        </>
    );
}

// blockId: the agent's terminal. branch: the one the session names, said when the probe of the folder gives none (a terminal
// that is not on this computer).
export function CompanionPlace({ blockId, branch }: { blockId: string; branch?: string }) {
    const t = useT();
    const tc = useTCount();
    const origin = usePanelOrigin();
    const hasAccount = useScopedAccount() != null;
    const facts = withBranch(placeFacts(treeParts(useTermTree(blockId)), t, tc), branch, t);
    if (facts.length === 0 && !hasAccount) {
        return null;
    }
    return (
        <BlockRows className="mt-cdash-place" data-testid="companion-place">
            <div className="mt-cdash-place-line">
                {facts.map((fact) => (
                    <Fact
                        key={fact.key}
                        name={fact.name}
                        tip={fact.value}
                        detail={fact.detail}
                        icon={fact.checks != null ? CheckIcons[fact.checks] : FactIcons[fact.key]}
                        wrong={fact.wrong}
                        onClick={fact.part != null ? (e) => runContextClick(fact.part, origin(e)) : undefined}
                        testId={`companion-place-${fact.key}`}
                    >
                        <span className="mt-cdash-place-v">{fact.value}</span>
                        <FactMarks fact={fact} />
                    </Fact>
                ))}
                <AccountFact blockId={blockId} />
            </div>
        </BlockRows>
    );
}
