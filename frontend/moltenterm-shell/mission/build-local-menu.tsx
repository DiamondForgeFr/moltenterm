// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Project header's Build local menu (FR-MC-012), as Notulia's: one card per build the project declares, with what
// it is, where the CI stands for a build it gates and the last build delivered, then a confirmation. While a build runs
// the button says so. While a release line is open the menu first offers what the builds start from, the line (by
// default) or the trunk, each with its head commit; with no line open, a gold for the next release (FR-REL-009).

import { getApi } from "@/app/store/global";
import { cn, fireAndForget } from "@/util/util";
import { Snowflake } from "lucide-react";
import { useEffect, useState } from "react";
import { useT } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MenuPopover, type MenuTrigger } from "../menu/menu-popover";
import { MoltenButton } from "../suite/button";
import { GroupHeader } from "../suite/group-header";
import { Callout } from "../suite/labels";
import { DominoLoader, OptionList, OptionRow } from "../suite/suite";
import { RunningDot } from "./action-button";
import {
    buildCardTitle,
    BuildFacts,
    BuildsFacts,
    BuildSource,
    BuildStart,
    ciLine,
    effectiveSource,
    goldForRelease,
    lastBuildLine,
    lineHeadLine,
    lineTitle,
    trunkAheadLine,
} from "./builds-model";
import { GoldForReleaseDialog } from "./gold-release-dialog";
import { missionBuilds, missionBuildSource } from "./mission-client";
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
    // build says what it is made from (FR-REL-009); without it the project's kept source decides.
    onBuild: (buildId: string, build?: BuildStart) => Promise<string>;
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
    // A gold for the next release is chosen (instead of one of the cards), and its confirmation is open.
    const [freezing, setFreezing] = useState(false);
    const [confirming, setConfirming] = useState(false);

    // The trunk and the release line as the remote has them, when the menu opens.
    useEffect(() => {
        if (!open) {
            return;
        }
        setChoice(only ?? null);
        setFreezing(false);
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
    const line = facts?.line;
    const source = effectiveSource(facts);
    const goldBuild = goldForRelease(facts, only);
    const trunk = facts?.trunk || t("mc.builds.theTrunk");
    const chooseSource = (next: BuildSource) => {
        if (next === source) {
            return;
        }
        setFacts({ ...facts, source: next });
        fireAndForget(async () => {
            try {
                await missionBuildSource(dir, next);
            } catch (e) {
                setError(serverErrorText(e));
            }
        });
    };
    // What the build is asked: the source the developer sees chosen, so that what the menu says is what is built.
    const sourceOf = (): BuildStart => (line != null ? { source } : undefined);
    const launch = () =>
        fireAndForget(async () => {
            if (!chosen) {
                return;
            }
            setBusy(true);
            setError(null);
            try {
                const failure = await onBuild(chosen.id, sourceOf());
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
    const buildLabel = (): string => {
        if (freezing && facts?.next) {
            return t("mc.builds.goldForReleaseGo", { version: facts.next.version });
        }
        if (!chosen) {
            return t("mc.builds.choose");
        }
        const title = chosen.title || chosen.id;
        return source === "line" && line != null
            ? t("mc.builds.buildFromLine", { title, line: lineTitle(line) })
            : t("mc.builds.buildOne", { title });
    };
    const startFreeze = () => {
        setOpen(false);
        setConfirming(true);
    };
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
                    {line != null ? (
                        <div className="flex flex-col gap-1" data-testid="build-sources">
                            <GroupHeader form="label" title={t("mc.builds.source.from")} />
                            <OptionList aria-label={t("mc.builds.source.from")} className="-mx-2">
                                <OptionRow
                                    name="build-source"
                                    value="line"
                                    selected={source === "line"}
                                    onSelect={() => chooseSource("line")}
                                    label={lineTitle(line)}
                                    meta={lineHeadLine(line)}
                                    selectedLabel={t("mc.builds.source.default")}
                                />
                                <OptionRow
                                    name="build-source"
                                    value="trunk"
                                    selected={source === "trunk"}
                                    onSelect={() => chooseSource("trunk")}
                                    label={trunk}
                                    meta={trunkAheadLine(facts)}
                                    selectedLabel={t("mc.builds.source.chosen")}
                                />
                            </OptionList>
                            <div className="text-11 text-muted">
                                {t("mc.builds.source.kept", { project: projectName })}
                            </div>
                        </div>
                    ) : null}
                    {builds.length === 0 && !fetching ? (
                        <div className="text-12 text-muted">{t("mc.builds.noBuild")}</div>
                    ) : null}
                    {builds.map((build) => (
                        <div key={build.id} className="relative">
                            <button
                                type="button"
                                onClick={() => {
                                    setChoice(build.id);
                                    setFreezing(false);
                                }}
                                className={cn(
                                    "w-full cursor-pointer rounded-6 border px-3 py-2 text-left transition-colors duration-120 ease-mt",
                                    choice === build.id && !freezing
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
                    {goldBuild != null && facts?.next != null ? (
                        <button
                            type="button"
                            data-testid="gold-for-release"
                            onClick={() => {
                                setFreezing(true);
                                setChoice(null);
                            }}
                            className={cn(
                                "w-full cursor-pointer rounded-6 border px-3 py-2 text-left transition-colors duration-120 ease-mt",
                                freezing
                                    ? "border-yellow-500/60 bg-yellow-500/10"
                                    : "border-border hover:border-secondary/40"
                            )}
                        >
                            <div className="flex items-center gap-1.5 text-13 leading-5 font-medium text-primary">
                                <Snowflake className="size-3.5" aria-hidden />
                                {t("mc.builds.goldForRelease", { version: facts.next.version })}
                            </div>
                            <div className="text-11 text-muted">
                                {t("mc.builds.goldForReleaseHint", { version: facts.next.version, trunk })}
                            </div>
                        </button>
                    ) : null}
                    <Callout compact plain busy={fetching} busyLabel={t("common.loading")}>
                        {source === "line" && line != null
                            ? t("mc.builds.builtFromLine", { line: line.name })
                            : t("mc.builds.builtFrom", { trunk })}
                    </Callout>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        disabled={(!chosen && !(freezing && goldBuild != null)) || busy}
                        onClick={freezing ? startFreeze : launch}
                    >
                        {busy ? <DominoLoader className="mr-1.5" /> : null}
                        {buildLabel()}
                    </MoltenButton>
                    {facts?.fetcherror ? (
                        <div className="text-11 text-warning">{t("mc.builds.fetchFailed")}</div>
                    ) : null}
                    {facts?.lineerror && line == null ? (
                        <div className="text-11 text-warning" data-testid="build-sources-unread">
                            {t("mc.builds.sourcesUnread", { trunk })}
                        </div>
                    ) : null}
                    {error ? <div className="text-12 text-danger">{error}</div> : null}
                </MenuPopover>
            ) : null}
            {confirming && goldBuild != null ? (
                <GoldForReleaseDialog
                    dir={dir}
                    trunk={trunk}
                    onClose={() => setConfirming(false)}
                    onConfirm={async (preview) => {
                        const failure = await onBuild(goldBuild.id, {
                            freeze: preview.version,
                            commit: preview.commit,
                        });
                        if (!failure) {
                            setConfirming(false);
                            onShowRun();
                        }
                        return failure;
                    }}
                />
            ) : null}
        </div>
    );
}
