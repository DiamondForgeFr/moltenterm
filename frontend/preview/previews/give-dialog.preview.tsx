// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The dialog that gives the selected files to an agent, with its real component over invented files and agents
// (FR-FILE-006 AC-13..17, ticket #2899), to look at it without an app instance.
// ?scene=default|crafted|outside|noagent|typed|refused picks what the files and the agents are; ?theme=light, ?lang=fr and
// ?w=<px> (the dialog's own width follows the window) work as in the other previews.
// ?fill=<text> types it into the field, ?pick=<first name> chooses that agent, ?fold=1 opens "What the agent receives"
// and ?send=1 presses Send, as a hand would; ?still=typed|refused|sending draws the state that follows a press from the
// view's own props (a headless still is taken before a press has played); ?frame=<px> shows it in a frame that narrow.
// Nothing is typed and nothing is read: the client below answers from the invented data, as wavesrv would.

import { useAtomValue } from "jotai";
import { createStore } from "jotai/vanilla";
import * as React from "react";
import type { AgentStateInfo } from "../../moltenterm-shell/agent-state-model";
import type { FileConfineScope } from "../../moltenterm-shell/file-confine/file-confine";
import type { GiveClient } from "../../moltenterm-shell/file-select/give-client";
import { GiveDialog, GiveDialogView } from "../../moltenterm-shell/file-select/give-dialog";
import { GiveHostModel } from "../../moltenterm-shell/file-select/give-host-model";
import {
    composeMessage,
    giveAgentRows,
    messageLength,
    visibleMessage,
    type GiveCheck,
    type GiveRequest,
    type GiveResponse,
} from "../../moltenterm-shell/file-select/give-model";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import "../../moltenterm-shell/suite/button.css";

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}

const Scene = query.get("scene") ?? "default";
const Root = "/home/sam/atlas";
const Docs = `${Root}/docs`;
const Home = "/home/sam";

function agent(blockid: string, firstname: string, state: AgentStateInfo["state"]): AgentStateInfo {
    return { blockid, firstname, agent: "claude", agentname: "Claude Code", state, version: 1 };
}

const Agents: AgentStateInfo[] =
    Scene === "noagent"
        ? []
        : [
              agent("agent-albane", "Albane", "idle"),
              agent("agent-hector", "Hector", "working"),
              agent("agent-ondine", "Ondine", "waiting"),
              agent("agent-gaspard", "Gaspard", "error"),
          ];

function pathsOf(scene: string): string[] {
    const base = [`${Docs}/api-notes.md`, `${Docs}/architecture.md`, `${Docs}/changelog.md`];
    if (scene === "crafted") {
        return [
            ...base,
            `${Docs}/notes\u001b[2K.md`,
            `${Docs}/invoice\u202efdp.exe`,
            `${Docs}/ta\u{e0067}g.md`,
            `${Docs}/assets/`,
        ];
    }
    if (scene === "outside") {
        return [...base, `${Home}/shared/brief.md`, `${Home}/shared/plan.md`];
    }
    return base;
}

const Paths = pathsOf(Scene);
// eslint-disable-next-line no-control-regex
const ControlChars = /[\u0000-\u001f\u007f-\u009f]/;
const TagChars = /[\u{e0000}-\u{e007f}]/u;

function statusOfAgent(info: AgentStateInfo): GiveCheck["agents"][number]["status"] {
    if (info.state === "working") {
        return "working";
    }
    if (info.state === "waiting") {
        return "waiting";
    }
    if (info.state === "error") {
        return "error";
    }
    return "ready";
}

const Client: GiveClient = {
    check: async (req) =>
        ({
            files: req.paths.map((path) => {
                const status = ControlChars.test(path) ? "control" : TagChars.test(path) ? "hidden" : "ok";
                return { path, text: status === "ok" ? path : "", status, outside: !path.startsWith(`${Root}/`) };
            }),
            agents: Agents.map((info) => ({
                blockid: info.blockid,
                status: statusOfAgent(info),
                agent: info.agent,
                started: 1,
            })),
            limit: 4000,
        }) as GiveCheck,
    give: async (_req: GiveRequest): Promise<GiveResponse> => {
        if (Scene === "refused") {
            return {
                result: "refused",
                message: "Hector is working: wait for its turn to end.",
                messagetext: { code: "termupdate.line.working", vars: { agent: "Hector" } },
            };
        }
        if (Scene === "typed") {
            return {
                result: "sent",
                message: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
                messagetext: { code: "termupdate.line.typeddraft", vars: { agent: "Albane" } },
            };
        }
        return { result: "sent", submitted: true, message: "Sent to Albane." };
    },
};

function byTestId(id: string): HTMLElement {
    return document.querySelector(`[data-testid="${id}"]`) as HTMLElement;
}

// Plays the hand once the dialog is up: each step waits for the element it acts on, so the check's answer is in first.
function useScriptedHand(round: number, on: boolean) {
    React.useEffect(() => {
        if (!on) {
            return;
        }
        const fill = query.get("fill");
        const pick = query.get("pick");
        const steps: Array<() => boolean> = [];
        if (fill != null) {
            steps.push(() => {
                const field = byTestId("give-instruction") as HTMLTextAreaElement;
                if (field == null) {
                    return false;
                }
                const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
                setter.call(field, fill);
                field.dispatchEvent(new Event("input", { bubbles: true }));
                return true;
            });
        }
        if (pick != null) {
            steps.push(() => {
                const radio = Agents.find((info) => info.firstname === pick);
                const input = byTestId(`give-agent-${radio?.blockid}`)?.querySelector("input");
                if (input == null || input.disabled) {
                    return false;
                }
                input.click();
                return true;
            });
        }
        if (query.get("fold") === "1") {
            steps.push(() => {
                const fold = byTestId("give-fold");
                if (fold == null) {
                    return false;
                }
                fold.click();
                return true;
            });
        }
        if (query.get("send") === "1") {
            steps.push(() => {
                const send = byTestId("give-send") as HTMLButtonElement;
                if (send == null || send.disabled) {
                    return false;
                }
                send.click();
                return true;
            });
        }
        let live = true;
        const play = () => {
            if (!live || steps.length === 0) {
                return;
            }
            if (steps[0]()) {
                steps.shift();
            }
            requestAnimationFrame(play);
        };
        requestAnimationFrame(play);
        return () => {
            live = false;
        };
    }, [round, on]);
}

// ?frame=<px> shows the page in a frame of that width, whose own viewport is that narrow: a dialog sizes itself from the
// viewport, which a window cannot be made as narrow as.
function FramedPreview({ width }: { width: number }) {
    const inner = new URL(globalThis.location.href);
    inner.searchParams.delete("frame");
    return <iframe title="give dialog" src={inner.toString()} width={width} height={900} style={{ border: 0 }} />;
}

// A state that follows a press of Send, drawn from the pure view with its props fixed: a headless still is taken before
// the hand above has played, so a state that needs the press is shown from its props instead.
function StillView({ kind }: { kind: string }) {
    const instruction = "Compare these docs";
    const rows = giveAgentRows(Agents, {
        files: [],
        limit: 4000,
        agents: Agents.map((info) => ({ blockid: info.blockid, status: statusOfAgent(info) })),
    });
    const texts = Paths.map((path) => path);
    return (
        <GiveDialogView
            count={Paths.length}
            files={Paths.map((path) => ({ path, status: "ok" as const }))}
            home={Home}
            remote={false}
            instruction={instruction}
            rows={rows}
            chosenId="agent-albane"
            scope={null}
            outside={0}
            checkFailed={false}
            blocked={null}
            length={messageLength(composeMessage(instruction, texts))}
            limit={4000}
            preview={visibleMessage(composeMessage(instruction, texts))}
            open={false}
            sending={kind === "sending"}
            refusal={kind === "refused" ? { text: "Hector is working: wait for its turn to end." } : null}
            typed={
                kind === "typed"
                    ? {
                          text: "Typed in Albane's prompt without Enter: you may have an unsent message there.",
                          name: "Albane",
                      }
                    : null
            }
            onInstruction={() => {}}
            onChoose={() => {}}
            onToggle={() => {}}
            onSend={() => {}}
            onClose={() => {}}
        />
    );
}

// The panel's give model over the invented client, in a store of its own: it holds the draft the dialog draws and says,
// once the dialog is closed, what the panel's bar would show.
function LiveDialog({ scope, onClosed }: { scope: FileConfineScope; onClosed: (label: string) => void }) {
    const store = React.useMemo(() => createStore(), []);
    const model = React.useMemo(
        () => new GiveHostModel("preview-panel", { store, loadClient: async () => Client }),
        [store]
    );
    const draft = useAtomValue(model.draftAtom, { store });
    React.useEffect(() => {
        void model.open(Paths, "").then((done) => onClosed(done ? done.done : ""));
    }, [model]);
    if (draft == null) {
        return null;
    }
    return <GiveDialog model={model} draft={draft} scope={scope} agents={Agents} home={Home} client={Client} />;
}

export default function GiveDialogPreview() {
    const [closed, setClosed] = React.useState<string>(null);
    const [round, setRound] = React.useState(0);
    const scope = Scene === "outside" ? { root: Root, name: "atlas", level: "project" as const } : null;
    const frame = Number(query.get("frame")) || 0;
    const still = query.get("still");
    useScriptedHand(round, frame === 0 && still == null);

    if (frame > 0) {
        return <FramedPreview width={frame} />;
    }
    if (still != null) {
        return <StillView kind={still} />;
    }
    return (
        <div className="flex w-full flex-col items-start gap-3 px-6 py-6">
            <div className="font-mono text-xs text-muted">
                give dialog over invented files and agents (scene: {Scene}). Type an instruction and pick Albane.
            </div>
            {closed != null ? (
                <div className="flex items-center gap-3">
                    <span data-testid="preview-closed" className="text-12 text-secondary">
                        {closed === "" ? "closed without giving" : closed}
                    </span>
                    <MoltenButton
                        variant="secondary"
                        onClick={() => {
                            setClosed(null);
                            setRound((n) => n + 1);
                        }}
                    >
                        Open again
                    </MoltenButton>
                </div>
            ) : (
                <LiveDialog key={round} scope={scope} onClosed={setClosed} />
            )}
        </div>
    );
}
