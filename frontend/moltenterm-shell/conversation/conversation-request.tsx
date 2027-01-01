// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A request the developer did not type (FR-CONV-007, #3166), after the validated mockup of #3159: a calm entry on the left,
// between two thin lines, that says who asks, what, with what, and where it stands. "See the request" unfolds the whole of it
// in place, the raw text at the end. It is drawn for the messages wavesrv says are requests (request-context.tsx), never from
// what a message says, and it gives nothing but the drawing: no control of it reaches the agent.

import { MoltentermMarkPath, MoltentermMarkViewBox } from "@/util/moltenterm-identity";
import { cn } from "@/util/util";
import { ChevronRight, GitPullRequest, Globe, Image, ShieldCheck, SquareTerminal, Ticket } from "lucide-react";
import { lazy, memo, type ReactNode, Suspense, useId, useMemo } from "react";
import { imageSource } from "../companion/companion-tips-model";
import { useLocale, useT, useTCount } from "../i18n/i18n";
import { useNow } from "../project/use-now";
import { hasProviderMark, ProviderMark } from "../provider-marks/provider-mark";
import { StatusDot } from "../suite/labels";
import { DominoLoader } from "../suite/suite";
import { InteractiveTip, useInteractiveTip } from "../suite/tips";
import { ago, when } from "../time-format";
import { useFold } from "./conversation-env";
import "./conversation-request.css";
import { LiveTime } from "./conversation-step";
import { useRequestPicture, useRequestsEnv } from "./request-context";
import { ConvRequest, requestKindOf, RequestMark, Standing, standingOf } from "./request-model";
import { markTip, requestSentence, RequestWords, senderDetail } from "./request-text";

const RequestDetail = lazy(() => import("./conversation-request-detail").then((m) => ({ default: m.RequestDetail })));

const LogoPx = 15;
// The age says minutes, so it is looked at twice a minute.
const AgeEveryMs = 30_000;

export function useRequestWords(): RequestWords {
    const t = useT();
    const tCount = useTCount();
    return useMemo(() => ({ t, tCount }), [t, tCount]);
}

function SenderLogo({ request }: { request: ConvRequest }) {
    if (request.from == null) {
        return (
            <svg className="mt-conv-req-logo" viewBox={MoltentermMarkViewBox} aria-hidden data-testid="request-logo">
                <path d={MoltentermMarkPath} />
            </svg>
        );
    }
    const agent = request.from.agent;
    if (!hasProviderMark(agent)) {
        return <SquareTerminal className="mt-conv-req-logo" aria-hidden />;
    }
    return <ProviderMark agent={agent} slot={LogoPx} className="mt-conv-req-logo" />;
}

export function senderName(words: RequestWords, request: ConvRequest): string {
    if (request.from == null) {
        return "MoltenTerm";
    }
    return request.from.name || request.from.agentname || words.t("conversation.request.someAgent");
}

// Whether a click asked for a request of MoltenTerm's own. Nobody knows it of a line no caller described.
export function clickText({ t }: RequestWords, request: ConvRequest, onClick: string): string {
    if (requestKindOf(request) === "plain") {
        return "";
    }
    return t(request.click ? onClick : "conversation.request.noClick");
}

// Who asks, how, and how long ago.
export function RequestHead({
    at,
    name,
    detail,
    logo,
}: {
    at: number;
    name: string;
    detail: string;
    logo?: ReactNode;
}) {
    const locale = useLocale();
    const now = useNow(true, AgeEveryMs);
    return (
        <div className="mt-conv-req-head">
            {logo}
            <b>{name}</b>
            <span className="mt-conv-req-how">{detail}</span>
            <time className="mt-conv-req-age" data-tip={when(at, "full", { locale })}>
                {ago(at, now, "compact", locale)}
            </time>
        </div>
    );
}

function PictureMark({ request, mark }: { request: ConvRequest; mark: RequestMark }) {
    const t = useT();
    const { enlarge } = useRequestsEnv();
    const image = useRequestPicture(request.id, mark.n, !request.gone);
    const tip = useInteractiveTip({ placement: "bottom-start" });
    const comment = mark.title ?? "";
    if (image === null || enlarge == null) {
        return (
            <span className="mt-conv-req-mark" data-kind="count" data-tip={comment || undefined}>
                <Image aria-hidden />
                <span className="mt-conv-req-n">{mark.n}</span>
                {comment !== "" ? <span className="sr-only">{comment}</span> : null}
            </span>
        );
    }
    const open = () => {
        tip.floating.context.onOpenChange(false);
        enlarge({ id: request.id, n: mark.n, comment });
    };
    return (
        <>
            <button
                type="button"
                ref={tip.setReference}
                className="mt-conv-req-mark"
                data-kind="image"
                aria-label={t("conversation.request.picture.open", { n: mark.n })}
                data-testid="request-picture"
                {...tip.getReferenceProps({ onClick: open })}
            >
                {image == null ? (
                    <span className="mt-conv-req-thumb" />
                ) : (
                    <img className="mt-conv-req-thumb" src={imageSource(image)} alt="" draggable={false} />
                )}
                <span className="mt-conv-req-n">{mark.n}</span>
            </button>
            <InteractiveTip tip={tip} testId="request-picture-tip">
                <div className="mt-conv-req-peek">
                    {image == null ? null : <img src={imageSource(image)} alt="" />}
                    {comment !== "" ? <p>{comment}</p> : null}
                </div>
            </InteractiveTip>
        </>
    );
}

const MarkIcons: Record<string, typeof Globe> = {
    page: Globe,
    pr: GitPullRequest,
    ticket: Ticket,
    security: ShieldCheck,
};

export function RequestMarkView({ request, mark }: { request: ConvRequest; mark: RequestMark }) {
    const words = useRequestWords();
    if (mark.kind === "image") {
        return <PictureMark request={request} mark={mark} />;
    }
    const tip = markTip(words, mark, request.kind);
    if (mark.kind === "file") {
        return (
            <span className="mt-conv-req-mark" data-kind="file" data-tip={tip || undefined}>
                <span className="mt-conv-req-label">@{mark.label}</span>
                {tip !== "" ? <span className="sr-only">{tip}</span> : null}
            </span>
        );
    }
    const Icon = MarkIcons[mark.kind];
    return (
        <span className="mt-conv-req-mark" data-kind={mark.kind} data-tip={tip || undefined}>
            {Icon != null ? <Icon aria-hidden /> : null}
            <span className="mt-conv-req-label">{mark.label}</span>
            {tip !== "" ? <span className="sr-only">{tip}</span> : null}
        </span>
    );
}

export function FoldButton({
    open,
    onToggle,
    controls,
    testId,
    children,
}: {
    open: boolean;
    onToggle: () => void;
    controls: string;
    testId: string;
    children: React.ReactNode;
}) {
    return (
        <button
            type="button"
            className="mt-conv-req-fold"
            aria-expanded={open}
            aria-controls={open ? controls : undefined}
            onClick={onToggle}
            data-testid={testId}
        >
            {children}
            <ChevronRight aria-hidden />
        </button>
    );
}

function StandingLine({ standing, to }: { standing: Standing; to: string }) {
    const t = useT();
    if (standing == null) {
        return null;
    }
    if (standing.state === "running") {
        return (
            <div className="mt-conv-req-stand" data-state="running" data-testid="request-standing">
                <DominoLoader />
                <span>
                    <b>
                        {to
                            ? t("conversation.request.stand.running", { name: to })
                            : t("conversation.request.stand.runningUnnamed")}
                    </b>{" "}
                    <LiveTime since={standing.since} />
                </span>
            </div>
        );
    }
    const done = standing.state === "done";
    return (
        <div className="mt-conv-req-stand" data-state={standing.state} data-testid="request-standing">
            <StatusDot state={done ? "ready" : "waiting"} />
            <span>
                <b>{t(done ? "conversation.request.stand.done" : "conversation.request.stand.waiting")}</b>
                {standing.text !== "" ? ` ${standing.text}` : null}
            </span>
        </div>
    );
}

export function UnfoldedRequest({ id, request, message }: { id: string; request: ConvRequest; message: string }) {
    const t = useT();
    return (
        <div className="mt-conv-req-detail" id={id} data-testid="request-detail">
            <Suspense fallback={<DominoLoader label={t("conversation.request.loading")} />}>
                <RequestDetail request={request} message={message} />
            </Suspense>
        </div>
    );
}

// One request. message: the message's own text, which is the raw text of a request wavesrv kept no line of. open: the turn
// goes on. since: when the agent took the message.
export const RequestEntry = memo(function RequestEntry({
    request,
    message,
    open,
    since,
}: {
    request: ConvRequest;
    message: string;
    open: boolean;
    since: number;
}) {
    const words = useRequestWords();
    const { t } = words;
    const { stand, ownWords } = useRequestsEnv();
    const detailId = useId();
    const [shown, setShown] = useFold(`request:${request.id}`, false);
    const name = senderName(words, request);
    const marks = request.marks ?? [];
    return (
        <section
            className="mt-conv-req"
            aria-label={t("conversation.request.from", { name })}
            data-testid="conversation-request"
            data-kind={request.kind}
        >
            <RequestHead
                at={request.at}
                name={name}
                detail={
                    request.from != null
                        ? senderDetail(request)
                        : clickText(words, request, "conversation.request.click")
                }
                logo={<SenderLogo request={request} />}
            />
            <p className={cn("mt-conv-req-says", !shown && "mt-conv-req-cut")} data-testid="request-sentence">
                {requestSentence(words, request)}
            </p>
            <div className="mt-conv-req-marks">
                {marks.map((mark, index) => (
                    <RequestMarkView key={`${mark.kind}:${mark.n ?? ""}:${index}`} request={request} mark={mark} />
                ))}
                {request.reply ? <span>{t("conversation.request.reply")}</span> : null}
                <FoldButton open={shown} onToggle={() => setShown(!shown)} controls={detailId} testId="request-toggle">
                    {t("conversation.request.show")}
                </FoldButton>
            </div>
            {shown ? <UnfoldedRequest id={detailId} request={request} message={message} /> : null}
            <StandingLine standing={standingOf(request, open, stand, since, ownWords)} to={request.to ?? ""} />
        </section>
    );
});
