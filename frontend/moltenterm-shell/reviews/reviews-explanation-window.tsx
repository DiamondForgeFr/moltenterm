// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window a click on a pull request's row opens (FR-REV-040, DS-REV-021): the row's state in full, the place of the pull
// request in its ticket and Epic, and its explanation (the body Validate's first step draws, review-validate-explain.tsx).
// It asks nothing of the pull request and merges nothing: the row's main action is its main button, run by the row's own
// code (reviews-row-actions.ts), and a pull request that is ready to merge opens the Validate window instead. It follows
// the panel's own answers (the state, the place, the action) and listens to the explanation's source: no poller of its own.
// It loads on demand, with the first click, not with the start-up.

import { cn, fireAndForget } from "@/util/util";
import { useAtomValue } from "jotai";
import { Code } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import { DialogFrame } from "../dialog-frame";
import { useLocale, useT } from "../i18n/i18n";
import { languageNameInSentence } from "../i18n/i18n-core";
import { useWordPhrase } from "../i18n/phrase";
import { buildExplanation } from "../review/review-explanation-model";
import { panelOf } from "../review/review-explanation-panel";
import type { PlaceFamily } from "../review/review-place-model";
import { prRef } from "../review/review-stepper";
import { ExplainStep } from "../review/review-validate-explain";
import { useValidateTech } from "../review/review-validate-prefs";
import { useExplanationsOn } from "../review/use-explanations-on";
import { MoltenButton } from "../suite/button";
import { DominoLoader } from "../suite/suite";
import type { QueuedAsk } from "./reviews-ask-queue";
import type { CardState } from "./reviews-card-model";
import { escapeStep, ExplanationRole } from "./reviews-explanation-rules";
import type { RebaseAsk, RebaseOutcome, ReviewPr } from "./reviews-model";
import { RailColours } from "./reviews-rail";
import { RowActionLines, useRowActions } from "./reviews-row-actions";
import type { ReviewsExplainSheet } from "./reviews-store";

// A footer button never wraps inside itself, nor shrinks (the Validate window's rule, review-validate.tsx).
const FooterFit = "shrink-0 rounded-4 px-2 py-1 whitespace-nowrap";

export type ExplanationRow = {
    pr: ReviewPr;
    card?: CardState;
    family?: PlaceFamily;
    dir: string;
    repo: string;
    rebaseAsk: RebaseAsk;
    queued?: QueuedAsk;
    onAskRebase: () => Promise<RebaseOutcome>;
    onInvestigate?: () => Promise<RebaseOutcome>;
    onValidate: () => void;
    onSeeAlert?: (fingerprint: string) => void;
};

export type ExplanationWindowProps = {
    sheet: ReviewsExplainSheet;
    // The pull request as the panel lists it now; none once it left the list.
    row: ExplanationRow | null;
    // What became of a pull request that left the list.
    gone: "merged" | "closed";
    // The window closes and the focus goes back to the row.
    onClose: () => void;
    // The window closes for an action that takes the developer elsewhere: the focus is not given back to the row.
    onLeave: () => void;
};

// What the window shows of the pull request's state: the rail of the row's tone, the dominoes while something runs, the
// sentence of the row, never cut, and the lines under it.
function StateBlock({ card }: { card: CardState }) {
    const word = useWordPhrase();
    const sentence = word(card.sentence);
    const why = word(card.why);
    const status = word(card.status.line);
    return (
        <div
            className="flex gap-2.5 border-l-[3px] py-0.5 pl-3 text-13 leading-5"
            style={{ borderLeftColor: RailColours[card.tone] }}
            data-testid="explain-state"
            data-tone={card.tone}
            data-works={card.works || undefined}
        >
            {card.works ? (
                <span className="inline-flex shrink-0 self-start pt-[3px]" data-testid="explain-working">
                    <DominoLoader />
                </span>
            ) : null}
            <div className="min-w-0 break-words">
                <div className="font-semibold text-primary" data-testid="explain-sentence">
                    {sentence}
                </div>
                {why ? (
                    <div className="text-secondary" data-testid="explain-why">
                        {why}
                    </div>
                ) : null}
                {status ? (
                    <div className="text-secondary" data-testid="explain-status">
                        {status}
                    </div>
                ) : null}
            </div>
        </div>
    );
}

function GoneBlock({ gone }: { gone: "merged" | "closed" }) {
    const t = useT();
    return (
        <div
            className="flex gap-2.5 border-l-[3px] border-[var(--mt-line-2)] py-0.5 pl-3 text-13 leading-5"
            data-testid="explain-gone"
            data-gone={gone}
        >
            <div className="min-w-0 break-words">
                <div className="font-semibold text-primary">{t(`reviews.explain.${gone}`)}</div>
                <div className="text-secondary">{t(`reviews.explain.${gone}More`)}</div>
            </div>
        </div>
    );
}

// The explanation's own reads and what the dialog shows of them: the model of Validate's first step, with no plan.
function useExplanationView(sheet: ReviewsExplainSheet, row: ExplanationRow | null) {
    const t = useT();
    const locale = useLocale();
    const model = sheet.model;
    const v = useAtomValue(model.validateAtom);
    const pr = useAtomValue(model.prAtom);
    const { follow } = sheet;
    const head = row?.pr.headoid;
    const ticket = row?.pr.ticket;
    useEffect(() => {
        model.languageChanged(locale);
    }, [model, locale]);
    // The row's head moved (a push, a rebase): both reads are made again, never on a timer.
    useEffect(() => {
        if (row == null) {
            return;
        }
        follow({ ...model.pr(), headoid: head, ticket });
    }, [head, ticket, row == null, follow, model]);
    const panel =
        row != null ? panelOf(row.pr) : { agent: model.host.panel?.agent ?? "", ticket: model.host.panel?.ticket };
    const explainOn = useExplanationsOn();
    const view = buildExplanation(t, {
        prNumber: sheet.number,
        prTitle: pr?.title ?? "",
        prOwnTitle: row?.pr.title || model.host.panel?.title,
        prUrl: pr?.url,
        headref: pr?.headref,
        facts: v.facts ?? null,
        explanation: v.explanation ?? null,
        headoid: model.explanationHint().headoid,
        agent: panel.agent,
        panel: panel.ticket,
        family: row?.family,
        canAsk: model.canExplain(),
        explainOn,
        language: languageNameInSentence(locale),
    });
    return { model, v, view, locale };
}

type BodyProps = {
    sheet: ReviewsExplainSheet;
    row: ExplanationRow | null;
    above: React.ReactNode;
    // Nothing on the pull request can be asked any more (it left the list).
    alone: boolean;
    buttons: (assist: React.ReactNode) => React.ReactNode;
    onEscape: () => void;
};

function WindowFrame({ sheet, row, above, alone, buttons, onEscape }: BodyProps) {
    const t = useT();
    const { model, v, view, locale } = useExplanationView(sheet, row);
    const tech = useValidateTech();
    const headingRef = useRef<HTMLHeadingElement>(null);
    // The keyboard is on the title when the window opens: left alone, the dialog hands it to the first button of the footer
    // and draws a ring, and its tip, on Assisted review. A layout effect, so it runs before the dialog looks for a button.
    useLayoutEffect(() => {
        headingRef.current?.focus({ preventScroll: true });
    }, []);
    const assist =
        !alone && model.host.assistedReview != null ? (
            <MoltenButton
                variant="secondary"
                type="button"
                className={cn(FooterFit, "flex items-center gap-1.5")}
                data-tip={t("review.validate.assistTitle")}
                onClick={() => fireAndForget(() => model.assistedReview())}
                data-testid="explain-assist"
            >
                <Code className="h-3.5 w-3.5" aria-hidden />
                {t("review.validate.assist")}
            </MoltenButton>
        ) : null;
    return (
        <DialogFrame
            role={ExplanationRole}
            onEscape={onEscape}
            title={prRef(t, sheet.number)}
            widthClass="w-[640px]"
            trapFocus
            buttons={buttons(assist)}
        >
            <div className="@container flex min-h-0 flex-col gap-3 px-3 py-2.5" data-testid="explain-window">
                {above}
                <ExplainStep
                    view={view}
                    factsFailed={v.factsFailed ?? false}
                    techOpen={tech.open}
                    onTech={tech.setOpen}
                    onFile={
                        model.host.showFile != null ? (path) => fireAndForget(() => model.showFile(path)) : undefined
                    }
                    onExplain={
                        model.canExplain() && !alone
                            ? () => fireAndForget(() => model.askExplanation(locale))
                            : undefined
                    }
                    explaining={v.explaining ?? false}
                    headingRef={headingRef}
                />
            </div>
        </DialogFrame>
    );
}

function ChangesButton({ sheet }: { sheet: ReviewsExplainSheet }) {
    const t = useT();
    return (
        <MoltenButton
            variant="ghost"
            type="button"
            className={FooterFit}
            data-tip={t("reviews.explain.reviewTip")}
            onClick={() => fireAndForget(() => sheet.model.showChanges())}
            data-testid="explain-changes"
        >
            {t("reviews.explain.review")}
        </MoltenButton>
    );
}

function LiveWindow({
    sheet,
    row,
    onClose,
    onLeave,
}: {
    sheet: ReviewsExplainSheet;
    row: ExplanationRow;
    onClose: () => void;
    onLeave: () => void;
}) {
    const t = useT();
    const word = useWordPhrase();
    const actions = useRowActions({
        pr: row.pr,
        dir: row.dir,
        repo: row.repo,
        rebaseAsk: row.rebaseAsk,
        card: row.card,
        onAskRebase: row.onAskRebase,
        onInvestigate: row.onInvestigate,
        onValidate: row.onValidate,
        onSeeAlert: row.onSeeAlert,
        onLeave,
    });
    const { card, primary, primaryTitle, primaryBusy, run, confirm, setConfirm, markReady, rerun } = actions;
    // Escape leaves what it asked first (a confirmation, the mark-ready or the re-run question), then the window.
    const onEscape = () => {
        switch (
            escapeStep({
                markReady: markReady.phase !== "idle",
                rerun: rerun.phase !== "idle",
                confirm: confirm != null,
            })
        ) {
            case "mark-ready":
                markReady.cancel();
                return;
            case "rerun":
                rerun.cancel();
                return;
            case "confirm":
                setConfirm(null);
                return;
            case "close":
                onClose();
                return;
        }
    };
    const disabled = primary?.disabled != null;
    return (
        <WindowFrame
            sheet={sheet}
            row={row}
            alone={false}
            onEscape={onEscape}
            above={
                <>
                    <StateBlock card={card} />
                    <RowActionLines actions={actions} pr={row.pr} dir={row.dir} repo={row.repo} queued={row.queued} />
                </>
            }
            buttons={(assist) => (
                <div className="flex w-full flex-wrap items-center justify-end gap-2" data-testid="explain-buttons">
                    {assist}
                    <ChangesButton sheet={sheet} />
                    <span className="mr-auto" />
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className={FooterFit}
                        onClick={onClose}
                        data-testid="explain-close"
                    >
                        {t("common.close")}
                    </MoltenButton>
                    {primary != null ? (
                        <MoltenButton
                            variant={disabled ? "secondary" : "primary"}
                            type="button"
                            className={cn(FooterFit, "flex items-center gap-1.5")}
                            onClick={() => run(primary)}
                            aria-disabled={disabled ? true : undefined}
                            aria-busy={primaryBusy || undefined}
                            data-tip={primaryTitle || undefined}
                            data-testid="explain-primary"
                            data-action={primary.id}
                        >
                            {primaryBusy ? <DominoLoader /> : null}
                            {word(primary.label)}
                        </MoltenButton>
                    ) : null}
                </div>
            )}
        />
    );
}

function GoneWindow({
    sheet,
    gone,
    onClose,
}: {
    sheet: ReviewsExplainSheet;
    gone: "merged" | "closed";
    onClose: () => void;
}) {
    const t = useT();
    return (
        <WindowFrame
            sheet={sheet}
            row={null}
            alone
            onEscape={onClose}
            above={<GoneBlock gone={gone} />}
            buttons={() => (
                <div className="flex w-full flex-wrap items-center justify-end gap-2" data-testid="explain-buttons">
                    <ChangesButton sheet={sheet} />
                    <span className="mr-auto" />
                    <MoltenButton
                        variant="secondary"
                        type="button"
                        className={FooterFit}
                        onClick={onClose}
                        data-testid="explain-close"
                    >
                        {t("common.close")}
                    </MoltenButton>
                </div>
            )}
        />
    );
}

export function ExplanationWindow({ sheet, row, gone, onClose, onLeave }: ExplanationWindowProps) {
    return row != null ? (
        <LiveWindow sheet={sheet} row={row} onClose={onClose} onLeave={onLeave} />
    ) : (
        <GoneWindow sheet={sheet} gone={gone} onClose={onClose} />
    );
}
