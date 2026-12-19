// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The hero of the companion's dashboard (FR-SHELL-018, #2441): the main agent across every column, in place of the
// session bar. Its identity (initial, name, provider, model and effort, state, the session's subject and how it is
// linked, the session's states), then its plan; its tools are the Integration badge, the session history and Arrange.
// The turning light while it works, a violet border while it waits for the developer. The plan usage, when the developer
// attached it (#2450), is its last row, after a hairline, and its usage page and refresh tools stand among the hero's.

import { makeIconClass } from "@/util/util";
import type { AgentStateInfo } from "../agent-state-model";
import { AiIcon } from "../ai-icon";
import { useT } from "../i18n/i18n";
import { reopenOnAccount } from "../settings/agent-accounts-actions";
import { accountTagProps } from "../settings/agent-accounts-model";
import { AgentAccountScope, useScopedAccount } from "../settings/agent-accounts-view";
import { StateMark, StateMarkKind } from "../state-mark";
import { AccountNamed, AccountOffMark } from "../suite/account-tag";
import { MoltenButton } from "../suite/button";
import { Callout } from "../suite/labels";
import { DominoLoader, GlowRing } from "../suite/suite";
import { duration } from "../time-format";
import { mainName } from "./companion-agents";
import { AutonomousChip, AutonomyLine, HeroPermit, PermissionsTool } from "./companion-autonomy";
import { BlockTool, CompanionBlock } from "./companion-block";
import type { UsageFrameParts } from "./companion-gauges";
import { MessageText } from "./companion-image-chip";
import { IntegratedBadge } from "./companion-integration";
import { linkAgents, todoLinks } from "./companion-milestone-model";
import { CompanionView, guessHint, integrationProblem, linkLabel, sessionTitle, startedLabel } from "./companion-model";
import { PlanSection } from "./companion-plan";
import { AgentRow, agentsView, mainAgentRow } from "./companion-recap-model";
import { UsageButton } from "./companion-usage";

// The drop zone of the main agent's block (#2459): drawn at its bottom while the usage block is carried, where it is
// dropped to be attached.
export type AttachZone = {
    ref: React.RefObject<HTMLDivElement>;
    // The usage block is being carried: the zone shows.
    active: boolean;
    // The carried block is over it.
    over: boolean;
    // The usage block is attached already: the zone says so, and dragging it out detaches it.
    attached: boolean;
};

export type CompanionHeroProps = {
    view: CompanionView;
    agentState: AgentStateInfo;
    // The session runs behind another provider (FR-AGC-008): its usage is not the agent's.
    provider: string;
    arranging: boolean;
    onArrange: () => void;
    onLeaveArranging: () => void;
    arrangeRef?: React.RefObject<HTMLButtonElement>;
    // What the arranging mode says and does (#2666): while arranging, the hero's bar holds it in place of the hero's tools.
    arrangeBar?: React.ReactNode;
    integrationDetails: boolean;
    persistentIntegration: boolean;
    onIntegration: () => void;
    onHistory: () => void;
    onBackToCurrent: () => void;
    // The usage block shows in the flow (not hidden by the layout, not attached to the hero).
    usageBlockShown?: boolean;
    // The usage attached to the main agent (#2450): what the usage block would have drawn, its rows being the hero's last
    // row and its tools standing among the hero's. Absent while the usage stands on its own.
    usage?: UsageFrameParts;
    // The place to drop the usage block on while arranging (#2459); absent otherwise.
    attachZone?: AttachZone;
    // While arranging (#2467) the attached usage keeps its row, held still, with its own controls: a tag that says what the
    // row is, and a bar with Detach, the eye and the gear (#2666). A usage with no reading draws nothing outside the mode;
    // in it, a line says when it shows.
    attachedControls?: React.ReactNode;
    // The main agent's permissions (#2474): the Permissions control, and while its session runs on its own the steel blue
    // light, the chip that stops it and the count of what it approved. Absent for an agent MoltenTerm cannot answer.
    permit?: HeroPermit;
};

// The hero's state, as a shape and a colour of the heat scale: at work, waiting for the developer, finished.
function heroState(row: AgentRow): StateMarkKind {
    switch (row.state) {
        case "working":
        case "running":
            return "running";
        case "waiting":
            return "waiting";
        case "error":
            return "blocked";
        case "exited":
            return "draft";
    }
    return "ready";
}

// The tag and the name of the account the main agent runs on, after its provider (FR-ACCT-015, AC-8): with the warning mark
// when it is not the account its workspace names. Nothing while the agent has fewer than two accounts.
function HeroAccount() {
    const t = useT();
    const view = useScopedAccount();
    if (view == null) {
        return null;
    }
    const off = view.framed ? { label: t("accounts.tag.off") } : undefined;
    if (view.account == null) {
        return (
            <span className="df-acct-named mt-cdash-account" data-testid="companion-account">
                <span className="df-acct-name">{view.name}</span>
                {off ? <AccountOffMark aria-label={off.label} /> : null}
            </span>
        );
    }
    return (
        <AccountNamed
            name={view.name}
            {...accountTagProps(view.account, t)}
            off={off}
            className="mt-cdash-account"
            data-testid="companion-account"
        />
    );
}

// The words and the one way out when the agent runs on another account than its workspace names (AC-8): a reopening of its
// terminal, done only by the click, and with the confirmation first while the agent works.
function HeroAccountMismatch({ blockId }: { blockId: string }) {
    const t = useT();
    const view = useScopedAccount();
    if (view?.framed !== true) {
        return null;
    }
    return (
        <Callout tone="warning" compact className="mt-cdash-account-callout" data-testid="companion-account-mismatch">
            <div className="flex items-center gap-2">
                <span className="flex-1">
                    {t("accounts.mismatch.text", { name: view.name, space: view.spaceName })}
                </span>
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    type="button"
                    className="shrink-0"
                    data-testid="companion-account-reopen"
                    onClick={() =>
                        reopenOnAccount(
                            blockId,
                            { id: view.agent, name: view.agentName },
                            { id: view.spaceAccountId, name: view.spaceName }
                        )
                    }
                >
                    {t("accounts.mismatch.reopen", { name: view.spaceName })}
                </MoltenButton>
            </div>
        </Callout>
    );
}

export function CompanionHero(props: CompanionHeroProps) {
    return (
        <AgentAccountScope info={props.agentState}>
            <CompanionHeroBody {...props} />
        </AgentAccountScope>
    );
}

function CompanionHeroBody(props: CompanionHeroProps) {
    const { view, agentState, arranging } = props;
    const t = useT();
    const now = Date.now();
    const session = view.session;
    const row = mainAgentRow(view, agentState);
    const first = mainName(row);
    const tool = row.first ? (row.tool ?? "") : "";
    const state = heroState(row);
    const agent = state === "running" ? "running" : state === "waiting" ? "waiting" : "idle";
    const since = state === "running" && session?.lastprompt > 0 ? duration(now - session.lastprompt, "coarse") : "";
    const subject = sessionTitle(session);
    const started = startedLabel(session?.started, now);
    const hint = guessHint(session);
    const problem = integrationProblem(view);
    const earlier = view.earlier?.length ?? 0;
    const agents = agentsView(view, agentState, now);
    const steps = todoLinks(view.todos ?? [], linkAgents(agents.rows, view));
    const hasPlan = (view.todos?.length ?? 0) > 0;
    // The plan beside it already shows the step in progress: its "Task:" line would say it twice (#2441).
    const current = (view.todos ?? []).find((todo) => todo.status === "in_progress");
    const taskLine = current ? t("companion.agents.task", { text: current.text }) : null;
    const lines = hasPlan ? row.lines.filter((line) => line !== taskLine) : row.lines;
    // The usage block carries the link to the usage page; while it is hidden or not drawn, the hero keeps it.
    const usageShown = props.usageBlockShown === true && props.provider === "" && view.usage != null && !!view.agent;
    const attached = props.usage != null && props.usage.state !== "hidden" ? props.usage : null;
    const controls = arranging && props.usage != null ? (props.attachedControls ?? null) : null;
    const historyTitle =
        earlier > 0
            ? t(earlier === 1 ? "companion.bar.historyEarlierOne" : "companion.bar.historyEarlierOther", {
                  count: earlier,
              })
            : t("companion.bar.historyChoose");
    return (
        <CompanionBlock
            className="mt-cdash-hero"
            heading="h2"
            label={t("companion.dash.mainAgent")}
            icon={<i className={makeIconClass(AiIcon, true)} aria-hidden="true" />}
            data-agent={agent}
            data-autonomous={props.permit?.autonomy != null ? "" : undefined}
            data-testid="companion-session-bar"
            chips={props.permit?.autonomy != null ? <AutonomousChip permit={props.permit} /> : null}
            tools={
                arranging && props.arrangeBar != null ? (
                    props.arrangeBar
                ) : (
                    <>
                        {props.permit != null ? <PermissionsTool permit={props.permit} /> : null}
                        {props.integrationDetails ? (
                            <IntegratedBadge
                                onOpen={props.onIntegration}
                                short
                                persistent={props.persistentIntegration}
                            />
                        ) : null}
                        {usageShown ? null : <UsageButton view={view} />}
                        {attached?.tools}
                        <BlockTool
                            label={t("companion.bar.history")}
                            tip={historyTitle}
                            onClick={props.onHistory}
                            testId="companion-history-open"
                        >
                            <i className="fa fa-solid fa-clock-rotate-left" aria-hidden="true" />
                            {earlier > 0 ? (
                                <span className="tabular-nums" data-testid="companion-earlier-count">
                                    {earlier}
                                </span>
                            ) : null}
                        </BlockTool>
                        <BlockTool
                            label={t("companion.arrange.open")}
                            onClick={arranging ? props.onLeaveArranging : props.onArrange}
                            pressed={arranging}
                            buttonRef={props.arrangeRef}
                            testId="companion-arrange-open"
                        >
                            <i className="fa fa-solid fa-table-columns" aria-hidden="true" />
                        </BlockTool>
                    </>
                )
            }
        >
            <GlowRing on={agent === "running"} />
            <span className="mt-cdash-heat" aria-hidden="true" />
            <div className="mt-cdash-hero-grid" data-plan={hasPlan ? "" : undefined} inert={arranging}>
                <div className="mt-cdash-id">
                    <div className="mt-cdash-id-head">
                        <span className="mt-cdash-avatar" aria-hidden="true">
                            {(first || "?").slice(0, 1).toUpperCase()}
                        </span>
                        <div className="mt-cdash-names">
                            <div className="mt-cdash-name-line">
                                <span className="mt-cdash-name" data-testid="companion-agent-main">
                                    {first}
                                </span>
                                {tool ? <span className="mt-cdash-provider">{tool}</span> : null}
                                <HeroAccount />
                            </div>
                            <div className="mt-cdash-badges">
                                {row.config ? (
                                    <span
                                        className="mt-cdash-tag"
                                        data-mono=""
                                        data-tip={row.configTitle || undefined}
                                        data-testid="companion-model-effort"
                                    >
                                        {row.config}
                                    </span>
                                ) : null}
                                <span className="mt-cdash-state" data-state={state} data-testid="companion-agent-state">
                                    <StateMark kind={state} />
                                    {[row.stateLabel, since].filter((s) => !!s).join(" · ")}
                                </span>
                                {row.ticket ? (
                                    <span className="mt-cdash-tag" data-testid="companion-agent-ticket">
                                        {t("companion.agents.ticketComplexity", {
                                            ticket: row.ticket,
                                            complexity: row.complexity,
                                        })}
                                    </span>
                                ) : null}
                                {row.hint ? (
                                    <span
                                        className="text-11 text-muted"
                                        data-tip={row.hint.title}
                                        data-testid="companion-proportion"
                                        data-proportion={row.hint.kind}
                                    >
                                        {row.hint.label}
                                    </span>
                                ) : null}
                            </div>
                        </div>
                    </div>
                    <HeroAccountMismatch blockId={agentState?.blockid} />
                    {subject ? (
                        <p className="mt-cdash-subject" data-tip={subject} data-testid="companion-session-title">
                            <MessageText text={subject} />
                        </p>
                    ) : null}
                    {lines.length > 0 ? (
                        <div className="mt-cdash-meta" data-testid="companion-agent-lines">
                            {lines.map((line, i) => (
                                <span key={i} className="truncate" data-tip={line}>
                                    {line}
                                </span>
                            ))}
                        </div>
                    ) : null}
                    <div className="mt-cdash-meta">
                        {[
                            started,
                            <span
                                key="link"
                                data-tip={[session?.path, session?.format].filter((s) => !!s).join("\n") || undefined}
                                data-testid="companion-link"
                            >
                                {linkLabel(session)}
                            </span>,
                            session?.branch ? (
                                <span key="branch" data-mono="">
                                    {session.branch}
                                </span>
                            ) : null,
                        ]
                            .filter((s) => !!s)
                            .map((part, i) => (
                                <span key={i} className="flex items-center gap-1.5">
                                    {i > 0 ? <span aria-hidden="true">·</span> : null}
                                    {part}
                                </span>
                            ))}
                    </div>
                    <SessionNotes
                        view={view}
                        hint={hint}
                        problem={problem}
                        onHistory={props.onHistory}
                        onBackToCurrent={props.onBackToCurrent}
                    />
                    {props.permit != null ? <AutonomyLine permit={props.permit} /> : null}
                </div>
                {hasPlan ? (
                    <PlanSection
                        todos={view.todos}
                        name={first}
                        updatedAt={view.todosAt}
                        now={now}
                        links={steps}
                        marks={{ chips: true, lit: new Set(), ends: new Set() }}
                    />
                ) : null}
            </div>
            {attached?.body != null || controls != null ? (
                <div
                    className="mt-cdash-hero-usage"
                    data-testid="companion-hero-usage"
                    data-state={attached?.state ?? "hidden"}
                    data-arranged={controls != null ? "" : undefined}
                >
                    {controls}
                    <div className="mt-cdash-hero-usage-body" inert={arranging}>
                        {attached?.body ?? <div className="mt-cb-sum">{t("companion.arrange.when.usage")}</div>}
                    </div>
                </div>
            ) : null}
            {props.attachZone?.active ? (
                <div
                    ref={props.attachZone.ref}
                    className="mt-cdash-zone"
                    data-active={props.attachZone.active ? "" : undefined}
                    data-over={props.attachZone.over ? "" : undefined}
                    data-attached={props.attachZone.attached ? "" : undefined}
                    data-testid="companion-attach-zone"
                >
                    <i className="fa fa-solid fa-paperclip" aria-hidden="true" />
                    {t(props.attachZone.attached ? "companion.arrange.zoneAttached" : "companion.arrange.zone")}
                </div>
            ) : null}
        </CompanionBlock>
    );
}

// The session's states, in the hero: an earlier session and the way back, a guessed link and "Not this session?", the
// agent gone, the transcript being read, an integration that stepped aside.
function SessionNotes({
    view,
    hint,
    problem,
    onHistory,
    onBackToCurrent,
}: {
    view: CompanionView;
    hint: string;
    problem: string;
    onHistory: () => void;
    onBackToCurrent: () => void;
}) {
    const t = useT();
    const earlier = view.session?.earlier === true;
    if (!earlier && hint == null && !view.ended && view.status !== "loading" && problem == null) {
        return null;
    }
    return (
        <div className="mt-cdash-meta">
            {earlier ? (
                <span className="flex items-center gap-1.5" data-testid="companion-earlier">
                    <span className="mt-cdash-tag">{t("companion.bar.earlierSession")}</span>
                    <button
                        type="button"
                        onClick={onBackToCurrent}
                        className="mt-cdash-link"
                        data-testid="companion-back-to-current"
                    >
                        {t("companion.bar.backToCurrent")}
                    </button>
                </span>
            ) : null}
            {hint != null ? (
                <span className="flex min-w-0 items-center gap-1.5" data-testid="companion-guess">
                    <span className="truncate italic">{hint}</span>
                    <button
                        type="button"
                        onClick={onHistory}
                        className="mt-cdash-link"
                        data-testid="companion-guess-change"
                    >
                        {t("companion.guess.notThis")}
                    </button>
                </span>
            ) : null}
            {view.ended ? <span className="mt-cdash-warn">{t("companion.bar.ended")}</span> : null}
            {view.status === "loading" ? (
                <span>
                    <DominoLoader className="mr-1" />
                    {t("companion.bar.reading")}
                </span>
            ) : null}
            {problem != null ? (
                <span className="mt-cdash-warn" data-testid="companion-integration-problem">
                    {problem}
                </span>
            ) : null}
        </div>
    );
}
