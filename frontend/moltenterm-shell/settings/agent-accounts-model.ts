// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// The accounts of the coding agents as the windows show them (FR-ACCT-001 to FR-ACCT-014, #2688): the wire of wavesrv's
// route "molten:agentaccounts" (pkg/molten/agentaccounts/wire.go, typed here by hand) and the rules every surface shares,
// apart from any component: the grouping of Settings, the agents that show a choice (two accounts at least), what "like
// the context" resolves to, the text of an account, and the account a pane's header names. The Go twin is
// pkg/molten/agentaccounts.

import type { TFunction } from "../i18n/i18n";
import { AccountColors } from "../suite/account-palette";

// The length of an account's label, in characters. must match MinLabelRunes and MaxLabelRunes in
// pkg/molten/agentaccounts/identity.go
export const MinLabelChars = 1;
export const MaxLabelChars = 3;

// must match pkg/molten/agentaccounts/wire.go and catalog.go
export const AgentAccountsRoute = "molten:agentaccounts";
export const AccountsListCommand = "agentaccountslist";
export const AccountAddCommand = "agentaccountadd";
export const AccountRenameCommand = "agentaccountrename";
export const AccountRemoveCommand = "agentaccountremove";
export const AccountBindCommand = "agentaccountbind";
export const AccountResolveCommand = "agentaccountresolve";
export const AccountSignInCommand = "agentaccountsignin";
export const AccountSignInDoneCommand = "agentaccountsignindone";
export const AccountSignInCancelCommand = "agentaccountsignincancel";
export const AccountTerminalCommand = "agentaccountterminal";
export const AccountReopenCommand = "agentaccountreopen";
export const AccountPaneCommand = "agentaccountpane";
export const AccountIdentityCommand = "agentaccountidentity";

// The setting that holds the list, the metas that bind it, and the two words the wire uses for "the agent's own folder"
// and "back to like the parent".
export const AccountsSettingKey = "agent:accounts";
export const WorkspaceAccountsMetaKey = "molten:accounts";
export const BlockAccountMetaKey = "molten:account";
export const StartAccountsMetaKey = "molten:startaccounts";
export const AccountDefault = "default";
export const ReplaceInherit = "inherit";
// An agent with fewer accounts than this runs as it always did: nothing shows.
export const MinAccounts = 2;

export type AccountState = "signedin" | "notsignedin" | "missingfolder" | "unknown" | "checking";
export type AccountProblem = "insideproject" | "notafolder" | "notowned" | "otherscanwrite" | "otherscanread";
export type IgnoredCode =
    | "unknownagent"
    | "badid"
    | "duplicateid"
    | "badname"
    | "duplicatename"
    | "badfolder"
    | "defaultfolder"
    | "duplicatefolder"
    | "insideproject"
    | "toomany";

export type AccountRef = { id: string; name?: string };
export type AccountUsedBy = { workspaces?: AccountRef[]; contexts?: AccountRef[] };

export type AccountAgent = {
    id: string;
    name: string;
    var: string;
    defaultfolder: string;
    accounts: number;
    active: boolean;
};

export type AccountInfo = {
    id: string;
    agent: string;
    agentname: string;
    name: string;
    // "" for the agent's default folder.
    folder: string;
    var: string;
    // The account is the agent's own folder, named.
    defaultfolder: boolean;
    // The identity of the account (FR-ACCT-015, #2906): a key of the palette ("1" to "8"), 1 to 3 characters and, when set,
    // an icon that replaces them. wavesrv always sends the effective values (a default is resolved there).
    color: string;
    label: string;
    icon?: string;
    createdat?: number;
    state: AccountState;
    problem?: AccountProblem;
    usedby: AccountUsedBy;
};

export type AccountIgnored = {
    index: number;
    id?: string;
    agent?: string;
    name?: string;
    folder?: string;
    code: IgnoredCode;
};

export type AccountsList = {
    agents: AccountAgent[];
    accounts: AccountInfo[];
    ignored?: AccountIgnored[];
    unreadable?: boolean;
    credentialvars?: string[];
};

export const NoAccounts: AccountsList = { agents: [], accounts: [] };

export type AccountAddRequest = {
    agent: string;
    name: string;
    folder?: string;
    defaultfolder?: boolean;
    // Names the agent's own folder in the same step when the agent has no account yet.
    defaultname?: string;
    restrict?: boolean;
    // The identity the developer chose in the add form (empty parts mean the defaults), and the one the agent's own folder
    // takes when it is named in the same step.
    color?: string;
    label?: string;
    icon?: string;
    defaultcolor?: string;
    defaultlabel?: string;
    defaulticon?: string;
};

export type AccountIdentityRequest = { id: string; color: string; label: string; icon?: string };

export type AccountAddResult = { account: AccountInfo; default?: AccountInfo };

export type AccountRemoveResult = { removed: boolean; inuse?: AccountUsedBy; folder?: string };

export type AccountBindResult = { paneskept: number };

export type AccountChoiceSource = "block" | "workspace" | "context";

export type AccountEffective = {
    agent: string;
    source: AccountChoiceSource;
    value: string;
    accountid?: string;
    name?: string;
    folder?: string;
    default?: boolean;
    missing?: boolean;
};

// How the agent signs in, from wavesrv's catalog (#2904): the sign-in sheet adapts to it. kind: "command" (a shell command
// signs in, then ends), "slash" (the agent starts and the developer types `slash` in it) or "firstrun"; opens: "browser",
// "device" (a code to enter in a page), "key" or "browserorkey".
export type AccountSignInProcedure = { kind?: string; opens?: string; slash?: string; command?: string };

export type AccountSignInResult = { meta: Record<string, any>; procedure?: AccountSignInProcedure };

// The window marks the sign-in terminal of an account's sheet with the block of the sheet's browser pane: the pages that
// terminal opens go to that pane. A terminal cannot set the key (pkg/molten/metaguard), and no other terminal can write
// into the pane. must match SignInPaneMetaKey in pkg/molten/browser.go
export const SignInPaneMetaKey = "molten:agentsigninpane";
// The marker of an account's sign-in terminal, with the account's id. must match SignInMetaKey in
// pkg/molten/agentaccounts/catalog.go
export const SignInAccountMetaKey = "molten:agentsigninaccount";

export type AccountSignInDone = {
    ended: boolean;
    exitcode: number;
    signedin: boolean;
    checkedby?: string;
    bound?: boolean;
};

export type AccountReopenResult = { reopened: boolean; needsconfirm?: boolean; agent?: string; agentstate?: string };

export type AccountPane = {
    blockid: string;
    agent?: string;
    configdir?: string;
    accountid?: string;
    unknown?: boolean;
    source?: "launcher" | "start";
};

export function accountsOf(list: AccountsList, agentId: string): AccountInfo[] {
    return (list?.accounts ?? []).filter((a) => a.agent === agentId);
}

// An account the CLI's own folder is, named: the agent starts on it with no variable set.
export function defaultAccountOf(list: AccountsList, agentId: string): AccountInfo {
    return accountsOf(list, agentId).find((a) => a.defaultfolder);
}

// The first colour of the palette no account of the agent has, else the least used one, the first in the palette's order on a
// tie: the twin of DefaultColor in pkg/molten/agentaccounts/identity.go, for the preview of the add form, which shows the
// tag before wavesrv has chosen it.
export function defaultAccountColor(used: string[]): string {
    const counts = new Map<string, number>(AccountColors.map((c) => [c, 0]));
    for (const key of used ?? []) {
        if (counts.has(key)) {
            counts.set(key, counts.get(key) + 1);
        }
    }
    let best: string = AccountColors[0];
    for (const key of AccountColors) {
        if (counts.get(key) < counts.get(best)) {
            best = key;
        }
    }
    return best;
}

// The upper-cased first character of the name, "?" while it has none: the twin of DefaultLabel in identity.go.
export function defaultAccountLabel(name: string): string {
    const first = Array.from((name ?? "").trim())[0];
    return first ? first.toUpperCase() : "?";
}

export function accountLabelLength(label: string): number {
    return Array.from(label ?? "").length;
}

// The label an editor accepts: 1 to 3 characters once trimmed, the twin of CleanLabel in identity.go.
export function validAccountLabel(label: string): boolean {
    const n = accountLabelLength((label ?? "").trim());
    return n >= MinLabelChars && n <= MaxLabelChars;
}

// The colours the accounts of one agent use, each with the names of the accounts that carry it, the account being edited
// left out: the editor dims a swatch another account has, and says which one in its tip.
export function usedAccountColors(list: AccountsList, agentId: string, exceptId?: string): Map<string, string[]> {
    const used = new Map<string, string[]>();
    for (const account of accountsOf(list, agentId)) {
        if (account.id === exceptId) {
            continue;
        }
        used.set(account.color, [...(used.get(account.color) ?? []), account.name]);
    }
    return used;
}

export type AccountIdentity = { color: string; label: string; icon: string };

export function identityOf(account: AccountInfo): AccountIdentity {
    return { color: account.color, label: account.label, icon: account.icon ?? "" };
}

// What the developer changed of an account's identity in the add form; a part that was not changed follows its default (the
// first colour the agent's accounts leave free, the name's initial), so the tag keeps up with the name as it is typed.
export type IdentityDraft = { color?: string; label?: string; icon?: string };

export function resolveDraft(draft: IdentityDraft, name: string, defaultColor: string): AccountIdentity {
    return {
        color: draft.color ?? defaultColor,
        label: draft.label ?? defaultAccountLabel(name),
        icon: draft.icon ?? "",
    };
}

// The draft once the developer has set `next` over what the form showed (`resolved`): only the parts that differ are kept.
export function applyIdentity(draft: IdentityDraft, resolved: AccountIdentity, next: AccountIdentity): IdentityDraft {
    const rtn = { ...draft };
    if (next.color !== resolved.color) {
        rtn.color = next.color;
    }
    if (next.label !== resolved.label) {
        rtn.label = next.label;
    }
    if (next.icon !== resolved.icon) {
        rtn.icon = next.icon;
    }
    return rtn;
}

export type AddFormIdentities = {
    identity: AccountIdentity;
    currentIdentity: AccountIdentity;
    // The colours the others have, with their names, for the swatches' tips and the note under them.
    used: Map<string, string[]>;
    currentUsed: Map<string, string[]>;
};

// The identities the add form shows before wavesrv has chosen them, in the order wavesrv chooses them (ResolveIdentities in
// pkg/molten/agentaccounts/identity.go): the colours the developer picked come first, then each account without one takes
// the first colour left, the usual folder's account (named by this add when the agent has none yet) before the new one.
export function addFormIdentities(input: {
    list: AccountsList;
    agentId: string;
    // The agent has no account yet: the add also names the usual folder's.
    first: boolean;
    name: string;
    currentName: string;
    // The names a note gives while a field is still empty.
    shownName: string;
    shownCurrentName: string;
    draft: IdentityDraft;
    currentDraft: IdentityDraft;
}): AddFormIdentities {
    const { list, agentId, first, draft, currentDraft } = input;
    const existing = accountsOf(list, agentId);
    const currentColor = first ? (currentDraft.color ?? defaultAccountColor(draft.color ? [draft.color] : [])) : "";
    const newColor =
        draft.color ?? defaultAccountColor([...existing.map((a) => a.color), ...(first ? [currentColor] : [])]);
    const identity = resolveDraft(draft, input.name, newColor);
    const currentIdentity = resolveDraft(currentDraft, input.currentName, currentColor);
    const used = usedAccountColors(list, agentId);
    const currentUsed = new Map<string, string[]>();
    if (first) {
        used.set(currentIdentity.color, [input.shownCurrentName]);
        currentUsed.set(identity.color, [input.shownName]);
    }
    return { identity, currentIdentity, used, currentUsed };
}

export type AccountGroup = {
    agent: AccountAgent;
    accounts: AccountInfo[];
    // The agent has a choice to make: two accounts at least.
    multi: boolean;
};

// Settings lists every agent that can have accounts, in the catalog's order, each with its accounts in the order of the
// list. An agent with a single account is still a group: its line carries the one way in to a second account.
export function accountGroups(list: AccountsList): AccountGroup[] {
    return (list?.agents ?? []).map((agent) => {
        const accounts = accountsOf(list, agent.id);
        return { agent, accounts, multi: accounts.length >= MinAccounts };
    });
}

// The agents whose choice shows in the workspace sheet, in Manage contexts, in the + menu and in a pane's header: only
// the ones with two accounts or more. While none has, every screen is as it was before accounts.
export function multiAccountAgents(list: AccountsList): AccountAgent[] {
    return accountGroups(list)
        .filter((g) => g.multi)
        .map((g) => g.agent);
}

export function hasMultiAccount(list: AccountsList): boolean {
    return multiAccountAgents(list).length > 0;
}

export function agentOf(list: AccountsList, agentId: string): AccountAgent {
    return list?.agents?.find((a) => a.id === agentId);
}

export function agentShownName(list: AccountsList, agentId: string): string {
    return agentOf(list, agentId)?.name ?? agentId;
}

// The provider's own name, without the word that says it is a coding agent: "Claude" for Claude Code. It names the
// provider next to an account ("Claude · Pro", "Add a Claude account…"); the full name stays where the agent itself is
// meant.
export function agentShortName(name: string): string {
    return (name ?? "").replace(/ Code$/, "");
}

const SlugPattern = /[^a-z0-9]+/g;

// The folder wavesrv proposes for a new account: the agent's own folder, a dash and the name as a slug (".claude-pro");
// "" while the name makes no slug. The window shows it before the account exists; wavesrv chooses it (pkg/molten/agentaccounts).
export function proposedFolder(agentFolder: string, name: string): string {
    const slug = (name ?? "")
        .toLowerCase()
        .replace(SlugPattern, "-")
        .replace(/^-+|-+$/g, "");
    return slug === "" || !agentFolder ? "" : `${agentFolder}-${slug}`;
}

// What a save of a context's accounts sends: each agent whose choice was changed in the form to something else than what
// the context names now. "" names none.
export function contextAccountChanges(
    original: Record<string, string>,
    edits: Record<string, string>
): [string, string][] {
    return Object.entries(edits ?? {}).filter(([agent, value]) => value !== (original?.[agent] ?? ""));
}

// "~/.claude-pro" for a folder under the home folder, the path as stored otherwise. The home folder is only known to the
// list through each agent's default folder, so the prefix is read from there.
export function shortFolder(list: AccountsList, folder: string): string {
    if (!folder) {
        return "";
    }
    for (const agent of list?.agents ?? []) {
        const dir = agent.defaultfolder ?? "";
        const slash = dir.lastIndexOf("/");
        if (slash <= 0) {
            continue;
        }
        const home = dir.slice(0, slash);
        if (folder.startsWith(home + "/")) {
            return "~" + folder.slice(home.length);
        }
    }
    return folder;
}

// The folder an account is shown with: its own, or the agent's default one.
export function accountFolder(list: AccountsList, account: AccountInfo): string {
    return shortFolder(
        list,
        account.defaultfolder ? (agentOf(list, account.agent)?.defaultfolder ?? "") : account.folder
    );
}

// What a surface hands to AccountTag for an account: its identity and the tag's accessible name ("Account: Work").
export function accountTagProps(
    account: AccountInfo,
    t: TFunction
): { color: string; label: string; icon: string; "aria-label": string } {
    return {
        color: account.color,
        label: account.label,
        icon: account.icon,
        "aria-label": t("accounts.tag.label", { name: account.name }),
    };
}

export function accountNeedsSignIn(account: AccountInfo): boolean {
    return account.state === "notsignedin" || account.state === "missingfolder";
}

// The state mark's kind of an account's sign-in (the suite's heat scale): connected is ready, not connected is a hollow
// dot, a sign-in that runs is the turning arc, an unknown one (the default folder before any sign-in of the agent's card
// was recorded) is a hollow dot too, with its own words.
export function accountMarkKind(account: AccountInfo): "ready" | "draft" | "running" {
    switch (account.state) {
        case "signedin":
            return "ready";
        case "checking":
            return "running";
        default:
            return "draft";
    }
}

export function accountStateKey(account: AccountInfo): string {
    return `accounts.state.${account.state}`;
}

export function accountProblemKey(problem: AccountProblem): string {
    return `accounts.problem.${problem}`;
}

export function accountProblemTitleKey(problem: AccountProblem): string {
    return `accounts.problemTitle.${problem}`;
}

// What Settings says of where an account is used: the contexts and the workspaces that name it; with none, the agent's own
// folder is used wherever nothing is named, and any other account is used nowhere yet.
type CountText = (key: string, count: number, vars?: Record<string, any>) => string;

// The contexts and the workspaces that name the account, "Context Client · Workspace Portal"; "" when none does.
export function accountBindingsText(account: AccountInfo, t: TFunction, tc: CountText): string {
    const contexts = account.usedby?.contexts ?? [];
    const workspaces = account.usedby?.workspaces ?? [];
    const parts: string[] = [];
    if (contexts.length === 1) {
        parts.push(t("accounts.use.context", { name: contexts[0].name ?? contexts[0].id }));
    } else if (contexts.length > 1) {
        parts.push(tc("accounts.use.contexts", contexts.length));
    }
    if (workspaces.length === 1) {
        parts.push(t("accounts.use.workspace", { name: workspaces[0].name ?? workspaces[0].id }));
    } else if (workspaces.length > 1) {
        parts.push(tc("accounts.use.workspaces", workspaces.length));
    }
    return parts.join(" · ");
}

export function accountUseText(account: AccountInfo, t: TFunction, tc: CountText): string {
    const bindings = accountBindingsText(account, t, tc);
    if (account.defaultfolder) {
        return [t("accounts.use.elsewhere"), bindings].filter((s) => s !== "").join(" · ");
    }
    return bindings || t("accounts.use.none");
}

export function accountIsUnused(account: AccountInfo): boolean {
    return (
        !account.defaultfolder &&
        (account.usedby?.contexts?.length ?? 0) + (account.usedby?.workspaces?.length ?? 0) === 0
    );
}

// The name of an account as a menu or a header says it. The agent's own folder, when no account names it, is not called
// default: it is the usual folder.
export function accountShownName(list: AccountsList, agentId: string, accountId: string, t: TFunction): string {
    if (accountId === AccountDefault) {
        return defaultAccountOf(list, agentId)?.name ?? t("accounts.usualFolder");
    }
    return list?.accounts?.find((a) => a.id === accountId && a.agent === agentId)?.name ?? t("accounts.removed");
}

// The account an agent's folder choice names: an id, AccountDefault, or "" for none. The account of the agent's own
// folder is an id like another; AccountDefault resolves to it when one names the folder.
export function normalizeChoice(list: AccountsList, agentId: string, value: string): string {
    if (value === AccountDefault) {
        return defaultAccountOf(list, agentId)?.id ?? AccountDefault;
    }
    return value ?? "";
}

export type ResolvedAccount = {
    // Where the account comes from: the workspace's own choice, the context's, or nothing named (the agent's own folder).
    source: "workspace" | "context" | "none";
    // An id, AccountDefault, or "" when nothing is named.
    value: string;
    account: AccountInfo;
    // The choice names the agent's own folder and no account names that folder.
    unnamedDefault: boolean;
    // The choice names an account that is no longer in the list: the terminal exports nothing and says so, it never
    // falls back to another account.
    missing: boolean;
};

// The account a new terminal of a workspace starts on, for an agent: the workspace's own choice wins, else its context's,
// else nothing is named and the terminal keeps the developer's own environment (FR-ACCT-003, FR-ACCT-014). Only an agent
// with two accounts or more has one at all: with fewer, nothing is bound.
export function resolveAccount(
    list: AccountsList,
    agentId: string,
    workspaceValue: string,
    contextValue: string
): ResolvedAccount {
    const none: ResolvedAccount = {
        source: "none",
        value: "",
        account: undefined,
        unnamedDefault: false,
        missing: false,
    };
    if (accountsOf(list, agentId).length < MinAccounts) {
        return none;
    }
    const source = workspaceValue ? "workspace" : contextValue ? "context" : "none";
    const value = workspaceValue || contextValue || "";
    if (source === "none") {
        return none;
    }
    if (value === AccountDefault) {
        const account = defaultAccountOf(list, agentId);
        return { source, value, account, unnamedDefault: account == null, missing: false };
    }
    const account = accountsOf(list, agentId).find((a) => a.id === value);
    return { source, value, account, unnamedDefault: false, missing: account == null };
}

// The account a new terminal of a workspace gets, per agent that has a choice: the + menu says which row the space chose.
// An agent no level names is left out.
export function spaceAccountIds(
    list: AccountsList,
    workspaceMeta: Record<string, any>,
    contextAccounts: Record<string, string>
): Record<string, string> {
    const own = readChoices(workspaceMeta, WorkspaceAccountsMetaKey);
    const rtn: Record<string, string> = {};
    for (const agent of multiAccountAgents(list)) {
        const resolved = resolveAccount(list, agent.id, own[agent.id] ?? "", contextAccounts?.[agent.id] ?? "");
        if (resolved.source === "none" || resolved.missing) {
            continue;
        }
        rtn[agent.id] = resolved.account?.id ?? AccountDefault;
    }
    return rtn;
}

// What the workspace sheet's menu shows as its value, and what its first row says.
export type WorkspaceChoiceView = {
    // The workspace's own choice: an account id (AccountDefault when the agent's folder is unnamed), or "like" for none.
    selected: string;
    // The account the choice resolves to for a new terminal.
    resolved: ResolvedAccount;
    // "Client Orbe · Pro": the context and what it names, said on the first row.
    contextName: string;
    contextAccount: ResolvedAccount;
};

export const LikeContext = "like";

export function workspaceChoiceView(
    list: AccountsList,
    agentId: string,
    workspaceValue: string,
    contextValue: string,
    contextName: string
): WorkspaceChoiceView {
    const own = normalizeChoice(list, agentId, workspaceValue ?? "");
    return {
        selected: own === "" ? LikeContext : own,
        resolved: resolveAccount(list, agentId, workspaceValue ?? "", contextValue ?? ""),
        contextName,
        contextAccount: resolveAccount(list, agentId, "", contextValue ?? ""),
    };
}

// The text after "Like the context": what the context names, "Client · Pro", or that it names none.
export function likeContextHint(view: WorkspaceChoiceView, t: TFunction): string {
    const named = view.contextAccount;
    const account =
        named.source === "none"
            ? t("accounts.like.none")
            : named.missing
              ? t("accounts.removed")
              : (named.account?.name ?? t("accounts.usualFolder"));
    return view.contextName ? `${view.contextName} · ${account}` : account;
}

// The words on the sheet's menu button: the account a new terminal gets, with "like the context" in grey when the
// workspace names none of its own. Nothing named at any level is said as such.
export type WorkspaceChoiceValue = { text: string; suffix: string; account: AccountInfo };

export function workspaceChoiceValue(view: WorkspaceChoiceView, t: TFunction): WorkspaceChoiceValue {
    const resolved = view.resolved;
    const like = view.selected === LikeContext;
    if (resolved.source === "none") {
        return { text: t("accounts.like.context"), suffix: "", account: undefined };
    }
    const name = resolved.missing ? t("accounts.removed") : (resolved.account?.name ?? t("accounts.usualFolder"));
    return { text: name, suffix: like ? t("accounts.like.suffix") : "", account: resolved.account };
}

// What a context's menu button shows: the account it names for the agent, or that it names none. There is no "like"
// above a context: with none named, a new terminal keeps the developer's own environment.
export type ContextChoiceValue = { text: string; account: AccountInfo; none: boolean };

export function contextChoiceValue(
    list: AccountsList,
    agentId: string,
    value: string,
    t: TFunction
): ContextChoiceValue {
    const resolved = resolveAccount(list, agentId, "", value ?? "");
    if (resolved.source === "none") {
        return { text: t("accounts.context.none"), account: undefined, none: true };
    }
    const text = resolved.missing ? t("accounts.removed") : (resolved.account?.name ?? t("accounts.usualFolder"));
    return { text, account: resolved.account, none: false };
}

// How many open terminals keep the account they started on after a change, and what to say of it. previous is the name
// of the account a new terminal got before the change ("" when none was named).
// The sentence is in two parts, so the count can be set in bold: "2 open terminals" and "stay on Personal."
export function keptPanesParts(
    count: number,
    previous: string,
    tc: (key: string, count: number, vars?: Record<string, any>) => string
): { lead: string; rest: string } {
    if (!(count > 0)) {
        return null;
    }
    return {
        lead: tc("accounts.kept.lead", count),
        rest: previous ? tc("accounts.kept.on", count, { name: previous }) : tc("accounts.kept.plain", count),
    };
}

// A pane's own choices, set when the window created the terminal or reopened it, and what it started on, both in its meta:
// { claude: "<account id>" }.
export function readChoices(meta: Record<string, any>, key: string): Record<string, string> {
    const raw = meta?.[key];
    const rtn: Record<string, string> = {};
    if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
        return rtn;
    }
    for (const [agent, value] of Object.entries(raw)) {
        if (typeof value === "string" && value.trim() !== "") {
            rtn[agent] = value.trim();
        }
    }
    return rtn;
}

export type PaneAccountInput = {
    list: AccountsList;
    // The agent that runs in the pane, "" for a plain terminal.
    runningAgent: string;
    // wavesrv's answer for the pane (the folder its launcher reported), null before it came.
    pane: AccountPane;
    blockMeta: Record<string, any>;
    workspaceMeta: Record<string, any>;
    // What the pane's workspace's context names, per agent.
    contextAccounts: Record<string, string>;
    t: TFunction;
};

export type PaneAccountView = {
    agent: string;
    agentName: string;
    // "" when the pane's account is a folder that matches none.
    accountId: string;
    name: string;
    // The pane is not on the account its workspace names: its name is framed.
    framed: boolean;
    // The account its workspace names (its context's, else the agent's own folder): an id, or AccountDefault.
    spaceAccountId: string;
    spaceName: string;
    // The accounts themselves, for their tags (FR-ACCT-015): undefined for a folder that matches none, and for the agent's
    // own folder when no account names it.
    account: AccountInfo;
    spaceAccount: AccountInfo;
    title: string;
};

// The account an id or AccountDefault names, for an agent: undefined when none does.
export function accountById(list: AccountsList, agentId: string, accountId: string): AccountInfo {
    if (accountId === AccountDefault) {
        return defaultAccountOf(list, agentId);
    }
    return accountsOf(list, agentId).find((a) => a.id === accountId);
}

function baseName(path: string): string {
    const trimmed = (path ?? "").replace(/[/\\]+$/, "");
    return trimmed.slice(Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\")) + 1);
}

// The account a pane's header names (the developer's rule, #2688): once an agent has two accounts or more, every pane of
// that agent shows its account after the agent's name, the account of the agent's own folder included; with fewer, nothing.
// The agent is the one that runs in the pane; a terminal with no agent running shows the account it was opened on (its own
// choice, from the + menu or a reopening), for the first agent it names. The account is the one the pane's launcher
// reported (the folder the agent really runs on, a typed CLAUDE_CONFIG_DIR=… claude included), else the one the shell
// started on, else, nothing being named, the agent's own folder. It is framed when it is not the account the pane's
// workspace names (its context's, else the agent's own folder).
export function paneAccountView(input: PaneAccountInput): PaneAccountView {
    const { list, t } = input;
    if (!hasMultiAccount(list)) {
        return null;
    }
    const own = readChoices(input.blockMeta, BlockAccountMetaKey);
    const started = readChoices(input.blockMeta, StartAccountsMetaKey);
    const agentId =
        input.runningAgent ||
        (list.agents.find((a) => own[a.id] != null && accountsOf(list, a.id).length >= MinAccounts)?.id ?? "");
    if (!agentId || accountsOf(list, agentId).length < MinAccounts) {
        return null;
    }
    const agentName = agentShownName(list, agentId);
    let accountId = "";
    let unknownDir = "";
    const reported = input.pane != null && input.pane.agent === agentId ? input.pane : null;
    if (input.runningAgent) {
        if (reported?.unknown) {
            unknownDir = reported.configdir ?? "";
        } else if (reported?.accountid) {
            accountId = normalizeChoice(list, agentId, reported.accountid);
        } else {
            accountId = normalizeChoice(list, agentId, started[agentId] ?? own[agentId] ?? AccountDefault);
        }
    } else {
        accountId = normalizeChoice(list, agentId, started[agentId] ?? own[agentId] ?? "");
    }
    if (!accountId && !unknownDir) {
        return null;
    }
    const workspaceChoices = readChoices(input.workspaceMeta, WorkspaceAccountsMetaKey);
    const spaceValue = normalizeChoice(
        list,
        agentId,
        workspaceChoices[agentId] || input.contextAccounts?.[agentId] || AccountDefault
    );
    const name = unknownDir
        ? baseName(unknownDir) || t("accounts.usualFolder")
        : accountShownName(list, agentId, accountId, t);
    const spaceName = accountShownName(list, agentId, spaceValue, t);
    const framed = unknownDir !== "" || accountId !== spaceValue;
    return {
        agent: agentId,
        agentName,
        accountId,
        name,
        framed,
        spaceAccountId: spaceValue,
        spaceName,
        account: unknownDir ? undefined : accountById(list, agentId, accountId),
        spaceAccount: accountById(list, agentId, spaceValue),
        title: framed
            ? t("accounts.header.other", { name, agent: agentName, space: spaceName })
            : t("accounts.header.account", { name, agent: agentName }),
    };
}
