// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// What the foreman's avatar tells and the panel it opens (FR-BOSS-001 and FR-BOSS-009, #2002, #2003): the rows To handle,
// the count they make, the peek the avatar's tooltip shows, the one cue when the count rises, and the panel, which shows
// only when the developer asks for it and goes back to where the focus was when he hides it.
// Where the avatar sits and when Brokk comes are the hub's (brokk-hub-store.ts). Nothing here takes the focus or opens
// anything by itself: it only listens.

import { getSettingsKeyAtom, globalStore, WOS } from "@/app/store/global";
import { atom, Atom, PrimitiveAtom } from "jotai";
import { selectAtom } from "jotai/utils";
import type { AgentSeenView } from "../agent-state-model";
import { allAgentsAtom, handlingAgentsAtom } from "../agent-state-slices";
import { AgentStates } from "../agent-state-store";
import { ContextScope } from "../contexts/context-scope";
import { orderToHandle } from "../contexts/context-scope-model";
import { I18nModel } from "../i18n/i18n";
import { keepAwakeActive } from "../keepawake-model";
import { KeepAwakeModel } from "../keepawake-store";
import { dropLegacy, readLegacy } from "../legacy-storage";
import { MoltentermNotifications } from "../notifications-store";
import type { ReviewsAnswer } from "../reviews/reviews-model";
import { SharedReadiedAtom, SharedReviewsAnswersAtom } from "../reviews/reviews-state-atoms";
import { DurableSessions } from "../sessions/sessions-store";
import { NothingInView, sameSourcesInView } from "../source-in-view";
import { FocusTarget, focusTargetOf, restoreFocus } from "./boss-card-model";
import {
    EmptyHandled,
    HandledRow,
    HandledRows,
    handledText,
    markRowHandled,
    mergeHandled,
    readHandled,
    sameHandled,
    unmarkRowHandled,
} from "./boss-handled";
import { PendingHandoffs } from "./boss-handoffs";
import { bossName, BossNameSettingKey, bossSettingOn, BossShowSettingKey } from "./boss-name";
import { Badge, BossPeek, makePeek, workingCount, workspaceNamesOf } from "./boss-overview";
import {
    CardMarks,
    cardMarksText,
    EmptyCardMarks,
    memberIdOf,
    memberState,
    readCardMarks,
    stateRank,
} from "./boss-pr-cards";
import { buildToHandle, keptReviewAnswers, peekRowOf, toHandleBadge, ToHandleList } from "./boss-to-handle-model";
import { startUsageReadings, UsageReadingsAtom } from "./boss-usage";
import { PanelId, PanelRequest } from "./brokk-group-model";
import { faceRowKeys } from "./brokk-hub-feed";
import {
    CardsMetaKey,
    clearParked,
    HandledMetaKey,
    HeardMetaKey,
    parkedKeysOf,
    ParkedMetaKey,
    parkedText,
    parkRow,
    readHeard,
    readParked,
} from "./brokk-marks";
import { BrokkMarks } from "./brokk-marks-store";
import type { ArchivePlan } from "./brokk-notes-model";
import { hideSeen, startCardMarks, startSeenRows } from "./brokk-seen";
import { visitSettingsOf } from "./brokk-visit-events";
import { arrivalsAfter, EmptyArrivals, unseenItems } from "./brokk-watch";

// The slice of the document the model listens on, so the rules run against a stand-in in the tests.
// Where earlier versions kept the rows settled or ignored (#2026), read once and dropped (#2391).
export const LegacyHandledKey = "moltenterm:brokk-handled";

export type BossDom = {
    addEventListener: (type: string, listener: (event: any) => void, options?: any) => void;
    removeEventListener: (type: string, listener: (event: any) => void, options?: any) => void;
    activeElement?: any;
    body?: any;
    hasFocus?: () => boolean;
};

export type CloseCardOptions = {
    // The card hid because the developer went somewhere (a session, the full view): the focus is that place's.
    restoreFocus?: boolean;
};

export class BossBubbleModel {
    private static instance: BossBubbleModel = null;

    // Changes when the count rose, to play the one cue again.
    cueAtom = atom(0) as PrimitiveAtom<number>;
    // His panel shows (FR-BOSS-009, AC9).
    cardOpenAtom = atom(false) as PrimitiveAtom<boolean>;
    // The developer pinned it: it stays open whatever the pointer does. A group opened by hovering the title-bar face
    // is not, until he interacts with it, and closes by itself once the pointer has left it (FR-BOSS-009, AC54, #2103).
    cardPinnedAtom = atom(false) as PrimitiveAtom<boolean>;
    // The tab a surface asked the panel to show: the panel reads it when it changes (showPanel).
    tabRequestAtom = atom(null) as PrimitiveAtom<PanelRequest>;
    // The To handle rows set aside with Later, by their key: back at the card's next opening in any page (FR-BOSS-003,
    // FR-BOSS-009 AC106, #2391).
    parkedAtom: Atom<Record<string, boolean>>;
    // Which cards of pull requests are grouped, and what the developer saw of each (FR-BOSS-016): read from the shared
    // marks, so a card seen in one page is seen in every page.
    cardMarksAtom: Atom<CardMarks>;
    // The developer writes to him or his session answers (the field of the group): the title-bar face shows the sign of
    // a conversation then, and not merely because the group is open (FR-BOSS-009, AC17, #2032).
    talkingAtom = atom(false) as PrimitiveAtom<boolean>;
    // The surfaces outside the sidebar that show his animated face (the first launch's scene, FR-ONB-007 B-4, #2304):
    // while there is one, the title-bar face wears his initial, so one Brokk is animated on screen (FR-BOSS-007 AC8).
    faceLentAtom = atom(0) as PrimitiveAtom<number>;
    // Something keeps this computer awake: the cup shows as a small mark on the title-bar face while the group is closed.
    keepAwakeAtom: Atom<boolean>;
    // The rows settled or ignored, for the episode they were in, shared by every page through the client's meta
    // (FR-BOSS-009, AC16, AC106).
    handledAtom = atom(EmptyHandled) as PrimitiveAtom<HandledRows>;
    // The rows an undo gives back, until they are listed again: their return is no arrival (#2210).
    givenBack = new Set<string>();
    // What this window's tab view shows (source-in-view.ts), set by the hub's host: a card whose source is in it is seen
    // (brokk-seen.ts, FR-BOSS-014).
    inViewAtom = atom(NothingInView) as PrimitiveAtom<AgentSeenView>;

    nameAtom: Atom<string>;
    showAtom: Atom<boolean>;
    // The rows the To handle tab shows, and the badge that counts them: the one cue follows the badge, whatever the row.
    // They are every context's in every window (FR-BOSS-013, #2927); the window's own context comes first at the same
    // priority.
    toHandleAtom: Atom<ToHandleList>;
    // Every context's rows before what the developer sees is left out of toHandleAtom: the ones brokk-seen.ts marks.
    rawToHandleAtom: Atom<ToHandleList>;
    badgeAtom: Atom<Badge>;
    // The agents at work: Brokk's face thinks while some do and nothing waits (FR-BOSS-007).
    workingCountAtom: Atom<number>;
    peekAtom: Atom<BossPeek>;

    // Where the focus was when the card opened, and the document it is given back in.
    private cardReturn: FocusTarget = null;
    private dom: BossDom = null;

    private constructor() {
        const marks = BrokkMarks.getInstance();
        // Read anew only when the parked marks change, not for every mark another page writes (his mood, the usage seen):
        // a new object would build the rows To handle again.
        let parkedRaw: unknown = undefined;
        let parked: Record<string, boolean> = {};
        this.parkedAtom = atom((get) => {
            const raw = get(marks.metaAtom)[ParkedMetaKey];
            if (raw !== parkedRaw) {
                parkedRaw = raw;
                const next = parkedKeysOf(readParked(raw));
                const keys = Object.keys(next);
                if (keys.length !== Object.keys(parked).length || keys.some((key) => !parked[key])) {
                    parked = next;
                }
            }
            return parked;
        });
        let cardsRaw: unknown = undefined;
        let cards: CardMarks = EmptyCardMarks;
        this.cardMarksAtom = atom((get) => {
            const raw = get(marks.metaAtom)[CardsMetaKey];
            if (raw !== cardsRaw) {
                cardsRaw = raw;
                cards = readCardMarks(raw, Date.now());
            }
            return cards;
        });
        this.nameAtom = atom((get) => bossName(get(getSettingsKeyAtom(BossNameSettingKey as keyof SettingsType))));
        this.showAtom = atom((get) => bossSettingOn(get(getSettingsKeyAtom(BossShowSettingKey as keyof SettingsType))));
        let answers: Record<string, ReviewsAnswer> = {};
        const answersAtom = atom((get) => {
            answers = keptReviewAnswers(answers, get(SharedReviewsAnswersAtom));
            return answers;
        });
        // In every window he talks about every context (FR-BOSS-013, #2927): the window's context only orders his rows.
        const scope = ContextScope.getInstance();
        this.rawToHandleAtom = atom((get) =>
            buildToHandle({
                states: get(handlingAgentsAtom(AgentStates.getInstance().dataAtom)),
                notifications: get(MoltentermNotifications.getInstance().shownEntriesAtom),
                answers: get(answersAtom),
                readied: get(SharedReadiedAtom),
                sessions: get(DurableSessions.getInstance().dataAtom)?.sessions,
                parked: get(this.parkedAtom),
                handled: get(this.handledAtom),
                handoffs: get(PendingHandoffs.getInstance().dataAtom),
                cards: get(this.cardMarksAtom),
            })
        );
        // A card whose source is in view is seen at once, before its mark is written: it never counts, never cues.
        const unseenRows = atom((get) => hideSeen(get(this.rawToHandleAtom), get(this.inViewAtom)));
        this.toHandleAtom = atom((get) => orderToHandle(get(unseenRows), get(scope.otherContextAtom)));
        this.badgeAtom = selectAtom(
            atom((get) => toHandleBadge(get(this.toHandleAtom))),
            (badge) => badge,
            (a, b) => a.count === b.count && a.tone === b.tone
        );
        this.workingCountAtom = atom((get) => workingCount(get(allAgentsAtom(AgentStates.getInstance().dataAtom))));
        this.keepAwakeAtom = atom((get) => keepAwakeActive(get(KeepAwakeModel.getInstance().stateAtom)));
        this.peekAtom = atom((get) => {
            get(I18nModel.getInstance().localeAtom);
            const states = get(allAgentsAtom(AgentStates.getInstance().dataAtom));
            return makePeek({
                states,
                toHandle: unseenItems(get(this.toHandleAtom)).map(peekRowOf),
                workspaceNames: workspaceNamesOf(states, (id) =>
                    get(WOS.getWaveObjectAtom<Workspace>(WOS.makeORef("workspace", id)))
                ),
                sessions: get(DurableSessions.getInstance().dataAtom)?.sessions ?? [],
                notifications: get(MoltentermNotifications.getInstance().entriesAtom),
                usage: get(UsageReadingsAtom),
                now: Date.now(),
            });
        });
    }

    static getInstance(): BossBubbleModel {
        if (BossBubbleModel.instance == null) {
            BossBubbleModel.instance = new BossBubbleModel();
        }
        return BossBubbleModel.instance;
    }

    // The developer's click (the avatar, the scene) or command (the palette) shows the card; nothing else does. The focus
    // moves into it because he asked, and goes back to returnTo (the element that held it) when the card hides. With Brokk
    // turned off only a gesture on a section (showPanel) opens it: the notifications and the downloads stay reachable.
    // `pinned: false` is the hover of the title-bar face (#2103): the group opens without the focus and unpinned.
    openCard(returnTo?: FocusTarget, options: { force?: boolean; pinned?: boolean } = {}): void {
        if (globalStore.get(this.cardOpenAtom) || (!globalStore.get(this.showAtom) && options.force !== true)) {
            return;
        }
        this.cardReturn = returnTo ?? focusTargetOf(this.dom?.activeElement, this.dom);
        this.heard();
        globalStore.set(this.tabRequestAtom, null);
        globalStore.set(this.cardPinnedAtom, options.pinned !== false);
        globalStore.set(this.cardOpenAtom, true);
    }

    // A surface shows his face elsewhere until the returned function is called, once (FR-ONB-007 B-4).
    lendFace(): () => void {
        globalStore.set(this.faceLentAtom, globalStore.get(this.faceLentAtom) + 1);
        let returned = false;
        return () => {
            if (returned) {
                return;
            }
            returned = true;
            globalStore.set(this.faceLentAtom, Math.max(0, globalStore.get(this.faceLentAtom) - 1));
        };
    }

    // The developer interacted with a group opened by hover: it stays open from now on (FR-BOSS-009, AC54).
    pinCard(): void {
        if (globalStore.get(this.cardOpenAtom) && !globalStore.get(this.cardPinnedAtom)) {
            globalStore.set(this.cardPinnedAtom, true);
        }
    }

    // A tab of the panel, asked by the developer's gesture (a toast's Open, the downloads pill, a notification's View):
    // the panel opens on it, or goes to it when it is open, and is pinned.
    showPanel(tab: PanelId, highlight: string[] = []): void {
        this.openCard(undefined, { force: true });
        this.pinCard();
        this.requestTab(tab, highlight);
    }

    // The same request from a source that has no gesture (a notification that asked for attention): it only shows in a
    // panel the developer opened already, and never opens one.
    showInOpenPanel(tab: PanelId, highlight: string[] = []): void {
        if (globalStore.get(this.cardOpenAtom)) {
            this.requestTab(tab, highlight);
        }
    }

    private requestTab(tab: PanelId, highlight: string[]): void {
        const seq = (globalStore.get(this.tabRequestAtom)?.seq ?? 0) + 1;
        globalStore.set(this.tabRequestAtom, { tab, seq, highlight });
    }

    // The developer opened his group (AC106): what waited is heard and the rows set aside come back, in every page.
    heard(): void {
        const now = Date.now();
        BrokkMarks.getInstance().update({
            [HeardMetaKey]: (raw) => Math.max(readHeard(raw), now),
            [ParkedMetaKey]: (raw) => parkedText(clearParked(readParked(raw), now)),
        });
    }

    // Sets a To handle row aside until the card is next opened, in any page (Later, FR-BOSS-003).
    park(key: string): void {
        const now = Date.now();
        BrokkMarks.getInstance().update({ [ParkedMetaKey]: (raw) => parkedText(parkRow(readParked(raw), key, now)) });
    }

    // The developer settled or ignored this row (FR-BOSS-009, AC16): it stays away while the fact it shows stays what it
    // was. The marks other views wrote meanwhile are kept.
    settleRow(row: HandledRow): void {
        this.settleRows([row]);
    }

    settleRows(rows: HandledRow[]): void {
        if (rows.length === 0) {
            return;
        }
        this.changeHandled((handled, now) => rows.reduce((next, row) => markRowHandled(next, row, now), handled));
    }

    // Gives these rows back, whatever episode they were marked for.
    unsettleRows(rows: HandledRow[]): void {
        if (rows.length === 0) {
            return;
        }
        this.changeHandled((handled, now) => rows.reduce((next, row) => unmarkRowHandled(next, row.key, now), handled));
    }

    // The change is applied to the marks the meta holds, merged with this page's: again to another page's write that
    // comes before this one's echo (brokk-marks-store.ts update), so no page's mark is lost.
    private changeHandled(change: (handled: HandledRows, now: number) => HandledRows): void {
        const now = Date.now();
        const apply = (raw: unknown) =>
            change(mergeHandled(globalStore.get(this.handledAtom), readHandled(raw, now), now), now);
        globalStore.set(this.handledAtom, apply(BrokkMarks.getInstance().value(HandledMetaKey)));
        BrokkMarks.getInstance().update({ [HandledMetaKey]: (raw) => handledText(apply(raw)) });
    }

    // The cards of pull requests follow the rows (brokk-seen.ts startCardMarks): the change is applied to the marks the
    // meta holds, again to another page's write that comes before this one's echo.
    private changeCards(change: (marks: CardMarks, now: number) => CardMarks): void {
        BrokkMarks.getInstance().update({
            [CardsMetaKey]: (raw) => {
                const now = Date.now();
                return cardMarksText(change(readCardMarks(raw, now), now));
            },
        });
    }

    // Earlier versions kept the marks in the page's local storage (#2026): moved to the shared marks once, then dropped.
    private adoptLegacyHandled(): void {
        const raw = readLegacy(LegacyHandledKey);
        if (raw == null) {
            return;
        }
        dropLegacy([LegacyHandledKey]);
        const legacy = readHandled(raw, Date.now());
        if (Object.keys(legacy).length === 0) {
            return;
        }
        this.changeHandled((handled, now) => mergeHandled(handled, legacy, now));
    }

    // Archives cards (#2195): the notifications go to the Archived list and the rows that stand for a fact are marked as
    // handled. The undo gives back exactly what was archived.
    // The undo gives the rows back as the developer left them (#2210): no arrival for the badge's call, and `heard` tells
    // Brokk's hub that the events they bring back are no news. The rows that stand for a fact come back with their mark,
    // at once; a notification's row comes back with the notification.
    archiveRows(plan: ArchivePlan, heard: (keys: string[]) => void = () => {}): () => Promise<void> {
        const undoEntries =
            plan.entryIds.length > 0 ? MoltentermNotifications.getInstance().clear(plan.entryIds) : null;
        this.settleRows(plan.marks);
        const keys = plan.rowKeys ?? [];
        return async () => {
            keys.forEach((key) => this.givenBack.add(key));
            this.unsettleRows(plan.marks);
            heard(keys);
            await undoEntries?.();
        };
    }

    // What this window's tab view shows changed: the very same view is not told again.
    setInView(view: AgentSeenView): void {
        if (!sameSourcesInView(globalStore.get(this.inViewAtom), view)) {
            globalStore.set(this.inViewAtom, view ?? NothingInView);
        }
    }

    // Another page wrote the marks.
    handledChanged(raw: unknown): void {
        const now = Date.now();
        const current = globalStore.get(this.handledAtom);
        const next = mergeHandled(current, readHandled(raw, now), now);
        if (!sameHandled(next, current)) {
            globalStore.set(this.handledAtom, next);
        }
    }

    // Hides the card and leaves the app as it was: the focus goes back unless the developer put it elsewhere meanwhile
    // (a click outside lands first).
    closeCard(options: CloseCardOptions = {}): void {
        if (!globalStore.get(this.cardOpenAtom)) {
            return;
        }
        const target = this.cardReturn;
        const dom = this.dom;
        this.cardReturn = null;
        globalStore.set(this.tabRequestAtom, null);
        globalStore.set(this.cardOpenAtom, false);
        globalStore.set(this.cardPinnedAtom, false);
        if (options.restoreFocus === false || target == null || dom == null) {
            return;
        }
        // The card leaves the page on the next render: look at the focus once it has.
        setTimeout(() => restoreFocus(target, dom), 0);
    }

    // Like a click on the face: a group opened by hover is pinned, never closed (AC55).
    toggleCard(returnTo?: FocusTarget): void {
        if (globalStore.get(this.cardOpenAtom) && !globalStore.get(this.cardPinnedAtom)) {
            this.pinCard();
            return;
        }
        if (globalStore.get(this.cardOpenAtom)) {
            this.closeCard();
            return;
        }
        this.openCard(returnTo);
    }

    // The badge rose: one cue, whatever the row that arrived (an agent, a failing CI, a ready pull request, a question,
    // a hand-off request: FR-BOSS-007, AC3), and only once the first readings are in (a window starting is not news; so
    // is a project's pull requests read for the first time). A row that comes back from Later is no arrival either
    // (brokk-watch.ts arrivalsAfter).
    private watchCount(): () => void {
        const agents = AgentStates.getInstance();
        const handoffs = PendingHandoffs.getInstance();
        let memory = EmptyArrivals;
        const readSetting = (key: string) => globalStore.get(getSettingsKeyAtom(key as keyof SettingsType));
        const check = () => {
            const list = globalStore.get(this.toHandleAtom);
            const members = (list.groups ?? []).flatMap((group) => group.members);
            const step = arrivalsAfter(memory, {
                ready: globalStore.get(agents.loadedAtom) && globalStore.get(handoffs.loadedAtom),
                keys: [...list.items.map((item) => item.key), ...(list.parkedKeys ?? [])],
                unseenKeys: unseenItems(list).map((item) => item.key),
                reviewDirs: Object.keys(globalStore.get(SharedReviewsAnswersAtom) ?? {}),
                cards: list.items
                    .filter((item) => item.card != null)
                    .map((item) => ({
                        key: item.key,
                        news: item.card.members
                            .filter((member) => item.card.news.includes(member.pr?.number ?? 0))
                            .map((member) => ({ id: memberIdOf(member), rank: stateRank(memberState(member)) })),
                    })),
                members: members.map((member) => ({ id: memberIdOf(member), rank: stateRank(memberState(member)) })),
            });
            memory = step.memory;
            // Only a row the face's badge counts calls (#2223): one set to Rien moves nothing.
            const counted = new Set(faceRowKeys(list.items, visitSettingsOf(readSetting)));
            const arrived = step.arrived.filter((key) => !this.givenBack.has(key) && counted.has(key));
            list.items.forEach((item) => this.givenBack.delete(item.key));
            if (arrived.length > 0) {
                globalStore.set(this.cueAtom, (n) => n + 1);
            }
        };
        const stops = [
            globalStore.sub(this.toHandleAtom, check),
            globalStore.sub(agents.loadedAtom, check),
            globalStore.sub(handoffs.loadedAtom, check),
        ];
        check();
        return () => stops.forEach((stop) => stop());
    }

    // Listens while a host is on screen: the count, the hand-off requests that wait (FR-BOSS-005), and the usage readings
    // the tooltip tells.
    attach(dom: BossDom): () => void {
        this.dom = dom;
        const marks = BrokkMarks.getInstance();
        const stopMarks = marks.start();
        this.handledChanged(marks.value(HandledMetaKey));
        this.adoptLegacyHandled();
        const stopShared = globalStore.sub(marks.metaAtom, () =>
            this.handledChanged(globalStore.get(marks.metaAtom)[HandledMetaKey])
        );
        const stopHandoffs = PendingHandoffs.getInstance().start();
        const stopCount = this.watchCount();
        const stopSeen = startSeenRows({
            store: globalStore,
            listAtom: this.rawToHandleAtom,
            viewAtom: this.inViewAtom,
            settle: (rows) => this.settleRows(rows),
        });
        const stopCards = startCardMarks({
            store: globalStore,
            listAtom: this.rawToHandleAtom,
            viewAtom: this.inViewAtom,
            marksAtom: this.cardMarksAtom,
            write: (change) => this.changeCards(change),
        });
        const stopUsage = startUsageReadings();
        return () => {
            stopShared();
            stopMarks();
            stopCount();
            stopSeen();
            stopCards();
            stopHandoffs();
            stopUsage();
            globalStore.set(this.cardOpenAtom, false);
            globalStore.set(this.cardPinnedAtom, false);
            this.cardReturn = null;
            this.dom = null;
        };
    }
}
