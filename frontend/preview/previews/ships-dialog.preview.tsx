// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the RC ships (FR-REL-011) on an invented project: the dialog the RC's entry and the Release menu open, and the
// version note of that menu. ?scene=all (default) an RC whose milestone holds two open tickets, with every warning and the
// tickets grouped by milestone; ?scene=clean nothing blocks and nothing is to check; ?scene=offline GitHub could not be read:
// the list comes from git alone and says so; ?scene=menu the Release menu of the open RC, with the number's source and the
// commits' suggestion as a note, and the public release waiting for the two open tickets. ?w=N the page's width in px,
// ?theme=light, ?lang=fr.

import { TabRpcClient } from "@/app/store/wshrpcutil";
import { useEffect, useRef, useState } from "react";
import { I18nModel } from "../../moltenterm-shell/i18n/i18n";
import {
    MissionCancelTicketCommand,
    MissionLineShipsCommand,
    MissionMoveTicketsCommand,
    MissionRefreshCommand,
} from "../../moltenterm-shell/mission/mission-client";
import type { MissionSnapshot } from "../../moltenterm-shell/mission/mission-model";
import { ReleaseMenu } from "../../moltenterm-shell/mission/release-menu";
import { ShipsDialog } from "../../moltenterm-shell/project/ships-dialog";
import { MoltenButton } from "../../moltenterm-shell/suite/button";
import { installPreviewRpc } from "../mock/preview-rpc";
import { LineProposal, SettledTickets, shipsReport, type ShipsScene } from "../mock/ships-fixture";

import "../../moltenterm-shell/molten-button.css";
import "../../moltenterm-shell/moltenterm-shell.css";
import "../../moltenterm-shell/suite/button.css";

const Day = 24 * 60 * 60 * 1000;

const query = new URLSearchParams(globalThis.location?.search);
if (query.get("lang")) {
    I18nModel.getInstance().setLanguageSetting(query.get("lang"));
}
if (query.get("theme") === "light") {
    globalThis.document?.documentElement.classList.add("mt-light", "df-light");
}
const Scene = query.get("scene") ?? "all";
const Width = Number(query.get("w")) || 900;

const Dir = "/projects/orbit-notes";
const Now = Date.now();
// A line with nothing to say has a number the commits agree with: no note beside it.
const Proposal =
    Scene === "clean" ? { ...LineProposal, commitssuggest: "", commitslevel: "", understates: false } : LineProposal;
const at = (daysAgo: number) => new Date(Now - daysAgo * Day).toISOString();

const snapshot = {
    dir: Dir,
    git: {
        trunk: "develop",
        release: "main",
        branches: [],
        tags: [
            { name: "v1.1.0", sha: "t11", date: at(40) },
            { name: "v1.2.0-1", sha: "t121", date: at(5) },
        ],
        ahead: [],
        sincepublic: [{ sha: "s1", date: at(3), subject: "feat(#2975): search finds notes by their tags" }],
        tagprefix: "v",
        lastpublic: "v1.1.0",
        remoteurl: "https://github.com/acme/notes",
        versionsdeclared: true,
    },
    nextrelease: {
        public: LineProposal,
        rc: { ...LineProposal, channel: "rc", version: "1.2.0-3", tag: "v1.2.0-3" },
    },
} as unknown as MissionSnapshot;

function installAnswers() {
    installPreviewRpc("preview:ships-dialog");
    const answers: Record<string, (data: any) => unknown> = {
        [MissionLineShipsCommand]: () => shipsReport(Scene === "menu" ? "all" : (Scene as ShipsScene), Now),
        [MissionRefreshCommand]: () => snapshot,
        [MissionMoveTicketsCommand]: (data) => {
            const moved = data?.ticket ? [data.ticket] : [3041, 3047];
            moved.forEach((n: number) => SettledTickets.add(n));
            return { milestone: data?.to ?? "1.3.0", moved };
        },
        [MissionCancelTicketCommand]: (data) => {
            SettledTickets.add(data?.ticket);
            return null;
        },
    };
    TabRpcClient.wshRpcCall = ((command: string, data: any) =>
        Promise.resolve(answers[command]?.(data) ?? null)) as typeof TabRpcClient.wshRpcCall;
}

const Steps = [{ id: "prepare", title: "Prepare", run: "true", phase: "prepare" }] as any[];

function MenuScene() {
    const toggle = useRef<() => void>(null);
    const [list, setList] = useState(false);
    useEffect(() => {
        const timer = setTimeout(() => toggle.current?.(), 50);
        return () => clearTimeout(timer);
    }, []);
    return (
        <div className="flex h-[640px] justify-end p-4">
            <ReleaseMenu
                dir={Dir}
                projectName="orbit-notes"
                session={null}
                rcSteps={Steps}
                publicSteps={Steps}
                milestones={[]}
                onStarted={() => {}}
                onShowRelease={() => {}}
                line={{ version: "1.2.0", name: "rc-1.2.0" }}
                trunk="develop"
                onShowShips={() => setList(true)}
                trigger={(t) => {
                    toggle.current = t.toggle;
                    return (
                        <MoltenButton variant="secondary" type="button" onClick={t.toggle} aria-expanded={t.open}>
                            Release 1.2.0
                        </MoltenButton>
                    );
                }}
            />
            {list ? <ShipsDialog dir={Dir} prefix="v" proposal={LineProposal} onClose={() => setList(false)} /> : null}
        </div>
    );
}

export function ShipsDialogPreview() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        installAnswers();
        I18nModel.getInstance()
            .whenReady()
            .then(() => setReady(true));
    }, []);
    if (!ready) {
        return null;
    }
    return (
        <div
            className="w-full bg-(--block-bg-color) text-foreground"
            style={{ maxWidth: Width }}
            data-testid="ships-dialog-preview"
        >
            {Scene === "menu" ? (
                <MenuScene />
            ) : (
                <ShipsDialog dir={Dir} prefix="v" proposal={Proposal} onClose={() => {}} onChanged={() => {}} />
            )}
        </div>
    );
}
