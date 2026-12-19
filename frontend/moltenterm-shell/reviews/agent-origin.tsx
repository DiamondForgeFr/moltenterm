// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What opens says why (#758): the terminal of an agent MoltenTerm started for the developer carries its origin
// (pkg/molten/review/agentstart.go), shown in a slim line above it: "Started by you at 11:21 after merging #736, to
// rebase #737 on develop".

import { useLocale, useT } from "../i18n/i18n";
import { PanelToolbar } from "../suite/panel-toolbar";
import { when } from "../time-format";

// must match OriginMetaKey and AgentOrigin in pkg/molten/review/agentstart.go, and Origin in
// pkg/molten/brainstorm/launch.go (kind "brainstorm", its step "setup", "update" or "handoff", #2251)
export const OriginMetaKey = "molten:origin";

export type AgentOrigin = {
    kind:
        | "rebase"
        | "restart"
        | "batch"
        | "investigate"
        | "release"
        | "carry"
        | "finish"
        | "lead"
        | "brainstorm"
        | "security"
        | "queue";
    repo: string;
    number: number;
    branch: string;
    base?: string;
    // from: the release line the fix of a carry agent comes from; its target is base (#2912).
    from?: string;
    mergedpr?: number;
    round?: number;
    // count: the PRs of a batch merge (FR-REV-025).
    count?: number;
    // tag and step: the failed release step a release agent looks into (#945); for a brainstorm's terminal, its step
    // (the SaaSFoundryAI setup or the hand-off, #2251).
    tag?: string;
    phase?: string;
    step?: string;
    // The ticket and the advisories a security fix's agent works on (#2589); auto: started under the developer's consent,
    // without a click. A queued launch's agent (#2985) has its ticket and launch; auto: MoltenTerm started it.
    ticket?: number;
    advisories?: string;
    auto?: boolean;
    launch?: string;
    // The ticket's title, kept for a queued launch's agent (#2995): its line reads "#418 Export the usage as CSV".
    title?: string;
    mode: string;
    at: number;
};

const OriginKinds: AgentOrigin["kind"][] = [
    "rebase",
    "restart",
    "batch",
    "investigate",
    "release",
    "carry",
    "finish",
    "lead",
    "brainstorm",
    "security",
    "queue",
];

type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function readOrigin(value: any): AgentOrigin {
    if (
        value == null ||
        typeof value !== "object" ||
        typeof value.number !== "number" ||
        typeof value.at !== "number"
    ) {
        return null;
    }
    if (!OriginKinds.includes(value.kind)) {
        return null;
    }
    return value as AgentOrigin;
}

export function originTime(at: number, locale?: string): string {
    return when(at, "clock", { locale });
}

export function originText(origin: AgentOrigin, translate: Translate, locale?: string): string {
    const vars = {
        time: originTime(origin.at, locale),
        number: origin.number,
        base: origin.base ?? "",
        from: origin.from ?? "",
        merged: origin.mergedpr ?? 0,
        round: origin.round ?? 0,
        count: origin.count ?? 0,
        tag: origin.tag ?? "",
        step: origin.step ?? "",
        ticket: origin.ticket ?? 0,
        advisories: origin.advisories ?? "",
    };
    if (origin.kind === "security") {
        return translate(origin.auto ? "agentOrigin.securityAuto" : "agentOrigin.security", vars);
    }
    if (origin.kind === "queue") {
        // #2985: auto is MoltenTerm's own start of a queued launch, without it the developer's start-now.
        return translate(origin.auto ? "agentOrigin.queue" : "agentOrigin.queueNow", vars);
    }
    if (origin.kind === "release") {
        return translate(origin.mode === "together" ? "agentOrigin.releaseTogether" : "agentOrigin.release", vars);
    }
    if (origin.kind === "carry") {
        return translate("agentOrigin.carry", vars);
    }
    if (origin.kind === "batch") {
        return translate("agentOrigin.batch", vars);
    }
    if (origin.kind === "restart") {
        return translate("agentOrigin.restart", vars);
    }
    if (origin.kind === "investigate") {
        return translate("agentOrigin.investigate", vars);
    }
    if (origin.kind === "finish") {
        return translate("agentOrigin.finish", vars);
    }
    if (origin.kind === "lead") {
        return translate("agentOrigin.lead", vars);
    }
    if (origin.kind === "brainstorm") {
        const key =
            origin.step === "setup"
                ? "agentOrigin.brainstormSetup"
                : origin.step === "update"
                  ? "agentOrigin.brainstormUpdate"
                  : "agentOrigin.brainstormHandoff";
        return translate(key, vars);
    }
    if (origin.mergedpr) {
        return translate("agentOrigin.rebaseAfterMerge", vars);
    }
    return translate("agentOrigin.rebase", vars);
}

export function AgentOriginBanner({ value }: { value: any }) {
    const t = useT();
    const locale = useLocale();
    const origin = readOrigin(value);
    if (origin == null) {
        return null;
    }
    return (
        <PanelToolbar
            tone="note"
            density="tight"
            size="meta"
            className="leading-4"
            data-testid="agent-origin"
            role="note"
        >
            <i className="fa fa-solid fa-circle-info text-10 text-muted" aria-hidden />
            <span className="min-w-0 truncate">{originText(origin, t, locale)}</span>
        </PanelToolbar>
    );
}
