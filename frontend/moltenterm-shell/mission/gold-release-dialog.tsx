// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The confirmation of a gold for a release (FR-REL-009 AC-3, DS-REL-008): with no release line open, the menu offers a gold
// for the next open milestone. This dialog says before anything is created which version it freezes, at which commit, and
// which tickets the release candidate holds; the one click then freezes the milestone at the trunk's verified head and
// builds that commit. It is loaded when it opens, so it reads GitHub and origin as they are then.

import { fireAndForget } from "@/util/util";
import { Flag, GitCommitHorizontal, ListChecks, Snowflake } from "lucide-react";
import { useEffect, useState } from "react";
import { DialogFrame } from "../dialog-frame";
import { useT, useTCount } from "../i18n/i18n";
import { serverErrorText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader, SectionBlock } from "../suite/suite";
import { GoldFreezePreview, shortSha } from "./builds-model";
import { missionFreezePreview } from "./mission-client";

type Loaded = { preview: GoldFreezePreview; error: string; done: boolean };

const Reading: Loaded = { preview: null, error: "", done: false };

function typeLabel(t: (key: string) => string, type: string): string {
    if (type === "feat" || type === "fix") {
        return t(`mc.builds.freeze.type.${type}`);
    }
    return "";
}

export function GoldForReleaseDialog({
    dir,
    trunk,
    onClose,
    onConfirm,
}: {
    dir: string;
    trunk: string;
    onClose: () => void;
    // Freezes the milestone at the preview's commit and builds it; resolves to the error, if any.
    onConfirm: (preview: GoldFreezePreview) => Promise<string>;
}) {
    const t = useT();
    const tCount = useTCount();
    const [loaded, setLoaded] = useState<Loaded>(Reading);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState("");

    useEffect(() => {
        let cancelled = false;
        fireAndForget(async () => {
            try {
                const preview = await missionFreezePreview(dir);
                if (!cancelled) {
                    setLoaded({ preview, error: "", done: true });
                }
            } catch (e) {
                if (!cancelled) {
                    setLoaded({ preview: null, error: serverErrorText(e), done: true });
                }
            }
        });
        return () => {
            cancelled = true;
        };
    }, [dir]);

    const { preview, error, done } = loaded;
    const blocking = preview?.opencount ?? 0;
    const canConfirm = preview != null && blocking === 0 && !busy;
    const confirm = () =>
        fireAndForget(async () => {
            if (preview == null) {
                return;
            }
            setBusy(true);
            setFailure("");
            try {
                const problem = await onConfirm(preview);
                if (problem) {
                    setFailure(problem);
                }
            } finally {
                setBusy(false);
            }
        });
    const version = preview?.version ?? "";
    return (
        <DialogFrame
            role="gold-for-release"
            onEscape={busy ? undefined : onClose}
            onBackdrop={busy ? undefined : onClose}
            title={version ? t("mc.builds.freeze.title", { version }) : t("mc.builds.freeze.titleReading")}
            subtitle={t("mc.builds.freeze.subtitle")}
            subtitleWraps
            widthClass="w-[640px]"
            suite
            buttons={
                <>
                    <span className="mr-auto text-11 text-muted">{t("mc.builds.freeze.nothingBefore")}</span>
                    <MoltenButton variant="secondary" type="button" onClick={onClose} disabled={busy}>
                        {t("common.close")}
                    </MoltenButton>
                    <MoltenButton
                        variant="primary"
                        type="button"
                        disabled={!canConfirm}
                        aria-busy={busy}
                        onClick={confirm}
                        data-testid="gold-for-release-go"
                        data-tip={blocking > 0 ? tCount("mc.builds.freeze.blockedTip", blocking) : undefined}
                        className="inline-flex items-center gap-1.5"
                    >
                        {busy ? <DominoLoader className="mr-0.5" /> : <Snowflake className="size-3.5" aria-hidden />}
                        {version ? t("mc.builds.freeze.go", { version }) : t("mc.builds.freeze.goReading")}
                    </MoltenButton>
                </>
            }
        >
            <div className="flex flex-col gap-7 pt-4" data-testid="gold-for-release">
                {!done ? (
                    <Callout compact plain busy busyLabel={t("common.loading")}>
                        {t("mc.builds.freeze.reading")}
                    </Callout>
                ) : null}
                {error ? (
                    <Callout tone="danger" data-testid="gold-for-release-error">
                        {error}
                    </Callout>
                ) : null}
                {done && !error && preview == null ? (
                    <Callout tone="warning" data-testid="gold-for-release-none">
                        {t("mc.builds.freeze.none")}
                    </Callout>
                ) : null}
                {preview != null ? (
                    <>
                        <Callout compact plain>
                            {t("mc.builds.freeze.note", { version, line: preview.line, trunk })}
                        </Callout>
                        <SectionBlock title={t("mc.builds.freeze.commit")} icon={GitCommitHorizontal}>
                            <BlockRows>
                                <div className="px-4 py-2.5" data-testid="gold-for-release-commit">
                                    <div className="text-12 text-primary">
                                        <span className="font-mono">{shortSha(preview.commit)}</span>
                                        {preview.subject ? <span> · {preview.subject}</span> : null}
                                    </div>
                                    <div className="text-11 text-muted">
                                        {t("mc.builds.freeze.commitMeta", { trunk, line: preview.line })}
                                    </div>
                                </div>
                            </BlockRows>
                        </SectionBlock>
                        <SectionBlock
                            title={t("mc.builds.freeze.holds", { line: preview.line })}
                            count={tCount(
                                "mc.builds.freeze.tickets",
                                preview.tickets.length + (preview.moretickets ?? 0)
                            )}
                            icon={ListChecks}
                            summary={
                                preview.since
                                    ? t("mc.builds.freeze.since", { tag: preview.since, sha: shortSha(preview.commit) })
                                    : t("mc.builds.freeze.sinceStart", { sha: shortSha(preview.commit) })
                            }
                        >
                            <BlockRows>
                                {preview.tickets.length === 0 ? (
                                    <div className="px-4 py-2.5 text-12 text-muted">
                                        {t("mc.builds.freeze.noTicket")}
                                    </div>
                                ) : null}
                                {preview.tickets.map((ticket) => {
                                    const kind = (ticket.types ?? []).map((type) => typeLabel(t, type)).find((s) => s);
                                    return (
                                        <div
                                            key={ticket.number}
                                            className="flex items-baseline gap-2 px-4 py-2.5 text-12"
                                            data-testid="gold-for-release-ticket"
                                        >
                                            <span className="shrink-0 font-mono text-muted">#{ticket.number}</span>
                                            <span className="min-w-0 flex-1 truncate" data-tip={ticket.title}>
                                                {ticket.title}
                                            </span>
                                            {kind ? <Tag>{kind}</Tag> : null}
                                        </div>
                                    );
                                })}
                                {(preview.moretickets ?? 0) > 0 ? (
                                    <div className="px-4 py-2.5 text-11 text-muted">
                                        {tCount("mc.builds.freeze.more", preview.moretickets)}
                                    </div>
                                ) : null}
                            </BlockRows>
                        </SectionBlock>
                        {blocking > 0 ? (
                            <SectionBlock
                                title={t("mc.builds.freeze.open", { milestone: preview.milestone })}
                                count={String(blocking)}
                                icon={Flag}
                                tone="danger"
                                summary={t("mc.builds.freeze.openSummary")}
                            >
                                <BlockRows>
                                    <Callout tone="danger" data-testid="gold-for-release-blocked">
                                        {tCount("mc.builds.freeze.blocked", blocking, { version })}
                                    </Callout>
                                    {preview.open.map((issue) => (
                                        <div
                                            key={issue.number}
                                            className="flex items-baseline gap-2 px-4 py-2.5 text-12"
                                            data-testid="gold-for-release-open"
                                        >
                                            <span className="shrink-0 font-mono text-muted">#{issue.number}</span>
                                            <span className="min-w-0 flex-1 truncate" data-tip={issue.title}>
                                                {issue.title}
                                            </span>
                                        </div>
                                    ))}
                                </BlockRows>
                            </SectionBlock>
                        ) : null}
                    </>
                ) : null}
                {failure ? (
                    <Callout tone="danger" data-testid="gold-for-release-failure">
                        {failure}
                    </Callout>
                ) : null}
            </div>
        </DialogFrame>
    );
}
