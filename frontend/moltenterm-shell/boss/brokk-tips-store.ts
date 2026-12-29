// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The window's side of Brokk's tips (FR-BOSS-015, #2941, rules in brokk-tips.ts): the memory of what he told, kept in the
// client's meta where every window of this computer reads it (brokk-marks-store.ts), the setting that turns the tips off,
// and the facts that decide whether a tip may show itself now, read at the moment they are needed.
//
// It is part of the avatar's up-front JavaScript: it imports nothing of the portrait.

import { getSettingsKeyAtom, globalStore } from "@/app/store/global";
import { RpcApi } from "@/app/store/wshclientapi";
import { TabRpcClient } from "@/app/store/wshrpcutil";
import { fireAndForget } from "@/util/util";
import { atom, Atom, PrimitiveAtom } from "jotai";
import type { QueueQuestion } from "../agent-queue/queue-model";
import { QueueManager } from "../agent-queue/queue-store";
import { bossSettingOn, BossTipsSettingKey } from "./boss-name";
import { BossBubbleModel } from "./boss-store";
import { BrokkColleagueModel } from "./brokk-colleague-store";
import { BrokkExpressionsModel } from "./brokk-expressions";
import { BrokkHubModel, brokkOverlayOpen } from "./brokk-hub-store";
import { TipsMetaKey } from "./brokk-marks";
import { BrokkMarks, pageWrites } from "./brokk-marks-store";
import { inQuietHours } from "./brokk-mood";
import { afterAsked, afterTipSeen, decodeTips, encodeTips, TipEntry, TipFacts, TipMemory } from "./brokk-tips";

// What a surface knows that the store cannot read on its own: whether this avatar can be seen, and what its hooks hold.
export type TipSurfaceFacts = { visible: boolean; sceneUp: boolean; cue: boolean; helloUp: boolean };

export type TipsDeps = {
    now: () => number;
    // The page is the one in front.
    front: () => boolean;
    overlay: () => boolean;
    on: () => boolean;
    quiet: (now: number) => boolean;
    groupOpen: () => boolean;
    talking: () => boolean;
    helloWaiting: () => boolean;
    lastKeyAt: () => number;
    lastInputAt: () => number;
    // What the queue needs him to answer (agent-queue/queue-store.ts), or null.
    queue: () => QueueQuestion;
    turnOff: () => void;
};

const LiveDeps: TipsDeps = {
    now: () => Date.now(),
    front: () => pageWrites(),
    overlay: () => brokkOverlayOpen(),
    on: () => globalStore.get(BrokkTipsModel.getInstance().onAtom),
    quiet: (now) => inQuietHours(globalStore.get(BrokkHubModel.getInstance().settingsAtom).quiet, now),
    groupOpen: () => globalStore.get(BossBubbleModel.getInstance().cardOpenAtom),
    talking: () => globalStore.get(BossBubbleModel.getInstance().talkingAtom),
    helloWaiting: () =>
        globalStore
            .get(BrokkColleagueModel.getInstance().momentsAtom)
            .some((moment) => moment.kind === "hello" && moment.shownAt == null),
    lastKeyAt: () => globalStore.get(BrokkExpressionsModel.getInstance().lastKeyAtAtom),
    lastInputAt: () => BrokkExpressionsModel.getInstance().lastInputAt,
    queue: () => globalStore.get(QueueManager.getInstance().questionAtom),
    turnOff: () => {
        fireAndForget(() => RpcApi.SetConfigCommand(TabRpcClient, { [BossTipsSettingKey]: false } as SettingsType));
    },
};

export class BrokkTipsModel {
    private static instance: BrokkTipsModel = null;

    // A tip is up, or has not finished leaving: the collapsed sidebar's strip stays out for it (brokk-edge-model.ts).
    upAtom = atom(false) as PrimitiveAtom<boolean>;
    // boss:tips: on unless the developer turned the tips off.
    onAtom: Atom<boolean>;

    deps: TipsDeps = LiveDeps;

    private constructor() {
        this.onAtom = atom((get) => bossSettingOn(get(getSettingsKeyAtom(BossTipsSettingKey as keyof SettingsType))));
    }

    static getInstance(): BrokkTipsModel {
        if (BrokkTipsModel.instance == null) {
            BrokkTipsModel.instance = new BrokkTipsModel();
        }
        return BrokkTipsModel.instance;
    }

    static resetInstance(): void {
        BrokkTipsModel.instance = null;
    }

    // Tests give the facts of their own.
    useDeps(deps: Partial<TipsDeps>): void {
        this.deps = { ...LiveDeps, ...deps };
        globalStore.set(this.upAtom, false);
    }

    setUp(up: boolean): void {
        if (globalStore.get(this.upAtom) !== up) {
            globalStore.set(this.upAtom, up);
        }
    }

    memory(): TipMemory {
        return decodeTips(BrokkMarks.getInstance().value(TipsMetaKey));
    }

    // The tip was seen: written as a change of what the meta holds, so that two windows never lose each other's write.
    noteSeen(entry: TipEntry, now: number): void {
        BrokkMarks.getInstance().update({
            [TipsMetaKey]: (raw) => encodeTips(afterTipSeen(decodeTips(raw), entry.id, now)),
        });
    }

    // The question about the queue was put to the developer (answered or closed): it is never put again.
    noteAsked(question: QueueQuestion, now: number): void {
        BrokkMarks.getInstance().update({
            [TipsMetaKey]: (raw) => encodeTips(afterAsked(decodeTips(raw), question.ask, now)),
        });
    }

    turnOff(): void {
        this.deps.turnOff();
    }

    facts(surface: TipSurfaceFacts): TipFacts {
        const now = this.deps.now();
        return {
            now,
            on: this.deps.on(),
            visible: surface.visible,
            front: this.deps.front(),
            quiet: this.deps.quiet(now),
            overlay: this.deps.overlay(),
            groupOpen: this.deps.groupOpen(),
            sceneUp: surface.sceneUp,
            cue: surface.cue,
            helloWaiting: this.deps.helloWaiting(),
            helloUp: surface.helloUp,
            talking: this.deps.talking(),
            lastKeyAt: this.deps.lastKeyAt(),
            lastInputAt: this.deps.lastInputAt(),
            queue: this.deps.queue(),
        };
    }
}
