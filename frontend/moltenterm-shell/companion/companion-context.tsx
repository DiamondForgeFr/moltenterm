// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The companion's Context block (FR-LRN-009, #3041): how full the agent's context is, what fills it, the skills and MCP
// servers to turn off for its next start, and the two ways to make room. The suite's block, flat inside: rows divided by
// hairlines, each folding on what it counts. A figure the agent did not give is said as not told: none is estimated.
//
// Drawn from companion-context-store.ts, which asks wavesrv when the block opens and when the companion's own events say that
// something changed, never on a timer. The context figure of the message field brings it into view.

import { fireAndForget } from "@/util/util";
import { atom, useAtomValue } from "jotai";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { agentCommandTable } from "../command-panel/agent-commands";
import { contextTone } from "../conversation/composer/composer-chips";
import { formatNumber, useT, useTCount } from "../i18n/i18n";
import { serverText } from "../i18n/server-text";
import { MoltenButton } from "../suite/button";
import { Switch } from "../suite/controls";
import { EmptyLine } from "../suite/empty-line";
import { GroupHeader } from "../suite/group-header";
import { InlineConfirm } from "../suite/inline-confirm";
import { Callout, Tag } from "../suite/labels";
import { BlockRows, DominoLoader } from "../suite/suite";
import { TabActivity } from "../tab-activity";
import { getHomeDir } from "../tab-identity-ui";
import { OptionNames } from "../termupdate/option-names";
import { ago } from "../time-format";
import { panelActivityAtom, usePanelBlockId } from "../view360/offcarpet-model";
import { CompanionBlock } from "./companion-block";
import { capFoot } from "./companion-block-cap";
import {
    contextRows,
    hasSwitch,
    onCount,
    orderedParts,
    partKey,
    partLine,
    shareOf,
    shownCount,
    switchedOn,
    untoldKey,
    type ContextPart,
    type ContextRowKey,
    type ContextRowView,
    type ContextValue,
    type ContextView,
} from "./companion-context-model";
import { answerContextRequest, contextRequestAtom } from "./companion-context-request";
import { ContextModel } from "./companion-context-store";
import "./companion-context.css";
import { shownFile } from "./companion-files-model";
import { openChangedFile } from "./companion-open";
import { SectionTiles } from "./companion-section-tiles";
import { useTick } from "./companion-tick";

// How long the block stays lit once the figure of the message field brought it into view.
const LitMs = 1400;
const AgeTickMs = 30_000;

const AlwaysShown = atom("active");

export type ContextSectionProps = {
    // The agent's terminal, and the companion's own block, where a skill opens beside.
    target: string;
    companionId: string;
    // The companion's mark of what the block shows: it asks again when it changes.
    rev: string;
    // The agent's first name, as the companion's card says it, and the folder it works in.
    name: string;
    folder: string;
    // A block that asks nothing (the preview and the tests): its model, the rows that start open, the time it is.
    fixture?: ContextFixture;
};

export type ContextFixture = { model: ContextModel; open?: ContextRowKey[]; now?: number };

type Translate = ReturnType<typeof useT>;
type TranslateCount = ReturnType<typeof useTCount>;

function percentText(share: number, t: Translate): string {
    if (share > 0 && share < 1) {
        return t("companion.context.percentLess");
    }
    return t("companion.context.percent", { percent: Math.round(share) });
}

function tokensText(tokens: number, t: Translate): string {
    if (tokens >= 1000) {
        return t("companion.context.tokensK", { n: formatNumber(tokens / 1000, tokens >= 10_000 ? 0 : 1) });
    }
    return t("companion.context.tokens", { n: formatNumber(tokens) });
}

// The model's readings: when the block opens or comes back on screen, where the agent's files are read again, and when the
// companion says that something changed.
function useContextReadings(model: ContextModel, rev: string, given: boolean) {
    const panelId = usePanelBlockId();
    const activity = useAtomValue(
        given ? AlwaysShown : panelId ? panelActivityAtom(panelId) : TabActivity.getInstance().stateAtom
    );
    const shown = activity === "active" || activity === "visible";
    const opened = useRef(false);
    useEffect(() => model.hold(), [model]);
    useEffect(() => {
        if (given) {
            return;
        }
        if (!shown) {
            opened.current = false;
            return;
        }
        const refresh = !opened.current;
        opened.current = true;
        fireAndForget(() => model.read(refresh));
    }, [model, shown, rev, given]);
}

// The figure of the message field asked for this block: in view, lit for a moment, and the keyboard on it.
function useReveal(target: string, ref: React.RefObject<HTMLElement>, ready: boolean): boolean {
    const request = useAtomValue(contextRequestAtom);
    const [lit, setLit] = useState(false);
    useEffect(() => {
        if (request == null || request.blockid !== target || !ready) {
            return;
        }
        // The flow places the blocks after the render, so the block is where it stands at the next frame.
        const frame = requestAnimationFrame(() => {
            answerContextRequest(request);
            ref.current?.scrollIntoView({ block: "nearest" });
            ref.current?.focus({ preventScroll: true });
            setLit(true);
        });
        return () => cancelAnimationFrame(frame);
    }, [request, target, ready]);
    useEffect(() => {
        if (!lit) {
            return;
        }
        const timer = setTimeout(() => setLit(false), LitMs);
        return () => clearTimeout(timer);
    }, [lit]);
    return lit;
}

export function ContextSection({ target, companionId, rev, name, folder, fixture }: ContextSectionProps) {
    const t = useT();
    const ref = useRef<HTMLElement>(null);
    const model = useMemo(() => fixture?.model ?? ContextModel.forTerminal(target), [fixture?.model, target]);
    useContextReadings(model, rev, fixture != null);
    const view = useAtomValue(model.viewAtom);
    const error = useAtomValue(model.errorAtom);
    const lit = useReveal(target, ref, view != null || error !== "");
    const who = name || view?.agentname || t("companion.status.thisAgent");
    return (
        <CompanionBlock
            ref={ref}
            flowId="context"
            className="mt-cctx"
            tabIndex={-1}
            label={t("companion.context.title")}
            aria-label={t("companion.context.label", { name: who })}
            icon={SectionTiles.context}
            uncapped
            data-lit={lit ? "" : undefined}
            data-testid="companion-context-block"
        >
            {view != null ? (
                <ContextBody
                    model={model}
                    view={view}
                    who={who}
                    folder={folder}
                    onOpen={(path) => openChangedFile(path, 0, companionId)}
                    open={fixture?.open}
                    now={fixture?.now}
                />
            ) : error ? (
                <EmptyLine loose data-tip={error} data-testid="companion-context-unavailable">
                    {t("companion.context.unavailable")}
                </EmptyLine>
            ) : (
                <div className="text-12 text-muted" data-testid="companion-context-loading">
                    <DominoLoader className="mr-1.5" />
                    {t("companion.loading")}
                </div>
            )}
        </CompanionBlock>
    );
}

type BodyProps = {
    model: ContextModel;
    view: ContextView;
    who: string;
    folder: string;
    onOpen: (path: string) => void;
    open?: ContextRowKey[];
    now?: number;
};

export function ContextBody({ model, view, who, folder, onOpen, open, now }: BodyProps) {
    const t = useT();
    const untold = untoldKey(view.tells);
    return (
        <div className="df-block-body mt-cctx-body">
            <ContextTotal view={view} />
            <BlockRows className="mt-cctx-rows">
                {contextRows(view).map((row) => (
                    <PartsRow
                        key={row.key}
                        row={row}
                        model={model}
                        view={view}
                        folder={folder}
                        onOpen={onOpen}
                        startsOpen={open?.includes(row.key) === true}
                    />
                ))}
                {untold ? (
                    <p className="mt-cctx-say" data-testid="companion-context-untold">
                        {t(`companion.context.untold.${untold}`, { name: view.agentname ?? who })}
                    </p>
                ) : null}
                <WhyNoSwitch view={view} />
                {view.tells.detail && view.running ? <AskRooms model={model} view={view} who={who} now={now} /> : null}
                <Waiting model={model} view={view} who={who} />
                <Outcome model={model} who={who} />
                {view.running ? <MakeRoom model={model} view={view} who={who} /> : null}
            </BlockRows>
        </div>
    );
}

// The share of the window used, its figure and its gauge; what is not known is said in their place.
function ContextTotal({ view }: { view: ContextView }) {
    const t = useT();
    const { percent } = view;
    if (percent == null) {
        return (
            <p className="mt-cctx-total mt-cctx-total-untold" data-testid="companion-context-total">
                {t(view.tells.total ? "companion.context.totalUnknown" : "companion.context.totalUntold")}
            </p>
        );
    }
    return (
        <div className="mt-cctx-total" data-testid="companion-context-total" data-percent={percent}>
            <div className="mt-cctx-total-line">
                <span className="mt-cctx-figure">{t("companion.context.percent", { percent })}</span>
                <span>{t("companion.context.used")}</span>
                <span className="mt-cctx-left">{t("companion.context.left", { percent: 100 - percent })}</span>
            </div>
            <div className="mt-cctx-gauge" data-tone={contextTone(percent)} aria-hidden>
                <i style={{ width: `${percent}%` }} />
            </div>
        </div>
    );
}

function RowValue({ value }: { value: ContextValue }) {
    const t = useT();
    if (value.kind !== "share") {
        return (
            <span className="mt-cctx-value-untold" data-value={value.kind}>
                {t(`companion.context.value.${value.kind}`)}
            </span>
        );
    }
    return (
        <>
            <span className="mt-cctx-bar" aria-hidden>
                <i style={{ width: `${value.bar}%` }} />
            </span>
            <span className="mt-cctx-value" data-tip={tokensText(value.tokens, t)} data-value="share">
                {percentText(value.share, t)}
            </span>
        </>
    );
}

function rowCount(view: ContextView, key: ContextRowKey, t: Translate, tCount: TranslateCount): string {
    switch (key) {
        case "files":
            return view.tells.files ? String((view.reads ?? []).length) : "";
        case "instructions":
            return (view.room?.files ?? []).length > 0
                ? tCount("companion.context.count.files", view.room.files.length)
                : "";
        case "skills":
        case "servers": {
            const parts = view[key] ?? [];
            return parts.length > 0
                ? t("companion.context.count.on", { on: onCount(parts), total: parts.length })
                : view.listed
                  ? "0"
                  : "";
        }
        default:
            return "";
    }
}

// What a row folds on, null when it holds nothing to list.
function rowList(row: ContextRowView, view: ContextView): "files" | "instructions" | "parts" {
    switch (row.key) {
        case "files":
            return view.tells.files && ((view.reads ?? []).length > 0 || view.readsbefore > 0) ? "files" : null;
        case "instructions":
            return (view.room?.files ?? []).length > 0 ? "instructions" : null;
        case "skills":
        case "servers":
            return (view[row.key] ?? []).length > 0 ? "parts" : null;
        default:
            return null;
    }
}

function PartsRow({
    row,
    model,
    view,
    folder,
    onOpen,
    startsOpen,
}: {
    row: ContextRowView;
    model: ContextModel;
    view: ContextView;
    folder: string;
    onOpen: (path: string) => void;
    startsOpen: boolean;
}) {
    const t = useT();
    const tCount = useTCount();
    const listId = useId();
    const [open, setOpen] = useState(startsOpen);
    const list = rowList(row, view);
    const count = rowCount(view, row.key, t, tCount);
    const body = (
        <>
            <span className="mt-cctx-chevron" aria-hidden>
                {list == null ? null : open ? <ChevronDown strokeWidth={2} /> : <ChevronRight strokeWidth={2} />}
            </span>
            <span className="mt-cctx-label">
                {t(`companion.context.row.${row.key}`)}
                {count ? <span className="mt-cctx-count">{count}</span> : null}
            </span>
            <span className="mt-cctx-room">
                <RowValue value={row.value} />
            </span>
        </>
    );
    return (
        <div className="mt-cctx-part" data-testid={`companion-context-row-${row.key}`}>
            {list == null ? (
                <div className="mt-cctx-row">{body}</div>
            ) : (
                <button
                    type="button"
                    className="mt-cctx-row"
                    aria-expanded={open}
                    aria-controls={listId}
                    onClick={() => setOpen(!open)}
                >
                    {body}
                </button>
            )}
            {list != null && open ? (
                <div id={listId} className="mt-cctx-list">
                    {list === "files" ? (
                        <ReadFiles view={view} folder={folder} />
                    ) : list === "instructions" ? (
                        <InstructionFiles view={view} folder={folder} />
                    ) : (
                        <Parts
                            model={model}
                            view={view}
                            parts={view[row.key as "skills" | "servers"]}
                            onOpen={onOpen}
                        />
                    )}
                    {row.key === "servers" && view.online ? (
                        <p className="mt-cctx-list-note">
                            {t("companion.context.online", { name: view.agentname ?? "" })}
                        </p>
                    ) : null}
                </div>
            ) : null}
        </div>
    );
}

// A list that shows its first rows, and the others on demand.
function CappedList<T>({ items, render }: { items: T[]; render: (item: T, i: number) => React.ReactNode }) {
    const t = useT();
    const [all, setAll] = useState(false);
    const shown = shownCount(items.length, all);
    const foldable = shownCount(items.length, false) < items.length;
    const foot = capFoot(all, items.length - shown);
    return (
        <>
            <ul>{items.slice(0, shown).map(render)}</ul>
            {foldable ? (
                <MoltenButton
                    variant="link"
                    size="sm"
                    className="mt-cctx-more"
                    aria-expanded={all}
                    onClick={() => setAll(!all)}
                    data-testid="companion-context-more"
                >
                    {t(foot.labelKey, { count: foot.count })}
                </MoltenButton>
            ) : null}
        </>
    );
}

function FilePath({ path, folder }: { path: string; folder: string }) {
    const shown = shownFile({ path } as Parameters<typeof shownFile>[0], folder, getHomeDir());
    return (
        <span className="mt-cctx-path" data-tip={path}>
            {`${shown.dir}${shown.name}`}
        </span>
    );
}

function ReadFiles({ view, folder }: { view: ContextView; folder: string }) {
    const tCount = useTCount();
    return (
        <>
            <CappedList
                items={view.reads ?? []}
                render={(path) => (
                    <li key={path} className="mt-cctx-item" data-testid="companion-context-file">
                        <FilePath path={path} folder={folder} />
                    </li>
                )}
            />
            {view.readsbefore > 0 ? (
                <p className="mt-cctx-list-note" data-testid="companion-context-before">
                    {tCount("companion.context.readsBefore", view.readsbefore)}
                </p>
            ) : null}
        </>
    );
}

function InstructionFiles({ view, folder }: { view: ContextView; folder: string }) {
    const t = useT();
    return (
        <CappedList
            items={view.room.files}
            render={(file, i) => (
                <li key={`${file.name}:${i}`} className="mt-cctx-item" data-testid="companion-context-instruction">
                    <FilePath path={file.name} folder={folder} />
                    <span className="mt-cctx-item-room" data-tip={tokensText(file.tokens, t)}>
                        {percentText(shareOf(file.tokens, view.room), t)}
                    </span>
                </li>
            )}
        />
    );
}

function Parts({
    model,
    view,
    parts,
    onOpen,
}: {
    model: ContextModel;
    view: ContextView;
    parts: ContextPart[];
    onOpen: (path: string) => void;
}) {
    return (
        <CappedList
            items={orderedParts(parts)}
            render={(part) => <PartRow key={partKey(part)} model={model} view={view} part={part} onOpen={onOpen} />}
        />
    );
}

function usePartLine(view: ContextView, part: ContextPart): { text: string; tone?: "soon" | "kept" | "why" } {
    const t = useT();
    const tCount = useTCount();
    const line = partLine(view, part);
    const agent = view.agentname ?? "";
    switch (line.kind) {
        case "goesoff":
        case "comeson":
            return { text: t(`companion.context.part.${line.kind}`), tone: "soon" };
        case "off":
            return { text: t("companion.context.part.off") };
        case "kept":
            return {
                text: t("companion.context.part.kept", { reason: serverText(line.text, line.fallback) }),
                tone: "kept",
            };
        case "noswitch":
            return {
                text: t(`companion.context.noswitch.${line.reason}`, { name: agent, plugin: part.plugin ?? "" }),
                tone: "why",
            };
        case "tools":
            return {
                text:
                    line.used > 0 ? tCount("companion.context.toolsUsed", line.used) : t("companion.context.toolsNone"),
            };
        default:
            return { text: line.text };
    }
}

// A skill or a server: its name, which opens what it is, what is to know of it, its room when it is told, and its switch.
function PartRow({
    model,
    view,
    part,
    onOpen,
}: {
    model: ContextModel;
    view: ContextView;
    part: ContextPart;
    onOpen: (path: string) => void;
}) {
    const t = useT();
    const toolsId = useId();
    const [toolsOpen, setToolsOpen] = useState(false);
    const line = usePartLine(view, part);
    const server = part.kind === "server";
    const tools = part.tools ?? [];
    const opens = server ? tools.length > 0 : !!part.path;
    return (
        <li
            className="mt-cctx-item mt-cctx-item-part"
            data-off={!switchedOn(part) || (part.off && !part.waiting) ? "" : undefined}
            data-testid={`companion-context-${part.kind}`}
            data-part={part.name}
        >
            <span className="mt-cctx-item-text">
                <span className="mt-cctx-item-head">
                    {opens ? (
                        <button
                            type="button"
                            className="mt-cctx-name"
                            data-tip={t(server ? "companion.context.seeTools" : "companion.context.openSkill")}
                            aria-expanded={server ? toolsOpen : undefined}
                            aria-controls={server ? toolsId : undefined}
                            onClick={() => (server ? setToolsOpen(!toolsOpen) : onOpen(part.path))}
                        >
                            {part.name}
                        </button>
                    ) : (
                        <span className="mt-cctx-name">{part.name}</span>
                    )}
                    {part.used && !server ? <Tag>{t("companion.context.part.used")}</Tag> : null}
                </span>
                {line.text ? (
                    <span className="mt-cctx-item-line" data-tone={line.tone} data-tip={line.text}>
                        {line.text}
                    </span>
                ) : null}
            </span>
            {part.tokens != null ? (
                <span className="mt-cctx-item-room" data-testid="companion-context-part-room">
                    {tokensText(part.tokens, t)}
                </span>
            ) : null}
            {hasSwitch(view, part) ? (
                <Switch
                    on={switchedOn(part)}
                    onChange={(on) => fireAndForget(() => model.switchPart(part, !on))}
                    aria-label={part.name}
                    data-testid="companion-context-switch"
                />
            ) : null}
            {server && toolsOpen ? (
                <ul id={toolsId} className="mt-cctx-tools" data-testid="companion-context-tools">
                    {tools.map((tool) => (
                        <li key={tool.name}>
                            <span className="mt-cctx-path" data-tip={tool.name}>
                                {tool.name}
                            </span>
                            {tool.used ? <Tag>{t("companion.context.used")}</Tag> : null}
                        </li>
                    ))}
                </ul>
            ) : null}
        </li>
    );
}

// Why nothing can be turned off for this agent, once, under the two lists.
function WhyNoSwitch({ view }: { view: ContextView }) {
    const t = useT();
    if (!view.noswitch) {
        return null;
    }
    return (
        <p className="mt-cctx-say" data-testid="companion-context-noswitch">
            {t(`companion.context.whynot.${view.noswitch}`, {
                name: view.agentname ?? "",
                reason: serverText(view.noswitchtext, view.noswitchby ?? ""),
            })}
        </p>
    );
}

// The room of each part is the agent's own report, asked by the developer: when it was given, and the button that asks it.
function AskRooms({ model, view, who, now }: { model: ContextModel; view: ContextView; who: string; now?: number }) {
    const t = useT();
    const busy = useAtomValue(model.busyAtom);
    const at = view.room?.at ?? 0;
    const tick = useTick(at > 0 && now == null, AgeTickMs);
    return (
        <div className="mt-cctx-act" data-testid="companion-context-rooms">
            <p>
                {busy === "ask"
                    ? t("companion.context.rooms.busy", { name: who })
                    : at > 0
                      ? t("companion.context.rooms.at", { ago: ago(at, now ?? tick, "compact") })
                      : t("companion.context.rooms.ask", { name: view.agentname ?? who })}
            </p>
            {busy === "ask" ? (
                <DominoLoader />
            ) : (
                <MoltenButton
                    variant="secondary"
                    size="sm"
                    data-tip={t("companion.context.rooms.tip", { name: view.agentname ?? who })}
                    disabled={busy !== ""}
                    onClick={act(() => model.askRooms())}
                    data-testid="companion-context-ask"
                >
                    {t(at > 0 ? "companion.context.rooms.again" : "companion.context.rooms.button")}
                </MoltenButton>
            )}
        </div>
    );
}

// An action whose own button goes away with it: the block takes the keyboard, which would fall on the page.
function act(work: () => Promise<void>): (e: React.MouseEvent<HTMLElement>) => void {
    return (e) => {
        e.currentTarget.closest<HTMLElement>(".mt-cctx")?.focus({ preventScroll: true });
        fireAndForget(work);
    };
}

// The changes the next start will apply, and what can be done with them (AC-5).
function Waiting({ model, view, who }: { model: ContextModel; view: ContextView; who: string }) {
    const t = useT();
    const tCount = useTCount();
    const busy = useAtomValue(model.busyAtom);
    const question = useAtomValue(model.questionAtom);
    if (!(view.waiting > 0) || question?.what === "restart") {
        return null;
    }
    if (busy === "restart") {
        return (
            <Callout tone="warning" plain busy role="status" data-testid="companion-context-restarting">
                {t("companion.context.restarting", { name: who })}
            </Callout>
        );
    }
    return (
        <Callout tone="warning" plain data-testid="companion-context-waiting">
            <div className="mt-cctx-note">
                <p role="status">{tCount("companion.context.waiting", view.waiting, { name: who })}</p>
                <span className="mt-cctx-buttons">
                    {view.running ? (
                        <MoltenButton
                            variant="primary"
                            size="sm"
                            data-tip={t("companion.context.restartTip")}
                            disabled={busy !== ""}
                            onClick={act(() => model.restart())}
                            data-testid="companion-context-restart"
                        >
                            {t("companion.context.restart")}
                        </MoltenButton>
                    ) : null}
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        disabled={busy !== ""}
                        onClick={act(() => model.undo())}
                        data-testid="companion-context-undo"
                    >
                        {t("companion.context.undo")}
                    </MoltenButton>
                </span>
            </div>
        </Callout>
    );
}

// What wavesrv asks before it goes on, or what came of the last action.
function Outcome({ model, who }: { model: ContextModel; who: string }) {
    const t = useT();
    const note = useAtomValue(model.noteAtom);
    const question = useAtomValue(model.questionAtom);
    if (question != null) {
        return (
            <Question
                text={question.text}
                yes={t(question.what === "restart" ? "companion.context.restartAnyway" : "cmdpanel.agent.clearAndSend")}
                no={t("common.cancel")}
                onAnswer={(yes) => fireAndForget(() => model.answer(yes))}
                testId="companion-context-question"
                warns
            />
        );
    }
    if (note == null) {
        return null;
    }
    return (
        <Callout tone={note.tone} plain role="status" data-testid="companion-context-note">
            {note.key ? t(`companion.context.said.${note.key}`, { name: who }) : note.text}
        </Callout>
    );
}

// A question of the block: the suite's inline confirm, flat like the rows around it. Its safe answer takes the keyboard,
// but only from the block or from nowhere: the question can come a moment after the click, and what the developer types
// elsewhere meanwhile stays there.
// warns: what a restart loses, however long it is. Its answers sit under it at every width: beside it they leave the
// sentence a column a few words wide.
function Question({
    text,
    yes,
    no,
    onAnswer,
    testId,
    warns,
}: {
    text: string;
    yes: string;
    no: string;
    onAnswer: (yes: boolean) => void;
    testId: string;
    warns?: boolean;
}) {
    const safe = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        const at = document.activeElement;
        if (at == null || at === document.body || safe.current?.closest(".mt-cctx")?.contains(at)) {
            safe.current?.focus();
        }
    }, []);
    return (
        <InlineConfirm
            tone={warns ? "warning" : "neutral"}
            layout={warns ? "stack" : "row"}
            actionsAlign="start"
            label={text}
            className="mt-cctx-confirm"
            onEscape={() => onAnswer(false)}
            data-testid={testId}
            actions={
                <span className="mt-cctx-buttons">
                    <MoltenButton
                        variant="primary"
                        size="sm"
                        onClick={() => onAnswer(true)}
                        data-testid={`${testId}-yes`}
                    >
                        {yes}
                    </MoltenButton>
                    <MoltenButton
                        ref={safe}
                        variant="secondary"
                        size="sm"
                        onClick={() => onAnswer(false)}
                        data-testid={`${testId}-no`}
                    >
                        {no}
                    </MoltenButton>
                </span>
            }
        >
            {warns ? (
                <p>
                    <OptionNames text={text} />
                </p>
            ) : (
                text
            )}
        </InlineConfirm>
    );
}

// The two ways to make room (AC-6): summarising asks nothing, emptying asks first.
function MakeRoom({ model, view, who }: { model: ContextModel; view: ContextView; who: string }) {
    const t = useT();
    const busy = useAtomValue(model.busyAtom);
    const clearing = useAtomValue(model.clearingAtom);
    const ask = useRef<HTMLButtonElement>(null);
    const asked = useRef(false);
    // The question answered no gives the keyboard back to the button that asked it.
    useEffect(() => {
        if (asked.current && !clearing) {
            ask.current?.focus();
        }
        asked.current = clearing;
    }, [clearing]);
    const commands = agentCommandTable(view.agent) ?? [];
    const can = (action: string) => commands.some((c) => c.action === action);
    if (!can("compact") && !can("clear")) {
        return (
            <p className="mt-cctx-say" data-testid="companion-context-nocommand">
                {t("companion.context.make.none", { name: view.agentname ?? who })}
            </p>
        );
    }
    return (
        <div className="mt-cctx-make">
            <GroupHeader form="label" className="mt-cctx-make-head" title={t("companion.context.make.title")} />
            {can("compact") ? (
                <div className="mt-cctx-act" data-testid="companion-context-compact-row">
                    <p>
                        {busy === "compact"
                            ? t("companion.context.make.compacting", { name: who })
                            : t("companion.context.make.compactText")}
                    </p>
                    {busy === "compact" ? (
                        <DominoLoader />
                    ) : (
                        <MoltenButton
                            variant="secondary"
                            size="sm"
                            disabled={busy !== ""}
                            onClick={act(() => model.compact())}
                            data-testid="companion-context-compact"
                        >
                            {t("companion.context.make.compact")}
                        </MoltenButton>
                    )}
                </div>
            ) : null}
            {!can("clear") ? null : busy === "clear" ? (
                <div className="mt-cctx-act">
                    <p>{t("companion.context.make.clearing", { name: who })}</p>
                    <DominoLoader />
                </div>
            ) : clearing ? (
                <Question
                    text={t("companion.context.make.clearAsk")}
                    yes={t("companion.context.make.clearYes")}
                    no={t("companion.context.make.clearNo")}
                    onAnswer={(yes) => (yes ? fireAndForget(() => model.clear()) : model.askClear(false))}
                    testId="companion-context-clear-ask"
                />
            ) : (
                <div className="mt-cctx-act" data-testid="companion-context-clear-row">
                    <p>{t("companion.context.make.clearText")}</p>
                    <MoltenButton
                        variant="secondary"
                        size="sm"
                        ref={ask}
                        disabled={busy !== ""}
                        onClick={() => model.askClear(true)}
                        data-testid="companion-context-clear"
                    >
                        {t("companion.context.make.clear")}
                    </MoltenButton>
                </div>
            )}
        </div>
    );
}
