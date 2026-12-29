// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// The route of the accounts (route.go) answers plain command names, like the other molten routes: nothing is declared
// in pkg/wshrpc. The windows send the requests below and read the results; every field is lowercase JSON. The interface
// text of an error is a uimsg code (server.accounts.* in the locales), and the codes of IgnoredXxx, Problem and State
// are worded by the window.

// must match frontend/moltenterm-shell/settings/agent-accounts-model.ts
const (
	RouteId = "molten:agentaccounts"

	// Reads: windows, Electron main and this computer's terminals (`molten agent accounts`).
	ListCommand = "agentaccountslist"
	// Writes: MoltenTerm's windows only, as Sign in on an agent's card is (#1723): neither an agent, a hook, wsh nor the
	// network can add an account, bind one, or start a sign-in.
	AddCommand    = "agentaccountadd"
	RenameCommand = "agentaccountrename"
	// The colour, label and icon of an account (FR-ACCT-015): the account tag.
	IdentityCommand   = "agentaccountidentity"
	RemoveCommand     = "agentaccountremove"
	BindCommand       = "agentaccountbind"
	ResolveCommand    = "agentaccountresolve"
	SignInCommand     = "agentaccountsignin"
	SignInDoneCommand = "agentaccountsignindone"
	// The window stopped an account's sign-in (#2904): the account no longer reads as signing in, and nothing is recorded.
	SignInCancelCommand = "agentaccountsignincancel"
	// The meta a terminal is created with to start on an account (FR-ACCT-003, per terminal).
	TerminalMetaCommand = "agentaccountterminal"
	// Reopens a terminal on another account: sets its own choice, then restarts its shell.
	ReopenCommand = "agentaccountreopen"
	// The account a running agent really uses, for the pane header.
	PaneCommand = "agentaccountpane"
)

// Where a workspace or a context named by a request is: exactly one of them.
type Scope struct {
	WorkspaceId string `json:"workspaceid,omitempty"`
	ContextId   string `json:"contextid,omitempty"`
}

// Ref names a workspace or a context.
type Ref struct {
	Id   string `json:"id"`
	Name string `json:"name,omitempty"`
}

// UsedBy lists what binds to an account.
type UsedBy struct {
	Workspaces []Ref `json:"workspaces,omitempty"`
	Contexts   []Ref `json:"contexts,omitempty"`
}

func (u UsedBy) Empty() bool {
	return len(u.Workspaces) == 0 && len(u.Contexts) == 0
}

// The states of an account's sign-in, from MoltenTerm's own record and the folder's existence: no credentials file and
// no keychain item is read.
const (
	StateSignedIn      = "signedin"
	StateNotSignedIn   = "notsignedin"
	StateMissingFolder = "missingfolder"
	// The default folder with no record from the agent's card.
	StateUnknown = "unknown"
	// A sign-in terminal of the account runs.
	StateChecking = "checking"
)

// What is wrong with an account's folder, besides its sign-in: the row shows it.
const (
	ProblemInsideProject = "insideproject"
	ProblemNotAFolder    = "notafolder"
	ProblemNotOwned      = "notowned"
	ProblemOthersWrite   = "otherscanwrite"
	// Readable by the group or others: usable, and the row offers to restrict it to the developer.
	ProblemOthersRead = "otherscanread"
)

// AgentInfo is an agent that has accounts.
type AgentInfo struct {
	Id            string `json:"id"`
	Name          string `json:"name"`
	Var           string `json:"var"`
	DefaultFolder string `json:"defaultfolder"`
	// Accounts counts the agent's accounts: bindings do something from MinAccounts (two).
	Accounts int `json:"accounts"`
	// Active: the agent has enough accounts for a binding to do something.
	Active bool `json:"active"`
}

// AccountInfo is one account as the Accounts block shows it.
type AccountInfo struct {
	Id        string `json:"id"`
	Agent     string `json:"agent"`
	AgentName string `json:"agentname"`
	Name      string `json:"name"`
	// Folder is the stored folder, "" for the agent's default folder (the variable removed).
	Folder string `json:"folder"`
	Var    string `json:"var"`
	// DefaultFolder: the account is the agent's default folder, named.
	DefaultFolder bool   `json:"defaultfolder"`
	CreatedAt     int64  `json:"createdat,omitempty"`
	State         string `json:"state"`
	Problem       string `json:"problem,omitempty"`
	UsedBy        UsedBy `json:"usedby"`
	// Color, Label and Icon are the account's identity as the account tag draws it (FR-ACCT-015): the effective one, the
	// default included when the entry holds none. Color is a key of the palette ("1" to "8"); Icon is "" or one of Icons.
	Color string `json:"color"`
	Label string `json:"label"`
	Icon  string `json:"icon,omitempty"`
}

// ListResult is the answer of ListCommand.
type ListResult struct {
	Agents   []AgentInfo   `json:"agents"`
	Accounts []AccountInfo `json:"accounts"`
	// Ignored: the entries of the setting that are not used, and why. The file keeps them as the developer wrote them.
	Ignored []Ignored `json:"ignored,omitempty"`
	// Unreadable: the settings file could not be read, so no account is known: a terminal bound to one says so, and
	// starts on no other account.
	Unreadable bool `json:"unreadable,omitempty"`
	// CredentialVars names the variables wavesrv's own environment holds that outrank a folder's sign-in (an API key, a
	// token): their names only, never a value. Slice 1 does not clear them (FR-ACCT-012).
	CredentialVars []string `json:"credentialvars,omitempty"`
}

type AddRequest struct {
	Agent string `json:"agent"`
	Name  string `json:"name"`
	// Folder: where the account lives, "~" allowed. Empty proposes ~/<the agent's default folder>-<the name as a slug>.
	Folder string `json:"folder,omitempty"`
	// DefaultFolder names the agent's default folder instead of making a new one (Folder is ignored).
	DefaultFolder bool `json:"defaultfolder,omitempty"`
	// DefaultName: when the agent has no account yet, also names its default folder in the same step (the first account
	// of an agent comes with "Perso": one account alone changes nothing).
	DefaultName string `json:"defaultname,omitempty"`
	// Restrict: an existing folder others can read is restricted to the developer (0700), as the dialog asked.
	Restrict bool `json:"restrict,omitempty"`
	// Color, Label and Icon are the new account's identity (FR-ACCT-015); what is empty takes its default: the first
	// colour no other account of the agent uses, the first letter of the name. The Default* ones are the identity of the
	// default folder's account that DefaultName makes.
	Color        string `json:"color,omitempty"`
	Label        string `json:"label,omitempty"`
	Icon         string `json:"icon,omitempty"`
	DefaultColor string `json:"defaultcolor,omitempty"`
	DefaultLabel string `json:"defaultlabel,omitempty"`
	DefaultIcon  string `json:"defaulticon,omitempty"`
}

type AddResult struct {
	Account AccountInfo `json:"account"`
	// Default is the default folder's account when DefaultName made it.
	Default *AccountInfo `json:"default,omitempty"`
}

type RenameRequest struct {
	Id   string `json:"id"`
	Name string `json:"name"`
}

// IdentityRequest sets the identity of an account: a colour of the palette, a label of 1 to 3 characters (kept while an
// icon replaces it) and an icon of Icons or "".
type IdentityRequest struct {
	Id    string `json:"id"`
	Color string `json:"color"`
	Label string `json:"label"`
	Icon  string `json:"icon,omitempty"`
}

type RemoveRequest struct {
	Id string `json:"id"`
	// Replacement: what the workspaces and contexts that use the account use instead: an account id of the same agent,
	// AccountDefault, or ReplaceInherit (back to "like the context", or none). Required when something uses it.
	Replacement string `json:"replacement,omitempty"`
}

// RemoveResult: Removed is false when something uses the account and no replacement was given; InUse then names it, and
// nothing changed. The folder is never deleted.
type RemoveResult struct {
	Removed bool   `json:"removed"`
	InUse   UsedBy `json:"inuse,omitempty"`
	Folder  string `json:"folder,omitempty"`
}

// BindRequest sets the account of a workspace or a context for an agent: an account id, AccountDefault, or "" to name
// none ("like the context" for a workspace, the developer's own environment for a context).
type BindRequest struct {
	Scope
	Agent string `json:"agent"`
	Value string `json:"value"`
}

// BindResult: PanesKept counts the open terminals of the workspace that started on another account and keep it until they
// restart (a context: those of all its workspaces).
type BindResult struct {
	PanesKept int `json:"paneskept"`
}

type ResolveRequest struct {
	WorkspaceId string `json:"workspaceid"`
}

// ResolveAgent is what a new terminal of the workspace gets for one agent, and what each level names.
type ResolveAgent struct {
	Agent string `json:"agent"`
	// Active: the agent has two accounts at least; otherwise nothing below does anything.
	Active bool `json:"active"`
	// Workspace and Context are what each level names itself: an account id, AccountDefault, or "".
	Workspace   string `json:"workspace,omitempty"`
	ContextId   string `json:"contextid,omitempty"`
	ContextName string `json:"contextname,omitempty"`
	Context     string `json:"context,omitempty"`
	// Effective is the account a new terminal starts on: nil when no level names one.
	Effective *Choice `json:"effective,omitempty"`
}

type ResolveResult struct {
	Agents []ResolveAgent `json:"agents"`
}

// SignInRequest asks for the sign-in terminal of an account. The command comes from the catalog by the agent's id; the
// window sends the account's id and a line it translated, printed above the command and never run.
type SignInRequest struct {
	Id   string `json:"id"`
	Note string `json:"note,omitempty"`
}

// SignInProcedure is how the agent signs in, from the catalog (#2904): the sign-in sheet adapts to it. Kind is "command"
// (a shell command signs in, then ends), "slash" (the agent starts and the developer types Slash in it) or "firstrun" (the
// agent asks when it starts without a sign-in). Opens is what the agent does: "browser" (a page), "device" (a code to enter
// in a page), "key" (an API key) or "browserorkey". Command is the line the terminal runs, without the fake of the tests.
type SignInProcedure struct {
	Kind    string `json:"kind"`
	Opens   string `json:"opens,omitempty"`
	Slash   string `json:"slash,omitempty"`
	Command string `json:"command,omitempty"`
}

type SignInResult struct {
	Meta      waveobj.MetaMapType `json:"meta"`
	Procedure SignInProcedure     `json:"procedure"`
}

type SignInCancelRequest struct {
	Id string `json:"id"`
}

type SignInCancelResult struct {
	Stopped bool `json:"stopped"`
}

type SignInDoneRequest struct {
	Id      string `json:"id"`
	BlockId string `json:"blockid"`
	// WorkspaceId: a workspace that takes the account once it is signed in (the add dialog's "Create and sign in").
	WorkspaceId string `json:"workspaceid,omitempty"`
}

type SignInDoneResult struct {
	// Ended and ExitCode: the sign-in terminal's command, as its controller knows it.
	Ended    bool `json:"ended"`
	ExitCode int  `json:"exitcode"`
	SignedIn bool `json:"signedin"`
	// CheckedBy: CheckedByStatus, CheckedByExit or CheckedByCredentials, when signed in.
	CheckedBy string `json:"checkedby,omitempty"`
	// Bound: the workspace of the request takes the account.
	Bound bool `json:"bound,omitempty"`
}

// TerminalMetaRequest: the choices a terminal is created with, per agent: an account id or AccountDefault.
type TerminalMetaRequest struct {
	Choices map[string]string `json:"choices"`
}

// TerminalMetaResult holds the meta to add to the block definition of the terminal the window creates.
type TerminalMetaResult struct {
	Meta waveobj.MetaMapType `json:"meta"`
}

// ReopenRequest sets a terminal's own choices (an agent with "" goes back to its workspace's), then restarts its shell.
// Confirmed answers the question of a first answer with NeedsConfirm.
type ReopenRequest struct {
	BlockId   string            `json:"blockid"`
	Choices   map[string]string `json:"choices"`
	Confirmed bool              `json:"confirmed,omitempty"`
}

// ReopenResult: NeedsConfirm says an agent runs in the terminal and nothing changed: the window asks, as closing a pane
// does, and sends the request again with Confirmed.
type ReopenResult struct {
	Reopened     bool   `json:"reopened"`
	NeedsConfirm bool   `json:"needsconfirm,omitempty"`
	Agent        string `json:"agent,omitempty"`
	AgentState   string `json:"agentstate,omitempty"`
}

type PaneRequest struct {
	BlockId string `json:"blockid"`
}

// The sources of a pane's account.
const (
	// The launcher reported the folder the agent really runs on: it sees a typed CLAUDE_CONFIG_DIR=… claude too.
	PaneSourceLauncher = "launcher"
	// The account the pane's shell started on (StartMetaKey): the fallback for a run that has no launcher report (Kimi
	// Code, a run started before the launcher existed).
	PaneSourceStart = "start"
)

// PaneAccount is the account a pane's agent really uses.
type PaneAccount struct {
	BlockId string `json:"blockid"`
	Agent   string `json:"agent"`
	// ConfigDir is the folder the launcher reported, "" when the run uses the agent's default folder.
	ConfigDir string `json:"configdir,omitempty"`
	// AccountId is the account the folder maps to: an account id, or AccountDefault for the default folder when no
	// account names it; "" when the account is unknown.
	AccountId string `json:"accountid,omitempty"`
	// Unknown: a folder that matches no account (a test folder of the developer's own).
	Unknown bool `json:"unknown,omitempty"`
	// Source is PaneSourceLauncher or PaneSourceStart; "" when nothing says.
	Source string `json:"source,omitempty"`
}
