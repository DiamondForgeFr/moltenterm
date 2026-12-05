// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project header's Build local menu (FR-MC-012), as Notulia's: one card per build the project declares, with what
// it is, where the CI stands for a build it gates and the last build delivered, then a confirmation. While a build runs
// the button says so.

import { getApi } from "@/app/store/global";
import { cn, fireAndForget } from "@/util/util";
import { useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuPopover, type MenuTrigger } from "../menu/menu-popover";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { RunningDot } from "./action-button";
import { buildCardTitle, BuildFacts, BuildsFacts, ciLine, lastBuildLine } from "./builds-model";
import { missionBuilds } from "./mission-client";
import { RunRecord } from "./mission-model";

export function revealBuild(build: BuildFacts) {
    const target = build.artifact || build.manifest;
    if (target) {
        getApi().revealNativePath(target);
    }
}

export function BuildLocalMenu({
    dir,
    projectName,
    running,
    onBuild,
    onShowRun,
    only,
    trigger,
}: {
    dir: string;
    projectName: string;
    running: RunRecord;
    onBuild: (buildId: string) => Promise<string>;
    onShowRun: () => void;
    // The CI/CD panel's action of one build (#2697): the card offers that build alone, already chosen, under the caller's own
    // button.
    only?: string;
    trigger?: MenuTrigger;
}) {
    const t = useT();
    const [open, setOpen] = useState(false);
    const [facts, setFacts] = useState<BuildsFacts>(null);
    const [fetching, setFetching] = useState(false);
    const [choice, setChoice] = useState<string>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string>(null);
    const [anchor, setAnchor] = useState<HTMLDivElement>(null);

    // The trunk as the remote has it, when the menu opens.
    useEffect(() => {
        if (!open) {
            return;
        }
        setChoice(only ?? null);
        setError(null);
        setFetching(true);
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const next = await missionBuilds(dir, true);
                if (!cancelled) {
                    setFacts(next);
                }
            } catch (e) {
                if (!cancelled) {
                    setError(serverErrorText(e));
                }
            } finally {
                if (!cancelled) {
                    setFetching(false);
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [open, dir, only]);

    if (running != null) {
        return (
            <MoltenButton
                variant="secondary"
                type="button"
                onClick={onShowRun}
                className="flex items-center gap-2 whitespace-nowrap"
            >
                <RunningDot />
                {t("mc.builds.running", { title: running.title })}
            </MoltenButton>
        );
    }

    const builds = (facts?.builds ?? []).filter((b) => only == null || b.id === only);
    const chosen = builds.find((b) => b.id === choice);
    const now = Date.now();
    const launch = () =>
        fireAndForget(async () => {
            if (!chosen) {
                return;
            }
            setBusy(true);
            setError(null);
            try {
                const failure = await onBuild(chosen.id);
                if (failure) {
                    setError(failure);
                    return;
                }
                setOpen(false);
                onShowRun();
            } finally {
                setBusy(false);
            }
        });
    return (
        <div ref={setAnchor} className="relative">
            {trigger ? (
                trigger({ open, toggle: () => setOpen(!open) })
            ) : (
                <MoltenButton
                    variant="secondary"
                    type="button"
                    onClick={() => setOpen(!open)}
                    aria-expanded={open}
                    className="flex items-center gap-2 whitespace-nowrap"
                >
                    <i className="fa fa-solid fa-hammer text-11" />
                    {t("mc.builds.buildLocal")}
                </MoltenButton>
            )}
            {open ? (
                <MenuPopover anchor={anchor} onClose={() => setOpen(false)} className="flex w-80 flex-col gap-2">
                    {builds.length === 0 && !fetching ? (
                        <div className="text-12 text-muted">{t("mc.builds.noBuild")}</div>
                    ) : null}
                    {builds.map((build) => (
                        <div key={build.id} className="relative">
                            <button
                                type="button"
                                onClick={() => setChoice(build.id)}
                                className={cn(
                                    "w-full cursor-pointer rounded-6 border px-3 py-2 text-left transition-colors duration-120 ease-mt",
                                    choice === build.id
                                        ? build.kind === "rc"
                                            ? "border-orange-500/60 bg-orange-500/10"
                                            : "border-yellow-500/60 bg-yellow-500/10"
                                        : "border-border hover:border-secondary/40"
                                )}
                            >
                                <div className="text-13 leading-5 font-medium text-primary">
                                    {buildCardTitle(projectName, build)}
                                </div>
                                {build.description ? (
                                    <div className="text-11 text-muted">{build.description}</div>
                                ) : null}
                                {build.verify === "ci" || build.verify === "ci-local" ? (
                                    <div className="mt-0.5 text-11 text-muted">{ciLine(facts, build.verify)}</div>
                                ) : null}
                                <div className="mt-0.5 pr-6 text-11 text-muted">{lastBuildLine(build.last, now)}</div>
                            </button>
                            {build.last ? (
                                <MoltenButton
                                    variant="icon"
                                    type="button"
                                    data-tip={t("mc.builds.showInFolder")}
                                    aria-label={t("mc.builds.showBuildInFolder", {
                                        build: buildCardTitle(projectName, build),
                                    })}
                                    onClick={() => revealBuild(build)}
                                    className="absolute right-1.5 bottom-1.5"
                                >
                                    <i className="fa fa-regular fa-folder-open text-12" />
                                </MoltenButton>
                            ) : null}
                        </div>
                    ))}
                    <Callout compact plain busy={fetching} busyLabel={t("common.loading")}>
                        {t("mc.builds.builtFrom", { trunk: facts?.trunk || t("mc.builds.theTrunk") })}
                    </Callout>
                    <MoltenButton variant="primary" type="button" disabled={!chosen || busy} onClick={launch}>
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {chosen ? t("mc.builds.buildOne", { title: chosen.title || chosen.id }) : t("mc.builds.choose")}
                    </MoltenButton>
                    {facts?.fetcherror ? (
                        <div className="text-11 text-warning">{t("mc.builds.fetchFailed")}</div>
                    ) : null}
                    {error ? <div className="text-12 text-danger">{error}</div> : null}
                </MenuPopover>
            ) : null}
        </div>
    );
}
