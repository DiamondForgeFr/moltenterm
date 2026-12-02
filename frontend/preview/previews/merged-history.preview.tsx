// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The merged history dialog (#960, #2752) on invented data: the project atelier, three days of merged pull requests. The
// dialog is the product's own (MergedHistoryWindow) over an answer made here; the read that would ask wavesrv answers it.
// ?theme=light shows the light theme, ?lang=fr French, ?scroll=N scrolls the list by N px, ?focus=0 leaves the search
// field unfocused.

import { useEffect } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import type { MergedHistoryAnswer, MergedHistoryPr } from "../../moltenterm-shell/reviews/merged-history-model";
import { MergedHistoryStore } from "../../moltenterm-shell/reviews/merged-history-model";
import { MergedHistoryWindow } from "../../moltenterm-shell/reviews/merged-history-window";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const params = new URLSearchParams(globalThis.location?.search);
if (params.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(params.get("lang"));
}
if (params.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Scroll = Number(params.get("scroll")) || 0;
const Dir = "/projects/atelier";

const Titles: [string, string, string][] = [
    ["Files: folder sizes in the list", "Story", "2026-11-30T16:40:00"],
    ["Terminal: keep long pasted lines", "Bug", "2026-11-30T15:10:00"],
    ["Browser: favicon of single pages", "Story", "2026-11-30T11:25:00"],
    ["Sessions: resume the last one opened", "Story", "2026-11-30T09:05:00"],
    ["Shortcuts: export the list", "Task", "2026-11-28T17:50:00"],
    ["Tabs: drag to another window", "Story", "2026-11-28T14:30:00"],
    ["Settings: search the panels by name", "Story", "2026-11-28T10:15:00"],
    ["Notes: keep the draft of a note", "Bug", "2026-11-27T18:20:00"],
    ["Library: sort the tools by use", "Story", "2026-11-27T13:00:00"],
    ["Integration: retry a failed scan", "Bug", "2026-11-27T09:40:00"],
];

const People = ["Camille", "Hugo", "Inès"];

const Prs: MergedHistoryPr[] = Titles.map(([title, type, at], i) => {
    const number = 4120 - i * 3;
    const ticket = number - 1;
    return {
        number,
        title,
        url: `https://github.com/exemple/atelier/pull/${number}`,
        branch: `${type === "Bug" ? "fix" : "feature"}/${ticket}-work`,
        base: "develop",
        author: People[i % People.length],
        mergedby: "Camille",
        mergedat: new Date(at).toISOString(),
        ticket,
        tickettitle: title,
        tickettype: type,
        milestone: "1.0.0",
        ships: i < 4 ? "next" : "tag",
        shipsin: i < 4 ? undefined : "v1.0.0-12",
        reviewers: i % 2 === 0 ? ["Hugo"] : undefined,
    } as MergedHistoryPr;
});

const Answer: MergedHistoryAnswer = {
    dir: Dir,
    repo: "exemple/atelier",
    target: "develop",
    prs: Prs,
    total: Prs.length,
    complete: true,
    tags: ["v1.0.0-11", "v1.0.0-12"],
    tagprefix: "v",
    at: Date.now(),
};

const store = MergedHistoryStore.getInstance();
store.store(Answer);
store.load = async () => Answer;

export function MergedHistoryPreview() {
    useEffect(() => {
        if (params.get("focus") === "0") {
            requestAnimationFrame(() => (document.activeElement as HTMLElement)?.blur());
        }
        if (!Scroll) {
            return;
        }
        let frame = 0;
        const place = () => {
            const pane = document.querySelector<HTMLElement>('[data-testid="merged-history-pane"]');
            if (pane == null) {
                frame = requestAnimationFrame(place);
                return;
            }
            pane.scrollTop = Scroll;
        };
        frame = requestAnimationFrame(place);
        return () => cancelAnimationFrame(frame);
    }, []);
    return (
        <MergedHistoryWindow
            dir={Dir}
            repo="exemple/atelier"
            target="develop"
            onClose={() => {}}
            onShowNotes={() => {}}
        />
    );
}
