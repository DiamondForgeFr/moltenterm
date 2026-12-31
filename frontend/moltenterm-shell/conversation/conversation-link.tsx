// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// A link of the agent's text, drawn (FR-CONV-009, #3172). conversation-links.ts decides its form; this file only draws it: a
// mark for what MoltenTerm opens, the text followed by the site that opens for another site, the text and the real address
// with a warning when they disagree. The mark and the site's name are the view's words, not the agent's: a selection
// leaves them out and holds the text as the agent wrote it (Raw).

import { ArrowUpRight, TriangleAlert } from "lucide-react";
import { ReactNode, useMemo } from "react";
import { type TFunction, useT, useTCount } from "../i18n/i18n";
import { boardStatusText } from "../reviews/reviews-upcoming-model";
import { LinkMark, type LinkMarkState } from "../suite/link-mark";
import { when } from "../time-format";
import { copyText } from "./conversation-copy";
import {
    bareThing,
    decideLink,
    type FileTarget,
    type LinkForm,
    type ProjectThing,
    shownAddress,
    type ThingKind,
} from "./conversation-links";
import { useConversationLinks } from "./conversation-links-env";

type OnLink = (url: string) => void;

function markStateOf(thing: ProjectThing): LinkMarkState {
    return thing.state === "draft" ? "open" : thing.state;
}

function stateTextOf(t: TFunction, thing: ProjectThing): string {
    return thing.state == null ? "" : t(`conversation.link.${thing.kind}State.${thing.state}`);
}

function thingTip(
    t: TFunction,
    tCount: (key: string, count: number) => string,
    thing: ProjectThing,
    stateText: string
): string {
    const merged = thing.state === "merged" && thing.mergedat ? when(thing.mergedat, "day") : "";
    const facts = [
        merged ? t("conversation.link.mergedOn", { date: merged }) : stateText,
        thing.checks > 0 ? tCount("conversation.link.checks", thing.checks) : "",
        thing.status ? boardStatusText(t, thing.status) : "",
    ];
    return [thing.title, facts.filter((fact) => fact).join(" · "), shownAddress(thing.url)]
        .filter((line) => line)
        .map((line) => copyText(line).text)
        .join("\n");
}

const MaxTipAddress = 400;

// A tip taller than the window loses its first lines, where the site is: a very long address loses its end instead.
function tipAddress(url: string): string {
    return url.length > MaxTipAddress ? `${url.slice(0, MaxTipAddress)}…` : url;
}

function fileTip(t: TFunction, target: FileTarget): string {
    const where =
        target.line == null
            ? target.path
            : t("conversation.link.fileLine", { path: target.path, line: String(target.line) });
    return `${where}\n${t("conversation.link.opensFile")}`;
}

// The agent's text beside its mark: nobody sees it, and a selection copies it.
function Raw({ text }: { text: string }) {
    return (
        <span className="mt-conv-md-raw" aria-hidden>
            {text}
        </span>
    );
}

function Address({ address }: { address: string }) {
    return <span className="mt-conv-md-href"> ({address})</span>;
}

function ThingMark({ thing, onLink }: { thing: ProjectThing; onLink: OnLink }) {
    const t = useT();
    const tCount = useTCount();
    const { openThing } = useConversationLinks();
    const stateText = stateTextOf(t, thing);
    const canOpen = openThing != null || onLink != null;
    return (
        <LinkMark
            kind={thing.kind}
            label={t(`conversation.link.${thing.kind}`, { number: String(thing.number) })}
            state={markStateOf(thing)}
            stateLabel={stateText}
            tip={thingTip(t, tCount, thing, stateText)}
            href={thing.url}
            onOpen={canOpen ? (e) => (openThing != null ? openThing(thing, e) : onLink(thing.url)) : undefined}
            data-testid="conversation-link"
        />
    );
}

function FormView({ form, label, shown, onLink }: { form: LinkForm; label: string; shown: ReactNode; onLink: OnLink }) {
    const t = useT();
    const { openFile } = useConversationLinks();
    switch (form.form) {
        case "text":
            return (
                <span className="mt-conv-md-link" data-testid="conversation-link">
                    {shown}
                    {form.address !== "" ? <Address address={form.address} /> : null}
                </span>
            );
        case "thing":
            return (
                <>
                    {copyText(form.before).text}
                    <Raw text={label.slice(form.before.length, label.length - form.after.length)} />
                    <ThingMark thing={form.thing} onLink={onLink} />
                    {copyText(form.after).text}
                </>
            );
        case "file":
            return (
                <>
                    {form.before === "" ? <Raw text={label} /> : form.before}
                    <LinkMark
                        kind={form.folder ? "folder" : "file"}
                        label={form.name}
                        tip={fileTip(t, form.target)}
                        onOpen={openFile != null ? () => openFile(form.target) : undefined}
                        data-testid="conversation-link"
                    />
                </>
            );
        case "page":
            return (
                <>
                    {form.before === "" ? <Raw text={label} /> : copyText(form.before).text}
                    <LinkMark
                        kind="page"
                        label={t("conversation.link.page", { path: form.name })}
                        tip={`${tipAddress(form.url)}\n${t("conversation.link.opensPage")}`}
                        href={form.url}
                        onOpen={onLink != null ? () => onLink(form.url) : undefined}
                        data-testid="conversation-link"
                    />
                </>
            );
    }
    const warning = form.form === "warning" ? form.address : "";
    // A link with no text of its own (an image without one) is its address.
    const blank = form.form === "site" && label.trim() === "";
    const site = form.form === "site" && !blank ? form.site : "";
    const body = (
        <>
            <span className="mt-conv-md-label">{blank ? form.site : shown}</span>
            {site !== "" || warning !== "" ? <span className="mt-conv-md-gap"> </span> : null}
            {site !== "" ? (
                <span className="mt-conv-md-site">
                    {site}
                    <ArrowUpRight aria-hidden />
                </span>
            ) : null}
            {warning !== "" ? (
                <span className="mt-conv-md-warn">
                    <TriangleAlert aria-hidden />
                    <span>{t("conversation.link.really", { address: warning })}</span>
                </span>
            ) : null}
        </>
    );
    if (onLink == null) {
        return (
            <span className="mt-conv-md-link" data-testid="conversation-link" data-tip={tipAddress(form.url)}>
                {body}
            </span>
        );
    }
    return (
        <a
            className="mt-conv-md-link"
            data-clickable=""
            data-testid="conversation-link"
            data-tip={tipAddress(form.url)}
            href={form.url}
            rel="noreferrer noopener"
            onClick={(e) => {
                e.preventDefault();
                onLink(form.url);
            }}
        >
            {body}
        </a>
    );
}

export function AgentLink({
    label,
    href,
    onLink,
    children,
}: {
    // The text of the link, as characters.
    label: string;
    href: string;
    // Opens a web address. Without it no address is a click target.
    onLink?: OnLink;
    children?: ReactNode;
}) {
    const { project } = useConversationLinks();
    const form = useMemo(() => decideLink(label, href, project), [label, href, project]);
    const copy = useMemo(() => copyText(label), [label]);
    // A character nobody sees is drawn as its mark: the text of a link is where it would mislead.
    const shown = copy.hidden > 0 ? copy.text : children;
    return <FormView form={form} label={label} shown={shown} onLink={onLink} />;
}

// A number in the agent's prose: the thing's mark when MoltenTerm knows it, else the text it is.
export function AgentNumber({
    text,
    number,
    kind,
    onLink,
}: {
    text: string;
    number: number;
    kind?: ThingKind;
    onLink?: OnLink;
}) {
    const { project } = useConversationLinks();
    const thing = bareThing(number, kind, project);
    if (thing == null) {
        return <>{text}</>;
    }
    return (
        <>
            <Raw text={text} />
            <ThingMark thing={thing} onLink={onLink} />
        </>
    );
}
