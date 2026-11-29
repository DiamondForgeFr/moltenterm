// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The recent topics of the session (#555, #2441), as the body of their block: the session's own name, then each
// prompt with the facts of its work, the latest four, the rest under "Show N more". Display only, from the transcript.

import { useState } from "react";
import { useT } from "../i18n/i18n";
import { EmptyLine } from "../suite/empty-line";
import { useBlockMore } from "./companion-block";
import { MessageText } from "./companion-image-chip";
import type { LinkAgent } from "./companion-milestone-model";
import { CompanionView } from "./companion-model";
import { AgentRow, topicRows } from "./companion-recap-model";

// The topics the block lists before "Show N more".
export const TopicsShown = 4;

export function RecentTopicsSection({ view, now }: { view: CompanionView; now: number }) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const rows = topicRows(view.topics, now);
    const name = view.session?.name;
    const shown = open ? rows : rows.slice(0, TopicsShown);
    const more = rows.length - shown.length;
    useBlockMore(more, open, () => setOpen(!open), "companion-topics-more");
    return (
        <div className="flex flex-col gap-1.5" data-testid="companion-topics">
            {name ? (
                <div className="truncate text-12 text-secondary" data-tip={name} data-testid="companion-name">
                    {name}
                </div>
            ) : null}
            {rows.length === 0 ? (
                <EmptyLine loose>{t("companion.topics.empty")}</EmptyLine>
            ) : (
                <ol className="mt-cwork-flush" data-bare={name ? undefined : ""}>
                    {shown.map((row) => (
                        <li key={row.key} className="mt-cdash-topic" data-tip={row.title} data-testid="companion-topic">
                            <span className="mt-cdash-topic-body">
                                <span className="mt-cdash-topic-text">
                                    <MessageText text={row.text} at={row.at} />
                                </span>
                                {row.facts.length > 0 ? (
                                    <span className="mt-cdash-topic-meta tabular-nums">{row.facts.join(" · ")}</span>
                                ) : null}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
        </div>
    );
}

// The link anchors of the milestone (#2392): each sub-agent row is an end a line reaches; hot when the pointer is on
// the ticket it works on, or on the line between them.
export type AgentLinkMarks = {
    ends?: ReadonlySet<string>;
    hot?: ReadonlySet<string>;
    heat?: (row: AgentRow) => string;
    // Whether a link shows as a chip, and the plan's steps that link to an agent (#2418, #2430).
    chips?: boolean;
    todoLinks?: ReadonlyMap<number, LinkAgent>;
};
