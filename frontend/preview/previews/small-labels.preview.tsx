// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The small labels of the suite (#2645) on the surfaces that draw them, with invented data: the state marks of the
// sessions, the agent window and the project's Now card, the count pills of a block's line, the rail's badges, the tags
// of the release surfaces and the callouts of the CI/CD, settings and review surfaces. The layout mirrors the validated
// mockup (mockups/2645). ?theme=light shows the light theme; ?section=dots|counts|badges|tags|callouts shows one family.

import { Bookmark, Bot, Hammer, Pickaxe } from "lucide-react";
import "../../moltenterm-shell/moltenterm-shell.css";
import { ReviewsRailBadges } from "../../moltenterm-shell/reviews/reviews-rail-badge";
import { BlockTag } from "../../moltenterm-shell/settings/settings-scope";
import { StateMark } from "../../moltenterm-shell/state-mark";
import { Callout, CountBadge, type StatusDotState, Tag } from "../../moltenterm-shell/suite/labels";
import { BlockCount, DominoLoader, SectionBlock } from "../../moltenterm-shell/suite/suite";
import { RailBadgeClass } from "../../moltenterm-shell/workspace-icon";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Only = query.get("section");

function Panel({ note, children }: { note: string; children: React.ReactNode }) {
    return (
        <div className="rounded-6 border border-[var(--mt-line-1)] bg-[var(--mt-surface-1)] px-3 py-2.5">
            <div className="mb-1.5 border-l-2 border-dashed border-[var(--mt-line-2)] pl-1.5 text-10 tracking-[0.04em] text-muted uppercase">
                {note}
            </div>
            {children}
        </div>
    );
}

function Row({ children, className }: { children: React.ReactNode; className?: string }) {
    return (
        <div
            className={`flex min-h-6 items-center gap-2 border-t border-[var(--mt-line-1)] text-12 first:border-t-0 ${className ?? ""}`}
        >
            {children}
        </div>
    );
}

function Chip({ mark, name }: { mark: React.ReactNode; name: string }) {
    return (
        <Tag className="max-w-40">
            {mark}
            {name}
        </Tag>
    );
}

function Dots() {
    const sessions: [string, string, StatusDotState][] = [
        ["reviewer · fix/2612-example", "dev-box", "ready"],
        ["lead · feature/815-filter", "atelier-02", "running"],
        ["nightly · develop", "ci-runner", "blocked"],
    ];
    const hosts: [string, StatusDotState, string][] = [
        ["dev-box", "ready", "2 sessions"],
        ["atelier-02", "running", "1 session"],
        ["ci-runner", "blocked", "1 session"],
    ];
    const mcp: [string, string, StatusDotState, string?][] = [
        ["github", "molten · stdio", "ready"],
        ["filesystem", "molten · stdio", "running"],
        ["sentry", "molten · http", "blocked"],
        ["linear", "molten · http", "draft"],
        ["context7", "project · http", "draft"],
        ["playwright", "user · stdio", "waiting", "needs approval"],
        ["figma", "plugin · http", "draft", "off"],
    ];
    const now: [string, StatusDotState | "domino", string, string][] = [
        ["CI on develop", "draft", "not run", "text-muted"],
        ["Gold", "domino", "running, see above", "text-[var(--mt-state-running)]"],
        ["Nightly", "ready", "passed 2 h ago", "text-success"],
        ["Release v1.4.0-3", "blocked", "build failed", "text-danger"],
    ];
    return (
        <div className="flex flex-col gap-2.5" data-testid="small-labels-dots">
            <Panel note="Sessions — connection chip">
                {sessions.map(([what, host, state]) => (
                    <Row key={host}>
                        <span className="min-w-0 grow">{what}</span>
                        <Chip mark={<StateMark kind={state} />} name={host} />
                    </Row>
                ))}
            </Panel>
            <Panel note="Brokk — session rows">
                {hosts.map(([host, state, count]) => (
                    <Row key={host}>
                        <StateMark kind={state} />
                        <span className="text-secondary">{host}</span>
                        <span className="text-muted">· {count}</span>
                    </Row>
                ))}
            </Panel>
            <Panel note="Agent window — MCP and config">
                {mcp.map(([name, where, state, hint]) => (
                    <Row key={name}>
                        <StateMark kind={state} />
                        <span className="font-mono text-11">{name}</span>
                        <span className="grow text-11 text-muted">{where}</span>
                        {hint ? (
                            <span
                                className={`text-11 ${state === "waiting" ? "text-[var(--mt-state-waiting)]" : "text-muted"}`}
                            >
                                {hint}
                            </span>
                        ) : null}
                    </Row>
                ))}
            </Panel>
            <Panel note="Project — Now card">
                {now.map(([name, state, text, tone]) => (
                    <Row key={name}>
                        {state === "domino" ? <DominoLoader /> : <StateMark kind={state} />}
                        <span className="grow">{name}</span>
                        <span className={tone}>{text}</span>
                    </Row>
                ))}
            </Panel>
        </div>
    );
}

function Counts() {
    return (
        <Panel note="Count pill of a block's line">
            <div className="df-tile-room flex flex-col gap-8 pt-6 pb-2">
                <SectionBlock icon={Bookmark} title="Bookmarks" count={<BlockCount>this workspace</BlockCount>}>
                    <div className="h-4" />
                </SectionBlock>
                <SectionBlock
                    icon={Pickaxe}
                    title="In progress"
                    count={
                        <BlockTag>
                            2 <span>· what is running now</span>
                        </BlockTag>
                    }
                >
                    <div className="h-4" />
                </SectionBlock>
                <SectionBlock icon={Bot} title="Agents at work" count={<BlockCount>2</BlockCount>}>
                    <div className="h-4" />
                </SectionBlock>
            </div>
        </Panel>
    );
}

function RailButton({ children, label }: { children: React.ReactNode; label: string }) {
    return (
        <div className="flex flex-col items-center gap-1">
            <div className={`${RailBadgeClass} bg-[color-mix(in_srgb,var(--mt-text-1)_6%,transparent)]`}>
                <i className="fa fa-solid fa-layer-group" />
                {children}
            </div>
            <span className="text-10 text-muted">{label}</span>
        </div>
    );
}

function Badges() {
    return (
        <Panel note="Rail — 36 px, badge 14 px, ring 2 px">
            <div className="flex w-max gap-3.5 rounded-6 bg-[var(--mt-surface-0)] p-2" data-testid="small-labels-rail">
                <RailButton label="waiting">
                    <CountBadge state="waiting" className="top-0.5 right-0.5">
                        3
                    </CountBadge>
                </RailButton>
                <RailButton label="blocked">
                    <CountBadge state="blocked" className="top-0.5 right-0.5">
                        1
                    </CountBadge>
                </RailButton>
                <RailButton label="running">
                    <CountBadge state="running" className="top-0.5 right-0.5">
                        2
                    </CountBadge>
                </RailButton>
                <RailButton label="reviews">
                    <ReviewsRailBadges counts={{ toreview: 2, mergeable: 1, drafts: 4 }} />
                </RailButton>
                <RailButton label="dot">
                    <CountBadge state="blocked" dot className="top-1 right-1.5" />
                </RailButton>
            </div>
        </Panel>
    );
}

function Tags() {
    return (
        <div className="flex flex-col gap-2.5" data-testid="small-labels-tags">
            <Panel note="CI/CD — version registry">
                <Row className="flex-wrap gap-1.5">
                    <span className="font-mono text-13 font-medium">v1.4.0</span>
                    <Tag>release</Tag>
                    <Tag tone="success">latest</Tag>
                    <Tag icon={Hammer}>built macOS</Tag>
                </Row>
                <Row className="flex-wrap gap-1.5">
                    <span className="font-mono text-13 font-medium text-secondary">v1.5.0-1</span>
                    <Tag>candidate</Tag>
                    <Tag tone="warning">draft</Tag>
                </Row>
            </Panel>
            <Panel note="Release setup">
                <Row className="flex-wrap gap-1.5">
                    <Tag tone="success">added</Tag>
                    <Tag tone="warning">changed</Tag>
                    <Tag tone="danger">removed</Tag>
                    <Tag>3 more</Tag>
                </Row>
                <Row className="flex-wrap gap-1.5">
                    <Tag>Detected</Tag>
                    <Tag>npm</Tag>
                    <Tag>prepared</Tag>
                    <Tag tone="accent">recommended</Tag>
                </Row>
                <Row className="flex-wrap gap-1.5">
                    <Tag tone="warning">needs a token</Tag>
                    <Tag tone="success">ready</Tag>
                </Row>
            </Panel>
            <Panel note="Companion — plan usage">
                <Row>
                    <Tag tone="warning">Experimental</Tag>
                    <span className="text-11 text-secondary">From the status line</span>
                </Row>
            </Panel>
        </div>
    );
}

function Callouts() {
    return (
        <div className="flex flex-col gap-2.5" data-testid="small-labels-callouts">
            <Panel note="CI/CD and Reviews — problem, notice">
                <div className="flex flex-col gap-2">
                    <Callout tone="danger">
                        GitHub did not answer: the workflow runs could not be read (HTTP 502).
                    </Callout>
                    <Callout busy>Reading the workflow runs…</Callout>
                    <Callout>No workflow on this repository yet.</Callout>
                </div>
            </Panel>
            <Panel note="Settings — secrets">
                <div className="flex flex-col gap-2">
                    <Callout tone="danger">The system keychain refused the secret.</Callout>
                    <Callout tone="warning">This secret is stored in clear in the project file.</Callout>
                </div>
            </Panel>
            <Panel note="Review publication · Brokk panel — compact">
                <div className="flex flex-col gap-2">
                    <Callout tone="danger" compact>
                        Publishing failed: the pull request was closed meanwhile.
                    </Callout>
                    <Callout tone="danger" compact>
                        Could not end the session: it no longer answers.
                    </Callout>
                </div>
            </Panel>
            <Panel note="Tinted boxes of the release setup">
                <div className="flex flex-col gap-2">
                    <Callout tone="warning">2 steps need a token before they can run.</Callout>
                    <Callout>The release notes are drafted from the merged pull requests.</Callout>
                </div>
            </Panel>
        </div>
    );
}

export function SmallLabelsPreview() {
    const show = (name: string) => Only == null || Only === name;
    return (
        <div className="flex w-[34rem] flex-col gap-4 p-6" data-testid="small-labels-preview">
            {show("dots") ? <Dots /> : null}
            {show("counts") ? <Counts /> : null}
            {show("badges") ? <Badges /> : null}
            {show("tags") ? <Tags /> : null}
            {show("callouts") ? <Callouts /> : null}
        </div>
    );
}
