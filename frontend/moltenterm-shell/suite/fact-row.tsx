// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The suite's fact row (#2694): one thing described in a few lines, a job or an action. Its name and where it lives (tags,
// an id), what it is for, its facts in words (when it runs, what it waits for, what waits for it), its relations as tags,
// and on the right its state and its actions. Rows are separated by BlockRows. Plain React over suite-surfaces.css and the
// --df-* slots: no app import, no Tailwind class; every word comes from the caller. OptionRow and CheckRow are choices and
// GroupHeader is a head: none holds a description with facts and actions, and the library's agent rows and settings' long
// rows can take this one too.

import type { ReactNode } from "react";
import { joinClasses } from "./suite";
import "./suite-surfaces.css";

// One fact: an icon and a few words, its full text in the tip.
export type Fact = { icon?: ReactNode; text: ReactNode; tip?: string };

export type FactRowProps = {
    title: ReactNode;
    // After the name: tags (where it runs), a code (its id in its file).
    meta?: ReactNode;
    // A mark before the name (a lane's order, a state).
    lead?: ReactNode;
    // What it is for, on one line that ends in an ellipsis when it is long. A text carries its full words in its tip; a
    // node (a text and a tag, an italic placeholder) is drawn as it is, and its caller gives the tip if it needs one.
    description?: ReactNode;
    // The line under the description: the facts, each an icon and a few words.
    facts?: Fact[];
    // Tags of relations after the facts ("after Lint", "the release waits for it").
    relations?: ReactNode;
    // On the right, above the actions: its state (a state mark and words) and its usual time.
    status?: ReactNode;
    actions?: ReactNode;
    // compact: the row of a long list of many alike, with less room above and below.
    density?: "comfortable" | "compact";
    className?: string;
    "data-testid"?: string;
};

export function FactRow({
    title,
    meta,
    lead,
    description,
    facts,
    relations,
    status,
    actions,
    density = "comfortable",
    className,
    "data-testid": testId,
}: FactRowProps) {
    const hasFacts = (facts?.length ?? 0) > 0 || relations != null;
    return (
        <div className={joinClasses("df-fact-row", className)} data-density={density} data-testid={testId}>
            <div className="df-fact-main">
                <div className="df-fact-head">
                    {lead}
                    <span className="df-fact-title">{title}</span>
                    {meta}
                </div>
                {description ? (
                    <div className="df-fact-desc" data-tip={typeof description === "string" ? description : undefined}>
                        {description}
                    </div>
                ) : null}
                {hasFacts ? (
                    <div className="df-fact-facts">
                        {(facts ?? []).map((fact, i) => (
                            <span key={i} className="df-fact" data-tip={fact.tip}>
                                {fact.icon}
                                <span>{fact.text}</span>
                            </span>
                        ))}
                        {relations != null ? <span className="df-fact-relations">{relations}</span> : null}
                    </div>
                ) : null}
            </div>
            {status != null || actions != null ? (
                <div className="df-fact-side">
                    {status != null ? <span className="df-fact-status">{status}</span> : <span />}
                    {actions != null ? <span className="df-fact-actions">{actions}</span> : null}
                </div>
            ) : null}
        </div>
    );
}
