// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where the main agent works, pure (#3159, #3199): the facts its line shows, the ones that have more to say than the line
// does, which open a popover, and the small drawing of a branch's commits. Drawn by companion-place.tsx.

import type { HeaderContextPart } from "../header/header-model";
import { labelled, type TFunction } from "../i18n/i18n";
import { shortSha } from "../status-bar-model";

type CountFn = (key: string, count: number) => string;

export type PlaceKey = "project" | "worktree" | "branch" | "ci" | "pr";

const PlaceKeys: string[] = ["project", "worktree", "branch", "ci", "pr"] satisfies PlaceKey[];

export type PlaceDetail =
    // outsideDir: the folder the terminal went to, out of the worktree it is linked to; "" while it is in it.
    | { kind: "worktree"; path: string; missing: boolean; outsideDir: string }
    | BranchDetail
    | { kind: "ci"; status: string; sha: string }
    | { kind: "pr"; number: number; title: string; draft: boolean };

export type BranchDetail = {
    kind: "branch";
    name: string;
    // What the copy button takes: the branch, or the commit of a HEAD that stands for no branch.
    copy: string;
    copiesCommit: boolean;
    // The commit of a detached HEAD, "" on a branch.
    detachedAt: string;
    // The branch follows one of a remote: without it nothing says its commits were sent.
    tracked: boolean;
    ahead: number;
    behind: number;
    dirty: boolean;
};

export type PlaceFact = {
    key: PlaceKey;
    // The fact's name and all it says, in words: the icon and the marks of the line name nothing by themselves.
    name: string;
    value: string;
    ahead?: number;
    dirty?: boolean;
    draft?: boolean;
    // A check failed, or the worktree is gone.
    wrong?: boolean;
    checks?: string;
    // The part of the header it says, when a click opens something.
    part?: HeaderContextPart;
    // What the line leaves out; none when it says everything.
    detail?: PlaceDetail;
};

function branchDetail(part: HeaderContextPart): BranchDetail {
    const ahead = part.ahead ?? 0;
    const behind = part.behind ?? 0;
    const dirty = !!part.dirty;
    if (!part.detached && !dirty && ahead === 0 && behind === 0) {
        return undefined;
    }
    const commit = part.detached && !part.detachedBranch;
    return {
        kind: "branch",
        name: part.text,
        copy: part.detached ? part.detachedBranch || part.sha : part.text,
        copiesCommit: !!commit,
        detachedAt: part.detached ? shortSha(part.sha) : "",
        tracked: !!part.upstream,
        ahead,
        behind,
        dirty,
    };
}

export function placeFacts(parts: HeaderContextPart[], t: TFunction, tc: CountFn): PlaceFact[] {
    return parts
        .filter((part) => PlaceKeys.includes(part.key))
        .map((part) => {
            const fact: PlaceFact = {
                key: part.key as PlaceKey,
                name: "",
                value: part.text,
                part: part.click != null ? part : undefined,
            };
            const words: string[] = [];
            switch (fact.key) {
                case "worktree": {
                    const outsideDir = part.marker?.outsideDir ?? "";
                    fact.wrong = part.marker?.kind === "missing";
                    fact.detail = part.marker?.path
                        ? { kind: "worktree", path: part.marker.path, missing: fact.wrong, outsideDir }
                        : undefined;
                    if (outsideDir) {
                        words.push(t("worktree.outside", { dir: outsideDir }));
                    }
                    break;
                }
                case "branch":
                    fact.ahead = part.ahead ?? 0;
                    fact.dirty = !!part.dirty;
                    fact.detail = branchDetail(part);
                    if (fact.ahead > 0) {
                        words.push(tc("companion.place.toPush", fact.ahead));
                    }
                    if (part.behind > 0) {
                        words.push(tc("companion.place.behind", part.behind));
                    }
                    if (fact.dirty) {
                        words.push(t("companion.place.uncommitted"));
                    }
                    break;
                case "ci":
                    fact.checks = part.ci.status;
                    fact.value = t(`companion.place.checks.${part.ci.status}`);
                    fact.wrong = part.ci.status === "failure";
                    fact.detail = { kind: "ci", status: part.ci.status, sha: shortSha(part.sha) };
                    break;
                case "pr":
                    fact.draft = !!part.pr?.draft;
                    fact.detail = part.pr
                        ? { kind: "pr", number: part.pr.number, title: part.pr.title, draft: fact.draft }
                        : undefined;
                    if (fact.draft) {
                        words.push(t("companion.place.draft"));
                    }
                    break;
            }
            fact.name = factName(t(`companion.place.${part.key}`), [fact.value, ...words]);
            return fact;
        });
}

export function factName(label: string, says: string[]): string {
    return labelled(label, says.filter((s) => !!s).join(", "));
}

// The branch the session names, said when the folder gives none.
export function withBranch(facts: PlaceFact[], branch: string, t: TFunction): PlaceFact[] {
    if (!branch || facts.some((fact) => fact.key === "branch")) {
        return facts;
    }
    return [...facts, { key: "branch", name: factName(t("companion.place.branch"), [branch]), value: branch }];
}

export type CommitDot = { x: number; kind: "sent" | "push" | "pull" | "dirty" | "more" };

export type CommitDrawing = {
    width: number;
    height: number;
    // The branch's own line, and the one of the commits to pull, which leaves it at the last commit sent.
    mainY: number;
    mainEnd: number;
    main: CommitDot[];
    pullY: number;
    pull: CommitDot[];
    pullFrom: number;
};

const DrawingWidth = 276;
const LineEndRoom = 10;
const SentAt = [50, 102];
const StartAt: [number, number] = [50, 102];
const MiddleAt: [number, number] = [156, 206];
const EndAt: [number, number] = [208, 260];
const DirtyAt = 260;
// More commits than this are two dots with a gap between: the words beside the drawing hold the count.
const MaxDots = 2;

function commitDots(count: number, [from, to]: [number, number], kind: CommitDot["kind"]): CommitDot[] {
    if (count <= 0) {
        return [];
    }
    if (count === 1) {
        return [{ x: to, kind }];
    }
    if (count === MaxDots) {
        return [from, to].map((x) => ({ x, kind }));
    }
    const middle = (from + to) / 2;
    return [
        { x: from, kind },
        ...[-7, 0, 7].map((dx): CommitDot => ({ x: middle + dx, kind: "more" })),
        { x: to, kind },
    ];
}

// null: there is no commit to draw (a detached HEAD whose commit is on a remote).
export function commitDrawing(branch: BranchDetail): CommitDrawing {
    const { tracked, ahead, behind, dirty } = branch;
    if (ahead === 0 && behind === 0 && !dirty) {
        return null;
    }
    const pushAt = !tracked ? StartAt : dirty ? MiddleAt : EndAt;
    const main: CommitDot[] = [
        ...(tracked ? SentAt.map((x): CommitDot => ({ x, kind: "sent" })) : []),
        ...commitDots(ahead, pushAt, "push"),
        ...(dirty ? [{ x: DirtyAt, kind: "dirty" } as CommitDot] : []),
    ];
    const pull = commitDots(behind, EndAt, "pull");
    const forked = pull.length > 0;
    return {
        width: DrawingWidth,
        height: forked ? 46 : 34,
        mainY: forked ? 32 : 17,
        mainEnd: Math.max(...main.map((dot) => dot.x)) + LineEndRoom,
        main,
        pullY: 8,
        pull,
        pullFrom: SentAt[1],
    };
}
