// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Resources block (FR-SHELL-162, #2769): how many more agents this computer can take and why. The suite's
// block with its brass tile; on its line the slots in use over the ceiling and, when it is wide enough, a tag for a loaded
// computer or the runs outside the queue; under it the computer in one line, the sentence, a processor and a memory meter
// with the heavy work's ceiling marked, the heavy-work rows (the agents' rows: holders, the ones that wait, the ones outside
// the queue), and the agents' line with "How it is worked out". Flat inside, as every block (no frame in a frame). Every word
// and number is worked out in companion-resources-model.ts from wavesrv's one reading, which this block asks for only while
// it is on screen (activity/resources-watch.ts); it asks nothing hidden or off the carpet.

import { globalStore } from "@/app/store/jotaiStore";
import { cn, fireAndForget } from "@/util/util";
import { ChevronDown, ChevronUp, Cpu, Gauge, ListTree, MemoryStick, TriangleAlert } from "lucide-react";
import { lazy, Suspense, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { freeSlot, readResources, ResourcesPollMs, watchResources } from "../activity/resources-watch";
import { useQueueLaunches } from "../agent-queue/agent-queue-hooks";
import { lineOf } from "../agent-queue/agent-queue-model";
import { SeeQueue, useWaitingText } from "../agent-queue/see-queue";
import type { AgentStatesData, ResourcesView, SlotFreeResult } from "../agent-state-model";
import { useAgentsSelect } from "../agent-state-reads";
import { sameStrings } from "../agent-state-slices";
import { useLocale, useT } from "../i18n/i18n";
import type { TuneResult } from "../mission/ci-tune-model";
import { useCiTune } from "../mission/ci-tune-state";
import { StateMark } from "../state-mark";
import { MoltenButton } from "../suite/button";
import { EmptyLine } from "../suite/empty-line";
import { GroupHeader } from "../suite/group-header";
import { Callout, Tag } from "../suite/labels";
import { Meter } from "../suite/meter";
import { BlockCount, BlockRows, DominoLoader } from "../suite/suite";
import { TabActivity, whileShown } from "../tab-activity";
import { everyInPanel, panelActivityAtom, usePanelBlockId } from "../view360/offcarpet-model";
import { BlockTool, CompanionBlock } from "./companion-block";
import {
    agentTargets,
    elsewhereNames,
    freeTheSlot,
    idleAgentNames,
    isWaitingRow,
    NarrowWidthPx,
    resourcesBlock,
    sameTargets,
    type AgentTarget,
    type FreeNote,
    type ResourcesBlock,
    type ResourcesRow,
} from "./companion-resources-model";
import { ResourcesSettingsTool, type FreeIdleWriter, type ResourceSettingWriter } from "./companion-resources-settings";
import "./companion-resources.css";
import { SectionTiles } from "./companion-section-tiles";
import "./companion-work.css";

// The block's panel is on screen: its tab shows, and its panel is on the carpet.
function onScreen(panelId: string): boolean {
    const state = globalStore.get(panelId ? panelActivityAtom(panelId) : TabActivity.getInstance().stateAtom);
    return state === "active" || state === "visible";
}

const MeterIcons = { cpu: Cpu, mem: MemoryStick };

// The "To tune" band's code loads when the band opens (#2983): the tag and the tool on the block's line are all the block
// carries of it.
const TuneBand = lazy(() => import("./companion-tune").then((m) => ({ default: m.TuneBand })));

type Reading = { view: ResourcesView; failed: boolean };

// The reading, asked while the block's panel is on screen and never otherwise. A reading given (the preview, the tests) is
// shown as it is and asks nothing. `again` counts the times the block wants it read at once (a setting was written).
function useReading(given: ResourcesView, again: number): Reading {
    const panelId = usePanelBlockId();
    const [reading, setReading] = useState<Reading>({ view: null, failed: false });
    useEffect(() => {
        if (given != null) {
            return;
        }
        return watchResources({
            read: readResources,
            onView: (view) => setReading({ view, failed: false }),
            onError: (e) => {
                console.log("companion: resources", e);
                setReading((cur) => (cur.view == null ? { view: null, failed: true } : cur));
            },
            shown: () => onScreen(panelId),
            schedule: (ask) => everyInPanel(panelId, whileShown(ResourcesPollMs), ask, "companion-resources"),
        });
    }, [given, panelId, again]);
    return given != null ? { view: given, failed: false } : reading;
}

// Whether the block is narrower than NarrowWidthPx, measured on the block itself since the column it stands in is the flow's.
function useNarrow(ref: React.RefObject<HTMLElement>): boolean {
    const [narrow, setNarrow] = useState(false);
    useLayoutEffect(() => {
        const el = ref.current;
        if (el == null) {
            return;
        }
        const read = () => setNarrow(el.getBoundingClientRect().width < NarrowWidthPx);
        read();
        if (typeof ResizeObserver === "undefined") {
            return;
        }
        const observer = new ResizeObserver(read);
        observer.observe(el);
        return () => observer.disconnect();
    }, [ref]);
    return narrow;
}

function defaultGoTo(target: AgentTarget) {
    fireAndForget(() => import("../agent-info/agent-info-hooks").then((hooks) => hooks.goToAgent(target)));
}

function openProcesses() {
    import("../open-view")
        .then((view) => view.openMoltentermView("processviewer"))
        .catch((e) => console.log("companion: processes", e));
}

function RowMark({ row }: { row: ResourcesRow }) {
    const t = useT();
    if (row.kind === "outside") {
        return <Tag tone="warning">{t("companion.resources.row.unqueued")}</Tag>;
    }
    if (row.kind === "freed") {
        return <StateMark kind="draft" className="mt-cres-mark-off" />;
    }
    return <StateMark kind={isWaitingRow(row.kind) ? "draft" : "running"} />;
}

// What a row does with its slot and its agent: the reading asks nothing of it, the section gives it these.
type RowActions = {
    // Where the row's agent is, when MoltenTerm knows it.
    target: AgentTarget;
    onFree: (id: string) => Promise<SlotFreeResult>;
    // The slot was freed, or could not be: the block reads again.
    onFreed: () => void;
    onGoTo: (target: AgentTarget) => void;
    // The row of an idle slot starts by asking whether to free it (the preview and the tests).
    asking?: boolean;
};

function RowText({ row }: { row: ResourcesRow }) {
    const t = useT();
    return (
        <>
            <span className="mt-cwork-sub-title truncate" data-tip={row.tip}>
                {row.ticket > 0 ? <span className="mt-cwork-sub-id">{`#${row.ticket}`}</span> : null}
                {[row.name, row.job].filter(Boolean).join(" · ")}
                {row.kind === "freed" ? (
                    <Tag tone="warning" className="mt-cres-freed-tag" data-testid="companion-resources-freed-tag">
                        {t("companion.resources.row.freed")}
                    </Tag>
                ) : null}
            </span>
            <span className="mt-cwork-sub-meta truncate">
                {row.meta}
                {row.place != null ? (
                    <>
                        {" · "}
                        {row.place.n}
                        <sup>{row.place.suffix}</sup>
                    </>
                ) : null}
            </span>
        </>
    );
}

// A slot that did nothing for long (#3063): the row says so and why it matters, and offers to give the slot back or to go to
// the agent. Giving it back is asked in the row itself: it names the run that starts next and says the command goes on.
function IdleHeavyRow({ row, actions }: { row: ResourcesRow; actions: RowActions }) {
    const t = useT();
    const idle = row.idle;
    const [asking, setAsking] = useState(actions.asking === true);
    const [freeing, setFreeing] = useState(false);
    const [note, setNote] = useState<FreeNote>("");
    const freeButton = useRef<HTMLButtonElement>(null);
    const cancelButton = useRef<HTMLButtonElement>(null);
    const askId = useId();
    const backToFree = useRef(false);
    // The button that asked is not mounted while the question is open: focus goes back to it once the row draws it again.
    useEffect(() => {
        if (asking) {
            cancelButton.current?.focus();
            return;
        }
        if (backToFree.current) {
            backToFree.current = false;
            freeButton.current?.focus();
        }
    }, [asking]);
    const stopAsking = () => {
        backToFree.current = true;
        setAsking(false);
    };
    const free = async () => {
        setFreeing(true);
        setNote("");
        setNote(await freeTheSlot(actions.onFree, row.id));
        setFreeing(false);
        setAsking(false);
        actions.onFreed();
    };
    const target = idle.goTo ? actions.target : null;
    return (
        <li
            className="mt-cwork-sub-row"
            data-heat="running"
            data-slot-idle=""
            data-testid="companion-resources-row"
            data-kind={row.kind}
        >
            <span className="mt-cwork-mark">
                <TriangleAlert
                    className="mt-cres-idle-icon"
                    strokeWidth={2}
                    aria-label={t("companion.resources.idle.mark")}
                    data-tip={t("companion.resources.idle.mark")}
                    data-testid="companion-resources-idle-mark"
                />
            </span>
            <span className="mt-cwork-sub-body">
                <RowText row={row} />
                {asking ? (
                    <span
                        className="mt-cres-idle-ask"
                        role="group"
                        aria-labelledby={askId}
                        data-testid="companion-resources-free-ask"
                        onKeyDown={(e) => {
                            if (e.key === "Escape") {
                                e.preventDefault();
                                e.stopPropagation();
                                stopAsking();
                            }
                        }}
                    >
                        <span id={askId} className="mt-cres-idle-ask-text">
                            {idle.ask} <span className="mt-cres-idle-stays">{idle.stays}</span>
                        </span>
                        <span className="mt-cres-idle-do mt-cres-idle-do-end">
                            <MoltenButton
                                ref={cancelButton}
                                variant="ghost"
                                size="sm"
                                disabled={freeing}
                                data-testid="companion-resources-free-cancel"
                                onClick={stopAsking}
                            >
                                {t("companion.resources.idle.cancel")}
                            </MoltenButton>
                            <MoltenButton
                                variant="primary"
                                size="sm"
                                disabled={freeing}
                                data-testid="companion-resources-free-confirm"
                                onClick={() => void free()}
                            >
                                {t("companion.resources.idle.confirm")}
                            </MoltenButton>
                        </span>
                    </span>
                ) : (
                    <>
                        <span className="mt-cres-idle-say" data-testid="companion-resources-idle-say">
                            {idle.say}
                        </span>
                        {note ? (
                            <span
                                className="mt-cres-idle-note"
                                role="status"
                                data-testid="companion-resources-free-note"
                            >
                                {t(`companion.resources.idle.${note}`)}
                            </span>
                        ) : null}
                        <span className="mt-cres-idle-do">
                            <MoltenButton
                                ref={freeButton}
                                variant="secondary"
                                size="sm"
                                aria-expanded={asking}
                                data-testid="companion-resources-free"
                                onClick={() => setAsking(true)}
                            >
                                {t("companion.resources.idle.free")}
                            </MoltenButton>
                            {target != null ? (
                                <MoltenButton
                                    variant="ghost"
                                    size="sm"
                                    data-testid="companion-resources-go"
                                    onClick={() => actions.onGoTo(target)}
                                >
                                    {idle.goTo}
                                </MoltenButton>
                            ) : null}
                        </span>
                    </>
                )}
            </span>
            <span className="mt-cwork-sub-state" data-state="idle">
                {row.age}
            </span>
        </li>
    );
}

// A heavy run as a row of the agents block: its mark, its ticket and who runs what, what it takes, and since when.
function HeavyRow({ row, actions }: { row: ResourcesRow; actions: RowActions }) {
    if (row.idle != null) {
        return <IdleHeavyRow row={row} actions={actions} />;
    }
    const working = !isWaitingRow(row.kind);
    return (
        <li
            className="mt-cwork-sub-row"
            data-heat={working ? "running" : "draft"}
            data-testid="companion-resources-row"
            data-kind={row.kind}
        >
            <span className={cn("mt-cwork-mark", row.kind === "outside" && "mt-cres-tagmark")}>
                <RowMark row={row} />
            </span>
            <span className="mt-cwork-sub-body">
                <RowText row={row} />
            </span>
            <span className="mt-cwork-sub-state" data-state={working && row.kind !== "freed" ? "running" : undefined}>
                {row.age}
            </span>
        </li>
    );
}

// The agents' line: a mark per agent, how many work of how many are possible and how many more may start, and "How it is
// worked out", which opens the budget in words. defaultOpen is the state it starts in.
export function AgentsLine({ block, defaultOpen = false }: { block: ResourcesBlock; defaultOpen?: boolean }) {
    const t = useT();
    const [open, setOpen] = useState(defaultOpen);
    const listId = useId();
    const { agents, reckoning } = block;
    return (
        <div className="mt-cres-agents-room" data-testid="companion-resources-agents">
            <div className="mt-cres-agents">
                <span className="mt-cres-dots" role="img" aria-label={agents.words}>
                    {agents.dots.map((kind, i) => (
                        <StateMark key={i} kind={kind} />
                    ))}
                </span>
                <span data-testid="companion-resources-agents-words">
                    {agents.words}
                    {agents.more ? (
                        <>
                            {" · "}
                            <span className="mt-cres-strong">{agents.more}</span>
                        </>
                    ) : null}
                </span>
                <MoltenButton
                    variant="link"
                    size="sm"
                    className="mt-cres-how"
                    aria-expanded={open}
                    aria-controls={listId}
                    data-testid="companion-resources-how"
                    onClick={() => setOpen(!open)}
                >
                    {t("companion.resources.how.button")}
                    {open ? <ChevronUp strokeWidth={2} aria-hidden /> : <ChevronDown strokeWidth={2} aria-hidden />}
                </MoltenButton>
            </div>
            {open ? (
                <ul id={listId} className="mt-cres-how-list" data-testid="companion-resources-how-list">
                    {reckoning.map((line, i) => (
                        <li key={i}>{line}</li>
                    ))}
                </ul>
            ) : null}
        </div>
    );
}

// What waits for room, in a sentence, and the way to the Queue view (FR-MC-055, #2986): the heavy runs that wait for a slot
// are the block's own rows, the launches that wait for an agent's place the agent queue's.
function ResourcesQueueLink({ block }: { block: ResourcesBlock }) {
    const launches = useQueueLaunches();
    const waitingText = useWaitingText();
    const slots = block.heavy.rows.filter((row) => row.kind === "queued").length;
    return (
        <BlockRows className="mt-cres-rows">
            <SeeQueue text={waitingText(slots, lineOf(launches).length)} testId="companion-resources-queue" />
        </BlockRows>
    );
}

// The body of the block for a reading: what the model worked out, drawn with the suite's pieces.
export function ResourcesBody({
    block,
    howOpen,
    tune,
    targets,
    onFree = freeSlot,
    onFreed,
    onGoTo = defaultGoTo,
    askingToFree,
}: {
    block: ResourcesBlock;
    howOpen?: boolean;
    // The "To tune" band, between the meters it answers and the heavy work.
    tune?: React.ReactNode;
    // Where the agents of the idle slots are, by first name (lower case): "Go to" is offered only for one that is known.
    targets?: Record<string, AgentTarget>;
    // What the rows of an idle slot do: the developer's click on "Free the slot", and "Go to".
    onFree?: (id: string) => Promise<SlotFreeResult>;
    onFreed?: () => void;
    onGoTo?: (target: AgentTarget) => void;
    // The rows of an idle slot start by asking whether to free it: the preview and the tests.
    askingToFree?: boolean;
}) {
    const t = useT();
    const { sentence, heavy } = block;
    const actionsOf = (row: ResourcesRow): RowActions => ({
        target: targets?.[row.agent.toLowerCase()] ?? null,
        onFree,
        onFreed: onFreed ?? (() => {}),
        onGoTo,
        asking: askingToFree,
    });
    return (
        <>
            {block.warning ? (
                <Callout tone="warning" compact data-testid="companion-resources-warning">
                    {block.warning}
                </Callout>
            ) : null}
            {block.diskWarning ? (
                <Callout tone="warning" compact data-testid="companion-resources-disk">
                    {block.diskWarning}
                </Callout>
            ) : null}
            <p className="mt-cres-say" data-testid="companion-resources-say">
                {sentence.lead ? `${sentence.lead} ` : null}
                <strong>{sentence.strong}</strong>
                {sentence.tail}
            </p>
            <div className="mt-cres-meters">
                {block.meters.map((meter) => (
                    <Meter
                        key={meter.id}
                        data-testid={`companion-resources-meter-${meter.id}`}
                        icon={MeterIcons[meter.id]}
                        name={meter.name}
                        summary={meter.summary}
                        total={meter.total}
                        parts={meter.parts}
                        mark={meter.markAt != null ? { at: meter.markAt, tip: meter.markTip } : undefined}
                        label={meter.label}
                    />
                ))}
            </div>
            {tune}
            <GroupHeader form="band" title={heavy.title} count={heavy.count} />
            {heavy.empty != null ? (
                <BlockRows className="mt-cres-rows">
                    <EmptyLine as="p" loose className="mt-cres-empty" data-testid="companion-resources-none">
                        {heavy.empty}
                    </EmptyLine>
                </BlockRows>
            ) : (
                <BlockRows className="mt-cres-rows">
                    <ul>
                        {heavy.rows.map((row) => (
                            <HeavyRow key={row.key} row={row} actions={actionsOf(row)} />
                        ))}
                        {heavy.others != null ? (
                            <li className="mt-cwork-sub-row mt-cres-slim" data-testid="companion-resources-elsewhere">
                                <span className="mt-cwork-mark" />
                                <span className="mt-cwork-sub-meta">{heavy.others}</span>
                            </li>
                        ) : null}
                    </ul>
                </BlockRows>
            )}
            <ResourcesQueueLink block={block} />
            <GroupHeader form="band" className="mt-cres-band" title={t("companion.resources.agents.title")} />
            <AgentsLine block={block} defaultOpen={howOpen} />
        </>
    );
}

export type ResourcesSectionProps = {
    // The workspace of the companion's agent: the heavy runs of its terminals are named, the other workspaces' counted.
    workspaceId: string;
    // A reading and the agents' states given instead of asked (the preview and the tests). The states stand in for a heavy run
    // that says no workspace, by its agent's first name.
    fixture?: ResourcesView;
    states?: AgentStatesData;
    // How a number of the gear is written (the settings, by default): given by the preview and the tests.
    onWrite?: ResourceSettingWriter;
    // How the switch of the gear is written, and what the rows of an idle slot do (the window's own calls, by default): given
    // by the preview and the tests.
    onWriteFreeIdle?: FreeIdleWriter;
    onFree?: (id: string) => Promise<SlotFreeResult>;
    onGoTo?: (target: AgentTarget) => void;
    // The rows of an idle slot start by asking whether to free it: the preview.
    askingToFree?: boolean;
    // The gear's popover starts open, and so does "How it is worked out": the preview.
    settingsOpen?: boolean;
    howOpen?: boolean;
    // The project's folder, whose tune the block reads once (#2983), and a reading of it given instead of asked (the preview
    // and the tests), with the band starting open.
    dir?: string;
    tune?: TuneResult;
    tuneOpen?: boolean;
};

export function ResourcesSection({
    workspaceId,
    fixture,
    states,
    onWrite,
    onWriteFreeIdle,
    onFree,
    onGoTo,
    askingToFree,
    settingsOpen,
    howOpen,
    dir,
    tune,
    tuneOpen,
}: ResourcesSectionProps) {
    const t = useT();
    const locale = useLocale();
    const ref = useRef<HTMLElement>(null);
    const narrow = useNarrow(ref);
    const [again, setAgain] = useState(0);
    const reading = useReading(fixture, again);
    const panelId = usePanelBlockId();
    const settings = reading.view?.settings;
    // The tune is read when the block opens and when a number it rests on changes (the gear wrote one): no timer.
    const tuning = useCiTune(
        dir ?? "",
        [settings?.slots.value, settings?.agents.value, settings?.reservecores.value].join("|"),
        tune
    );
    const [tuneShown, setTuneShown] = useState(tuneOpen ?? false);
    const tuneCount = tuning.result?.proposals.length ?? 0;
    const tuneAnswered = tuneCount + (tuning.result?.settled.length ?? 0);
    const storedNames = useAgentsSelect((data) => [...elsewhereNames(data, workspaceId)].sort(), sameStrings, [
        workspaceId,
    ]);
    const elsewhere = useMemo(
        () => (states != null ? elsewhereNames(states, workspaceId) : new Set(storedNames)),
        [states, storedNames, workspaceId]
    );
    const view = reading.view;
    // The terminals of the agents whose slot is idle, so that "Go to" is drawn for the ones MoltenTerm knows.
    const idleNames = useMemo(() => (view == null ? [] : idleAgentNames(view)), [view]);
    const storedTargets = useAgentsSelect((data) => agentTargets(data, idleNames), sameTargets, [idleNames.join("|")]);
    const targets = useMemo(
        () => (states != null ? agentTargets(states, idleNames) : storedTargets),
        [states, idleNames, storedTargets]
    );
    const block = useMemo(
        () =>
            view == null
                ? null
                : resourcesBlock(view, {
                      locale,
                      now: view.at > 0 ? view.at : Date.now(),
                      narrow,
                      workspaceId,
                      elsewhere,
                  }),
        // t changes when the language's texts arrive, which the words are read from.
        [view, locale, narrow, workspaceId, elsewhere, t]
    );
    return (
        <CompanionBlock
            ref={ref}
            flowId="resources"
            className="mt-cres"
            label={t("companion.resources.title")}
            icon={SectionTiles.resources}
            chips={
                block == null ? null : (
                    <>
                        <BlockCount data-testid="companion-resources-count">{block.count}</BlockCount>
                        {block.tag != null ? (
                            <Tag tone={block.tag.tone} data-testid="companion-resources-tag">
                                {block.tag.text}
                            </Tag>
                        ) : null}
                        {tuneCount > 0 && !narrow ? (
                            <Tag tone="warning" data-testid="companion-resources-tune-tag">
                                {t("companion.resources.tune.tag", { count: tuneCount })}
                            </Tag>
                        ) : null}
                    </>
                )
            }
            tools={
                <>
                    {tuneAnswered > 0 ? (
                        <BlockTool
                            icon={Gauge}
                            text={t("companion.resources.tune.tool")}
                            label={t("companion.resources.tune.tool")}
                            tip={t("companion.resources.tune.toolTip")}
                            pressed={tuneShown}
                            onClick={() => setTuneShown(!tuneShown)}
                            marker="resources-tune"
                            testId="companion-resources-tune"
                        />
                    ) : null}
                    <BlockTool
                        label={t("companion.resources.processes")}
                        onClick={openProcesses}
                        marker="resources-processes"
                        testId="companion-resources-processes"
                    >
                        <ListTree strokeWidth={2} aria-hidden />
                    </BlockTool>
                    <ResourcesSettingsTool
                        view={view}
                        onChanged={() => setAgain((n) => n + 1)}
                        write={onWrite}
                        writeFreeIdle={onWriteFreeIdle}
                        defaultOpen={settingsOpen}
                    />
                </>
            }
            summary={block?.summary}
            uncapped
            data-narrow={narrow ? "" : undefined}
            data-testid="companion-resources-block"
        >
            {block != null ? (
                <ResourcesBody
                    block={block}
                    howOpen={howOpen}
                    targets={targets}
                    onFree={onFree}
                    onFreed={() => setAgain((n) => n + 1)}
                    onGoTo={onGoTo}
                    askingToFree={askingToFree}
                    tune={
                        tuneShown && tuneAnswered > 0 ? (
                            <Suspense fallback={null}>
                                <TuneBand state={tuning} dir={dir ?? ""} blockId={panelId} />
                            </Suspense>
                        ) : null
                    }
                />
            ) : reading.failed ? (
                <EmptyLine loose data-testid="companion-resources-unavailable">
                    {t("companion.resources.unavailable")}
                </EmptyLine>
            ) : (
                <div className="text-12 text-muted" data-testid="companion-resources-loading">
                    <DominoLoader className="mr-1.5" />
                    {t("companion.loading")}
                </div>
            )}
        </CompanionBlock>
    );
}
