// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The Validate window's first step (FR-REV-038 AC2, AC4): what the pull request is for, in words a person who did not
// write it can read. The kind and the ticket, the title, the goal and what was done, the ticket's own text until the
// agent's explanation is written, and a technical summary folded at first whose size and files are GitHub's. Everything
// shown is text: a ticket, a pull request or an explanation never becomes markup.

import { openLink } from "@/store/global";
import { cn, fireAndForget } from "@/util/util";
import { ChevronRight, Info, Target, Wrench } from "lucide-react";
import { useT } from "../i18n/i18n";
import { MoltenButton } from "../suite/button";
import { Tag } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { ExplanationView } from "./review-explanation-model";
import { pressProps } from "./review-press";

export type ExplainStepProps = {
    view: ExplanationView;
    // GitHub did not answer: the size and the files are not shown, and the step says so.
    factsFailed: boolean;
    techOpen: boolean;
    onTech: (open: boolean) => void;
    // A click on a file opens the review on it; absent when this window has no review to open.
    onFile?: (path: string) => void;
    // The agent is asked for the explanation (the note's button); absent when nobody can write one.
    onExplain?: () => void;
    explaining: boolean;
    headingRef: React.RefObject<HTMLHeadingElement>;
};

function Lines({ additions, deletions }: { additions: number; deletions: number }) {
    return (
        <span className="tabular-nums">
            <span className="text-success">+{additions}</span> <span className="text-danger">−{deletions}</span>
        </span>
    );
}

function TicketLink({ label, url, className }: { label: string; url?: string; className?: string }) {
    if (!url) {
        return <span className={className}>{label}</span>;
    }
    return (
        <MoltenButton
            variant="link"
            tone="accent"
            size="sm"
            type="button"
            className={className}
            onClick={() => fireAndForget(() => openLink(url))}
        >
            {label}
        </MoltenButton>
    );
}

function TechSummary({ view, factsFailed, techOpen, onTech, onFile }: ExplainStepProps) {
    const t = useT();
    const hasBody = view.tech.length > 0 || view.files.length > 0;
    if (!hasBody && view.size == null && !view.reading && !factsFailed) {
        return null;
    }
    return (
        <div className="mt-5 border-t border-line pt-3" data-testid="validate-tech">
            <button
                type="button"
                className="flex w-full cursor-pointer items-center gap-2 rounded-4 py-0.5 text-left text-13 font-semibold"
                aria-expanded={techOpen}
                aria-controls="validate-tech-body"
                onClick={() => onTech(!techOpen)}
                data-testid="validate-tech-toggle"
            >
                <ChevronRight
                    className={cn(
                        "h-4 w-4 shrink-0 text-muted transition-transform duration-180 ease-mt",
                        techOpen && "rotate-90"
                    )}
                    aria-hidden
                />
                <span>{t("review.validate.explain.tech")}</span>
                <span className="ml-auto flex items-center gap-2 text-12 font-normal text-muted" data-testid="validate-size">
                    {view.size != null ? (
                        <>
                            <span>{view.size.text}</span>
                            <Lines additions={view.size.additions} deletions={view.size.deletions} />
                        </>
                    ) : view.reading ? (
                        <>
                            <DominoLoader />
                            <span>{t("review.validate.explain.reading")}</span>
                        </>
                    ) : factsFailed ? (
                        <span>{t("review.validate.explain.unreadable")}</span>
                    ) : null}
                </span>
            </button>
            {techOpen && hasBody ? (
                <dl
                    id="validate-tech-body"
                    className="mt-3 grid grid-cols-[84px_1fr] gap-x-3 gap-y-2 text-12 @max-[520px]:grid-cols-1 @max-[520px]:gap-y-0.5"
                >
                    {view.tech.map((row) => (
                        <TechRow key={row.id} label={row.label} text={row.text} />
                    ))}
                    {view.files.length > 0 ? (
                        <>
                            <dt className="text-muted">{t("review.validate.explain.files")}</dt>
                            <dd className="m-0 min-w-0 @max-[520px]:mb-2">
                                <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
                                    {view.files.map((file, i) => (
                                        <li key={file.path} className="flex items-baseline gap-2.5">
                                            {onFile != null ? (
                                                <button
                                                    type="button"
                                                    className="min-w-0 flex-1 cursor-pointer rounded-4 p-0 text-left font-mono text-11 break-all text-primary hover:underline"
                                                    onClick={() => onFile(file.path)}
                                                    data-tip={t("review.validate.explain.openFile", { file: file.path })}
                                                    data-testid={`validate-file-${i}`}
                                                >
                                                    {file.path}
                                                </button>
                                            ) : (
                                                <span className="min-w-0 flex-1 font-mono text-11 break-all text-primary">
                                                    {file.path}
                                                </span>
                                            )}
                                            <Lines additions={file.additions} deletions={file.deletions} />
                                        </li>
                                    ))}
                                </ul>
                                {view.moreText ? <div className="mt-1 text-muted">{view.moreText}</div> : null}
                            </dd>
                        </>
                    ) : null}
                </dl>
            ) : null}
        </div>
    );
}

function TechRow({ label, text }: { label: string; text: string }) {
    return (
        <>
            <dt className="text-muted">{label}</dt>
            <dd className="m-0 min-w-0 break-words text-secondary @max-[520px]:mb-2">{text}</dd>
        </>
    );
}

export function ExplainStep(props: ExplainStepProps) {
    const t = useT();
    const { view, onExplain, explaining, headingRef } = props;
    const writing = explaining || view.note?.code === "writing";
    return (
        <div className="mt-arrive" data-testid="validate-step-explain" data-kind={view.kind}>
            <div className="flex flex-wrap items-center gap-2 text-12 leading-[18px] text-muted">
                <Tag data-testid="validate-kind">{view.kindLabel}</Tag>
                <span data-testid="validate-ref">{view.ref}</span>
                {view.agentText ? <span>{view.agentText}</span> : null}
            </div>
            {view.part != null ? (
                <div className="mt-2 text-12 leading-[18px] text-secondary" data-testid="validate-part">
                    {view.part.lead}{" "}
                    <TicketLink label={view.part.label} url={view.part.url} /> {view.part.title}
                </div>
            ) : null}
            {view.fate ? (
                <div className="mt-1 text-12 leading-[18px] text-secondary" data-testid="validate-fate">
                    {view.fate}
                </div>
            ) : null}
            <h2
                ref={headingRef}
                tabIndex={-1}
                className="mt-2 text-20 font-semibold text-primary outline-none [text-wrap:balance] break-words"
                data-testid="validate-title"
            >
                {view.title}
            </h2>
            {view.goal || view.done ? (
                <div
                    className={cn(
                        "mt-5 grid gap-y-5",
                        view.done ? "grid-cols-2 @max-[520px]:grid-cols-1" : "grid-cols-1"
                    )}
                    data-testid="validate-ba"
                >
                    {view.goal ? (
                        <div className={cn(view.done && "pr-5 @max-[520px]:pr-0")}>
                            <h3 className="m-0 mb-1.5 flex items-center gap-2 text-13 font-semibold">
                                <Target className="h-4 w-4 text-warning" aria-hidden />
                                {t("review.validate.explain.goal")}
                            </h3>
                            <p className="m-0 text-13 leading-[22px] break-words text-secondary" data-testid="validate-goal">
                                {view.goal}
                            </p>
                        </div>
                    ) : null}
                    {view.done ? (
                        <div className="border-l border-line-strong pl-5 @max-[520px]:border-t @max-[520px]:border-l-0 @max-[520px]:pt-4 @max-[520px]:pl-0">
                            <h3 className="m-0 mb-1.5 flex items-center gap-2 text-13 font-semibold">
                                <Wrench className="h-4 w-4 text-success" aria-hidden />
                                {t("review.validate.explain.done")}
                            </h3>
                            <p className="m-0 text-13 leading-[22px] break-words text-secondary" data-testid="validate-done">
                                {view.done}
                            </p>
                        </div>
                    ) : null}
                </div>
            ) : null}
            {view.byline ? (
                <p
                    className="mt-3 mb-0 text-11 text-muted"
                    data-testid="validate-byline"
                    data-tip={view.bylineTip || undefined}
                >
                    {view.byline}
                </p>
            ) : null}
            {view.tickets.length > 0 ? (
                <ul className="mt-4 mb-0 list-none p-0 text-13 text-secondary" data-testid="validate-tickets">
                    {view.tickets.map((tk) => (
                        <li key={tk.number} className="border-t border-line py-1.5">
                            <TicketLink label={tk.label} url={tk.url} className="mr-1.5 font-semibold text-primary" />
                            {tk.text}
                        </li>
                    ))}
                </ul>
            ) : null}
            {view.note != null ? (
                <p
                    className="mt-4 mb-0 flex items-start gap-2 text-12 leading-[18px] text-muted"
                    data-testid="validate-note"
                    data-note={view.note.code}
                    data-tip={view.note.about || undefined}
                >
                    {writing ? <DominoLoader className="mt-0.5" /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
                    <span>
                        {view.note.text}
                        {view.note.ask && onExplain != null ? (
                            <MoltenButton
                                variant="link"
                                tone="accent"
                                size="sm"
                                type="button"
                                className="ml-2"
                                disabled={explaining}
                                {...pressProps("explain", () => onExplain())}
                                data-tip={view.note.tip || undefined}
                                data-testid="validate-explain-ask"
                            >
                                {view.note.ask}
                            </MoltenButton>
                        ) : null}
                    </span>
                </p>
            ) : null}
            <TechSummary {...props} />
        </div>
    );
}
