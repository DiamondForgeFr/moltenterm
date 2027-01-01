// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The mark of a thing the app opens, inside a sentence (#3172, #3208): a pull request, a ticket, a file, a folder, a page, or
// a run, a job, a commit, a version, a branch, a comparison or a repository of a forge, with the icon of its kind and its
// name, where it is when that is somewhere else, and the state of a pull request or a ticket. Plain React over the --df-*
// slots, no app import: the words, the tip and what a click does come from the caller.

import {
    AppWindow,
    CirclePlay,
    File,
    Folder,
    FolderGit2,
    GitBranch,
    GitCommitHorizontal,
    GitCompareArrows,
    GitMerge,
    GitPullRequest,
    GitPullRequestClosed,
    SquarePlay,
    Tag,
    Ticket,
    TicketCheck,
} from "lucide-react";
import "./link-mark.css";
import { joinClasses, type SuiteIcon } from "./suite";

export const LinkMarkKinds = [
    "pr",
    "ticket",
    "file",
    "folder",
    "page",
    "run",
    "job",
    "commit",
    "version",
    "branch",
    "compare",
    "repo",
] as const;

export type LinkMarkKind = (typeof LinkMarkKinds)[number];

export const LinkMarkStates = ["open", "ready", "merged", "closed"] as const;

export type LinkMarkState = (typeof LinkMarkStates)[number];

const KindIcons: Record<LinkMarkKind, SuiteIcon> = {
    pr: GitPullRequest,
    ticket: Ticket,
    file: File,
    folder: Folder,
    page: AppWindow,
    run: CirclePlay,
    job: SquarePlay,
    commit: GitCommitHorizontal,
    version: Tag,
    branch: GitBranch,
    compare: GitCompareArrows,
    repo: FolderGit2,
};

function iconOf(kind: LinkMarkKind, state: LinkMarkState): SuiteIcon {
    if (kind === "pr" && state === "merged") {
        return GitMerge;
    }
    if (state === "closed") {
        return kind === "pr" ? GitPullRequestClosed : kind === "ticket" ? TicketCheck : KindIcons[kind];
    }
    return KindIcons[kind];
}

export type LinkMarkProps = Omit<React.HTMLAttributes<HTMLElement>, "children" | "onClick"> & {
    kind: LinkMarkKind;
    label: string;
    // Where the thing is, quieter than its name: a repository, when it is not the one the reader is in.
    where?: string;
    // Only a state that is known: without one the mark says none.
    state?: LinkMarkState;
    // The state in words, for a screen reader: the icon's shape and colour say it to the others.
    stateLabel?: string;
    // The whole address and what else there is to know, on hover and on focus.
    tip?: string;
    // The web address, when the thing has one.
    href?: string;
    // Without it the mark says what the thing is and opens nothing.
    onOpen?: (e: React.MouseEvent | React.KeyboardEvent) => void;
};

export function LinkMark({
    kind,
    label,
    where,
    state,
    stateLabel,
    tip,
    href,
    onOpen,
    className,
    ...rest
}: LinkMarkProps) {
    const Icon = iconOf(kind, state);
    const shared = {
        ...rest,
        className: joinClasses("df-link-mark", className),
        "data-kind": kind,
        "data-state": state,
        "data-tip": tip || undefined,
    };
    const body = (
        <>
            <Icon aria-hidden />
            <span className="df-link-mark-label">{label}</span>
            {where ? <span className="df-link-mark-where"> {where}</span> : null}
            {stateLabel ? <span className="df-sr-only">, {stateLabel}</span> : null}
        </>
    );
    if (onOpen == null) {
        return <span {...shared}>{body}</span>;
    }
    const onClick = (e: React.MouseEvent) => {
        e.preventDefault();
        onOpen(e);
    };
    if (href) {
        return (
            <a {...shared} data-clickable="" href={href} rel="noreferrer noopener" onClick={onClick}>
                {body}
            </a>
        );
    }
    return (
        <span
            {...shared}
            data-clickable=""
            role="link"
            tabIndex={0}
            onClick={onClick}
            onKeyDown={(e) => {
                if (e.key === "Enter") {
                    e.preventDefault();
                    onOpen(e);
                }
            }}
        >
            {body}
        </span>
    );
}
