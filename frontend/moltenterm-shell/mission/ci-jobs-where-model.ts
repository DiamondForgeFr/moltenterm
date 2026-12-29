// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Where each job of the local CI runs, as the Jobs tab says it (#2984, FR-MC-053, AC-2): a Tag for the place, one line that
// says where the placement comes from (the project's default, the job's own setting, or a job that needs this computer), the
// remote jobs that give its verdict, the choices of the "Where it runs" menu, and the place filter's rule. wavesrv decides
// the placement and says why (CiPlacementJob, FR-MC-050): nothing here re-decides it, the sentences of its note are shown as
// they are. Pure, so the rules are tested without the app.

import { t } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import type { CiRunners } from "./ci-runners-model";
import type { CicdJob } from "./cicd-live-client";
import { placeName } from "./cicd-where-model";
import type { CiPlacementJob, CiPlacements, CiPlacementWord } from "./mission-model";

export type WhereKind = "here" | "pinned" | "remote" | "loaded";

// What the job's own file says: nothing (the project's default decides), or a placement.
export type WhereChoice = "default" | CiPlacementWord;

export const WhereChoices: readonly WhereChoice[] = ["default", "local", "remote", "loaded"];

export type WhereFactSource = "default" | "set" | "pinned" | "here";

export type JobWhere = {
    kind: WhereKind;
    tag: string;
    tip: string;
    fact: { source: WhereFactSource; text: string; tip?: string };
    // The remote jobs that give the job's verdict when it goes remote, as "ci.yml › Backend".
    verdicts: string[];
    // What the job's file says of itself: the menu's selected choice.
    own: WhereChoice;
    // Why the menu cannot be used: the job needs this computer, or no remote job runs its commands.
    locked?: "pinned" | "noremote";
    // What this checkout's file says of it when that is not what runs read yet.
    checkout?: string;
    // The machine of the project's own whose runner runs its remote jobs (#2982): the tag and the tips name it where they would
    // say GitHub.
    runner?: string;
};

// The placement entry of a local CI job, by its name in the pipeline.
export function placementOf(job: CicdJob, placements: CiPlacements): CiPlacementJob | undefined {
    if (job.kind !== "local") {
        return undefined;
    }
    return placements?.jobs?.find((entry) => entry.name === job.key);
}

// "ci.yml › Backend": a remotejobs entry ("<workflow file> / <job>") in words.
export function remoteJobWords(entry: string): string {
    const at = (entry ?? "").indexOf(" / ");
    if (at < 0) {
        return entry ?? "";
    }
    const file = entry.slice(0, at).split("/").pop();
    return `${file} › ${entry.slice(at + 3)}`;
}

function kindOf(entry: CiPlacementJob): WhereKind {
    if (entry.source === "needscomputer") {
        return "pinned";
    }
    switch (entry.effective) {
        case "remote":
            return "remote";
        case "loaded":
            return "loaded";
    }
    return "here";
}

function tagText(kind: WhereKind, runner: string | undefined): string {
    switch (kind) {
        case "remote":
            return placeName(runner);
        case "loaded":
            return t("mc.jobs.page.where.tag.loaded", { place: placeName(runner) });
    }
    return t("mc.jobs.page.place.local");
}

// The machine of the project's own that runs a job of the local CI when it goes remote: the one whose `jobs` name it (the
// Remote CI block's answer). A job whose remote jobs run on more than one machine has no single place to name, so the remote
// CI's one name stands.
export function jobRunner(job: CicdJob, runners: CiRunners | undefined): string | undefined {
    if (job.kind !== "local") {
        return undefined;
    }
    const labels = (runners?.runners ?? [])
        .filter((runner) => (runner.jobs ?? []).some((named) => named.name === job.key))
        .map((runner) => runner.label);
    return labels.length === 1 ? labels[0] : undefined;
}

function noteText(entry: CiPlacementJob): string {
    return serverText(entry.notetext, entry.note).replace(/\.$/, "");
}

function lowerFirst(text: string): string {
    if (text.length < 2 || text[1] === text[1].toUpperCase()) {
        return text;
    }
    return text[0].toLowerCase() + text.slice(1);
}

function factOf(entry: CiPlacementJob): JobWhere["fact"] {
    const note = lowerFirst(noteText(entry));
    switch (entry.source) {
        case "needscomputer":
            return { source: "pinned", text: t("mc.jobs.page.where.pinned") };
        case "noremotejobs":
            return { source: "here", text: t("mc.jobs.page.where.here", { note }) };
        case "placement":
            return { source: "set", text: t("mc.jobs.page.where.set", { note }) };
    }
    return { source: "default", text: t("mc.jobs.page.where.default", { note }) };
}

function ownChoice(entry: CiPlacementJob): WhereChoice {
    return entry.placement || "default";
}

// The job's place and where that comes from, for its row; none while the placements are not read or the pipeline the runs
// read has no such job. runner: the machine of the project's own that runs its remote jobs, when one does (jobRunner).
export function jobWhere(job: CicdJob, placements: CiPlacements, runner?: string): JobWhere | undefined {
    const entry = placementOf(job, placements);
    if (entry == null) {
        return undefined;
    }
    const kind = kindOf(entry);
    const locked = entry.needscomputer ? "pinned" : (entry.remotejobs?.length ?? 0) === 0 ? "noremote" : undefined;
    return {
        kind,
        tag: tagText(kind, runner),
        tip: t(`mc.jobs.page.where.tip.${kind}`, { place: placeName(runner) }),
        fact: factOf(entry),
        verdicts: (entry.remotejobs ?? []).map(remoteJobWords),
        own: ownChoice(entry),
        locked,
        checkout: entry.incheckout ? serverText(entry.incheckout.notetext, entry.incheckout.note) : undefined,
        runner,
    };
}

// The place filter over a job: a job of the local CI is "on GitHub" when it can go there (placed remote, or while this
// computer is loaded) and "on this computer" when it can run here (placed here, pinned, or while loaded), so a job that goes
// by load is under both. Any other job keeps the place its kind gives it.
export function placeFits(job: CicdJob, filter: "all" | "local" | "github", placements: CiPlacements): boolean {
    if (filter === "all") {
        return true;
    }
    const entry = placementOf(job, placements);
    if (entry == null) {
        return job.place === filter;
    }
    return filter === "local" ? entry.effective !== "remote" : entry.effective !== "local";
}

export type DefaultKind = "public" | "private" | "overflow" | "noOverflow" | "unknown";

// What the project's default is, from what wavesrv read: the repository's visibility, or ci.overflow of the working branch in
// a SaaSFoundryAI project.
export function defaultKind(placements: CiPlacements): DefaultKind {
    if (placements?.default === "saasfoundry") {
        return placements.overflow ? "overflow" : "noOverflow";
    }
    if (!placements?.visibility) {
        return "unknown";
    }
    return placements.visibility === "public" ? "public" : "private";
}

// The sentence of the band's note that says the project's default.
export function bandDefaultNote(placements: CiPlacements): string {
    if (placements == null) {
        return "";
    }
    return t(`mc.jobs.page.where.band.${defaultKind(placements)}`, { place: placeName() });
}

export type WhereMenuItem = {
    choice: WhereChoice;
    label: string;
    note: string;
};

function verdictsOf(entry: CiPlacementJob): string {
    const verdicts = (entry.remotejobs ?? []).map(remoteJobWords);
    return verdicts.length > 0 ? verdicts.join(", ") : t("mc.jobs.page.where.menu.noVerdict");
}

// The row the focus goes to for a key pressed on row `current` of `count`, or null for a key the menu leaves alone. A choice
// writes the project's pipeline file, so only a click, Enter or Space picks one: the arrows only move the focus.
export function choiceKeyTarget(key: string, current: number, count: number): number | null {
    if (count <= 0) {
        return null;
    }
    switch (key) {
        case "ArrowDown":
            return current < 0 ? 0 : (current + 1) % count;
        case "ArrowUp":
            return current < 0 ? count - 1 : (current - 1 + count) % count;
        case "Home":
            return 0;
        case "End":
            return count - 1;
        default:
            return null;
    }
}

// The four choices of a job's menu: the project's default, then the three placements, each with what it does. runner: as for
// jobWhere.
export function whereMenu(job: CicdJob, placements: CiPlacements, runner?: string): WhereMenuItem[] {
    const entry = placementOf(job, placements);
    if (entry == null) {
        return [];
    }
    const place = placeName(runner);
    const verdicts = verdictsOf(entry);
    return [
        {
            choice: "default",
            label: t("mc.jobs.page.where.menu.default"),
            note: t(`mc.jobs.page.where.menu.defaultNote.${defaultKind(placements)}`, { place }),
        },
        {
            choice: "local",
            label: t("mc.jobs.page.place.local"),
            note: t("mc.jobs.page.where.menu.localNote", { verdicts }),
        },
        {
            choice: "remote",
            label: t("mc.jobs.page.where.menu.remote", { place }),
            note: t("mc.jobs.page.where.menu.remoteNote", { verdicts }),
        },
        {
            choice: "loaded",
            label: t("mc.jobs.page.where.menu.loaded", { place }),
            note: t("mc.jobs.page.where.menu.loadedNote", { place }),
        },
    ];
}
