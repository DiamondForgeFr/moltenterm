// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The project of the window, for the links of a terminal's conversation (FR-CONV-009, #3172): what the Integration panel
// already holds, read from its shared atoms, so a link asks nothing of GitHub. What the links hold changes only when a fact
// they show does.

import { atoms, getBlockMetaKeyAtom } from "@/app/store/global";
import { fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { ReactNode, useMemo, useRef } from "react";
import { usePanelOrigin } from "../panel-cta";
import { MergedHistoryStore } from "../reviews/merged-history-model";
import { ReviewsMerges } from "../reviews/reviews-merges";
import { SharedReadiedAtom, SharedReviewsAnswersAtom, SharedUpcomingAnswersAtom } from "../reviews/reviews-state-atoms";
import { readWorkspaceProject } from "../workspace-project";
import type { LinkProject } from "./conversation-links";
import { ConversationLinks, ConversationLinksContext } from "./conversation-links-env";
import { projectThings, sameProject, speaksOfProject, worktreesOf } from "./conversation-things";

export function ConversationLinksProvider({
    blockId,
    openAddress,
    children,
}: {
    blockId: string;
    // Opens a web address in the browser panel.
    openAddress: (url: string) => void;
    children: ReactNode;
}) {
    const workspace = useAtomValue(atoms.workspace);
    const cwd = useAtomValue(getBlockMetaKeyAtom(blockId, "cmd:cwd")) ?? "";
    const connection = useAtomValue(getBlockMetaKeyAtom(blockId, "connection")) ?? "";
    const { dir, repo } = readWorkspaceProject(workspace);
    const reviews = useAtomValue(SharedReviewsAnswersAtom)[repo];
    const upcoming = useAtomValue(SharedUpcomingAnswersAtom)[repo];
    const history = useAtomValue(MergedHistoryStore.getInstance().answersAtom)[repo];
    const merges = useAtomValue(ReviewsMerges.getInstance().mergesAtom);
    const readied = useAtomValue(SharedReadiedAtom);
    const origin = usePanelOrigin();

    const read = useMemo(
        () =>
            speaksOfProject({ cwd, connection }, { dir, repo }, worktreesOf(upcoming))
                ? projectThings({ reviews, readied, merges, upcoming, history })
                : null,
        [cwd, connection, dir, repo, reviews, readied, merges, upcoming, history]
    );
    const held = useRef<LinkProject>(null);
    if (!sameProject(held.current, read)) {
        held.current = read;
    }
    const project = held.current;

    const links = useMemo<ConversationLinks>(
        () => ({
            project,
            openThing: (thing, gesture) => {
                if (!thing.listed) {
                    openAddress(thing.url);
                    return;
                }
                const from = origin(gesture);
                fireAndForget(async () => {
                    const { openPullRequest } = await import("./conversation-openers");
                    await openPullRequest(repo, thing.number, from);
                });
            },
            openFile: (target) =>
                fireAndForget(async () => {
                    const { openProjectFile } = await import("./conversation-openers");
                    await openProjectFile(target, blockId, repo);
                }),
        }),
        [project, repo, blockId, origin, openAddress]
    );
    return <ConversationLinksContext.Provider value={links}>{children}</ConversationLinksContext.Provider>;
}
