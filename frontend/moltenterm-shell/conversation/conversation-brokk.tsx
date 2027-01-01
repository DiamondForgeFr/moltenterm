// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request MoltenTerm sent, told by Brokk (FR-BOSS-005, AC12 to AC14, #2149), after the validated mockup: his small face, his
// name and whether the developer clicked, his sentence, then one last line that follows the request until it is done. The
// rest, with where it comes from and the raw text, is under Details. It is drawn for the messages wavesrv says are requests
// of MoltenTerm's own, never from what a message says. Hidden, he leaves the place to MoltenTerm's own entry
// (conversation-request.tsx), which also draws what another agent asks.

import { cn } from "@/util/util";
import { memo, useId } from "react";
import { BrokkFace } from "../boss/brokk-face";
import { useT } from "../i18n/i18n";
import { useNow } from "../project/use-now";
import { StatusDot, type StatusDotState } from "../suite/labels";
import { LinkMark } from "../suite/link-mark";
import { DominoLoader } from "../suite/suite";
import "./conversation-brokk.css";
import { useConversationEnv, useFold } from "./conversation-env";
import { AgentNumber } from "./conversation-link";
import { bareThing } from "./conversation-links";
import { useConversationLinks } from "./conversation-links-env";
import {
    clickText,
    FoldButton,
    RequestHead,
    RequestMarkView,
    UnfoldedRequest,
    useRequestWords,
} from "./conversation-request";
import { LiveTime } from "./conversation-step";
import {
    brokkSays,
    BrokkStanding,
    brokkStandingOf,
    JustSentMs,
    marksBelow,
    SaidThing,
    standingWords,
    TurnFacts,
} from "./request-brokk";
import { useRequestsEnv } from "./request-context";
import { ConvRequest, RequestMark } from "./request-model";

// A pull request or a ticket: the app's mark, with its state and what it opens when MoltenTerm knows it, and with what the
// record says of it otherwise.
function ThingView({ thing }: { thing: SaidThing }) {
    const t = useT();
    const { onLink } = useConversationEnv();
    const { project } = useConversationLinks();
    const label = t(`conversation.link.${thing.kind}`, { number: String(thing.number) });
    if (bareThing(thing.number, thing.kind, project) != null) {
        return <AgentNumber text={label} number={thing.number} kind={thing.kind} onLink={onLink} />;
    }
    return <LinkMark kind={thing.kind} label={label} tip={thing.title || undefined} data-testid="conversation-link" />;
}

function MarkBelow({ request, mark }: { request: ConvRequest; mark: RequestMark }) {
    const number = /^#(\d{1,9})$/.exec(mark.label ?? "")?.[1];
    if (number == null || mark.kind === "file" || mark.kind === "page") {
        return <RequestMarkView request={request} mark={mark} />;
    }
    const kind = mark.kind === "ticket" ? "ticket" : "pr";
    return <ThingView thing={{ kind, number: Number(number), title: mark.title ?? "" }} />;
}

const Dots: Record<Exclude<BrokkStanding["state"], "running" | "told">, StatusDotState> = {
    sent: "draft",
    done: "ready",
    waiting: "waiting",
    stopped: "draft",
};

function StandingView({ request, standing }: { request: ConvRequest; standing: BrokkStanding }) {
    const words = useRequestWords();
    const { t } = words;
    const now = useNow(standing.state === "sent", JustSentMs / 2);
    if (standing.state === "running") {
        const text = request.to
            ? t("conversation.request.stand.running", { name: request.to })
            : t("conversation.request.stand.runningUnnamed");
        return (
            <div className="mt-conv-req-stand" data-state="running" data-testid="request-standing">
                <DominoLoader />
                <span>
                    <b>{text}</b> <LiveTime since={standing.since} />
                </span>
            </div>
        );
    }
    const { lead, rest } = standingWords(words, request, standing, now - request.at);
    const dot = standing.state === "told" ? (standing.left ? "ready" : "draft") : Dots[standing.state];
    return (
        <div className="mt-conv-req-stand" data-state={standing.state} data-testid="request-standing">
            <StatusDot state={dot} />
            <span>
                <b>{lead}</b>
                {rest !== "" ? ` ${rest}` : null}
            </span>
        </div>
    );
}

// message: the message's own text, which is the raw text of a request wavesrv kept no line of. since: when the agent took it.
export const BrokkMessage = memo(function BrokkMessage({
    request,
    message,
    name,
    since,
    open,
    answered,
    ended,
    cut,
}: {
    request: ConvRequest;
    message: string;
    name: string;
    since: number;
} & TurnFacts) {
    const words = useRequestWords();
    const { t } = words;
    const { stand, ownWords } = useRequestsEnv();
    const detailId = useId();
    const [shown, setShown] = useFold(`request:${request.id}`, false);
    const said = brokkSays(words, request);
    const marks = marksBelow(request, said);
    const standing = brokkStandingOf(request, { open, answered, ended, cut }, stand, since, ownWords);
    return (
        <section
            className="mt-conv-req mt-conv-brokk"
            aria-label={t("conversation.request.brokk.from", { name })}
            data-testid="conversation-request"
            data-kind={request.kind}
            data-brokk=""
        >
            <BrokkFace className="mt-conv-brokk-face" />
            <div className="mt-conv-brokk-body">
                <RequestHead
                    at={request.at}
                    name={name}
                    detail={clickText(words, request, "conversation.request.brokk.click")}
                />
                <p className={cn("mt-conv-req-says", !shown && "mt-conv-req-cut")} data-testid="request-sentence">
                    {said.map((part, index) =>
                        typeof part === "string" ? part : <ThingView key={index} thing={part} />
                    )}
                </p>
                {marks.length > 0 ? (
                    <div className="mt-conv-req-marks">
                        {marks.map((mark, index) => (
                            <MarkBelow key={`${mark.kind}:${mark.n ?? ""}:${index}`} request={request} mark={mark} />
                        ))}
                    </div>
                ) : null}
                <div className="mt-conv-brokk-end">
                    {standing != null ? <StandingView request={request} standing={standing} /> : null}
                    <FoldButton
                        open={shown}
                        onToggle={() => setShown(!shown)}
                        controls={detailId}
                        testId="request-toggle"
                    >
                        {t("conversation.request.brokk.details")}
                    </FoldButton>
                </div>
                {shown ? <UnfoldedRequest id={detailId} request={request} message={message} /> : null}
            </div>
        </section>
    );
});
