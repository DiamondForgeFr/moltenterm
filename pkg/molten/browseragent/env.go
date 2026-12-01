// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package browseragent owns the agent sessions of `molten mcp browser` in wavesrv (FR-BRW-008, DS-BRW-010/011/020):
// who a session is (from the pane's verified token, never from tool input), which browser tabs it may address (the
// tabs it opened and the tabs the user shared with it, in its pane's workspace), the tools, Stop and takeover, the
// state the panels show, and the audit log. The MCP server process only carries calls here.
package browseragent

import (
	"context"
	"encoding/json"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/mcpbrowser"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
)

const (
	TabStateActive    = mcpbrowser.TabStateActive
	TabStateTakenOver = "takenover"
	TabStateStopped   = "stopped"

	OriginOpened = "opened"
	OriginShared = "shared"

	ControlStop     = "stop"
	ControlTakeOver = "takeover"
	ControlGiveBack = "giveback"

	TermView = "term"

	DecisionOnce    = "once"
	DecisionAlways  = "always"
	DecisionBlock   = "block"
	DecisionDismiss = "dismiss"
	// The answers to a sensitive action (FR-BRW-010): this once, or not.
	DecisionAllow = "allow"
	DecisionDeny  = "deny"

	PromptSite   = "site"
	PromptAction = "action"
	// PromptReuse asks the user whether an agent may use a page they opened (#2333): Allow or Deny, which means "open
	// another tab".
	PromptReuse = "reuse"
)

// BlockLocation is where a block is now: re-read on every call, so a pane moved to another tab or workspace is scoped
// to where it is.
type BlockLocation struct {
	TabId       string
	WorkspaceId string
	View        string
	// Local: the terminal runs on this computer. A pane on an SSH or WSL connection may not drive the local browser,
	// which holds the user's sign-ins and reaches localhost.
	Local bool
}

type Panel struct {
	BlockId     string
	TabId       string
	WorkspaceId string
	Tabs        []molten.BrowserPanelTab
	// Private: a private or discreet page (#2727). Its saved tabs hold no address: an agent never lists it, reuses it or
	// opens a page in it, and it is shared only after the developer's confirmation.
	Private bool
}

// WorkspacePanel is a browser panel of the workspace with where it is (#2333).
type WorkspacePanel struct {
	Panel
	// TabName: the name of the Wave tab that holds the panel.
	TabName string
	// Shown: its Wave tab is the one the workspace shows.
	Shown bool
	// Active: the page the panel shows (a browser tab id).
	Active string
	// Recent: the panel's rank in its Wave tab's focus history, 0 for the latest, negative when never focused.
	Recent int
	// Order: the panel's place among its Wave tab's browser panels, 1 for the first.
	Order int
}

func (p Panel) findTab(browserTabId string) (molten.BrowserPanelTab, bool) {
	for _, t := range p.Tabs {
		if t.Id == browserTabId {
			return t, true
		}
	}
	return molten.BrowserPanelTab{}, false
}

type OpenTabRequest struct {
	TermBlockId string
	TabId       string
	// PanelId is the tab's browser panel the new tab opens beside, as a panel of its own (#1187); "" opens it next to
	// the terminal. OpenTab returns the panel that holds the tab.
	PanelId      string
	BrowserTabId string
	Url          string
}

type TabKey struct {
	PanelId      string `json:"blockid"`
	BrowserTabId string `json:"browsertabid"`
}

// ActionCue tells the panel where an action happens (DS-BRW-011): a pointer at X,Y or an outline of the element's box,
// in the page's CSS pixels.
type ActionCue struct {
	X      float64 `json:"x,omitempty"`
	Y      float64 `json:"y,omitempty"`
	Width  float64 `json:"width,omitempty"`
	Height float64 `json:"height,omitempty"`
	Kind   string  `json:"kind"`
}

// PanelAgentTab is what a panel shows for one controlled tab. Must match frontend/moltenterm-shell/browser/browser-agent.ts.
type PanelAgentTab struct {
	BrowserTabId string `json:"browsertabid"`
	AgentName    string `json:"agentname"`
	// AgentBlockId: the agent's terminal, which the agent window finds its pages by (FR-SHELL-084).
	AgentBlockId string `json:"agentblockid,omitempty"`
	SessionId    string `json:"sessionid"`
	Origin       string `json:"origin"`
	State        string `json:"state"`
	Action       string `json:"action,omitempty"`
	// ActionText: Action's code for the window (#656).
	ActionText *uimsg.Text `json:"actiontext,omitempty"`
	ActionTs   int64       `json:"actionts,omitempty"`
	Cue        *ActionCue  `json:"cue,omitempty"`
	// Permission is the request waiting on this tab, shown instead of the control bar: a site permission (DS-BRW-013)
	// or a sensitive action (DS-BRW-016).
	Permission *PermissionPrompt `json:"permission,omitempty"`
	// Viewport is the size the resize tool emulates, shown on the control bar.
	Viewport *Viewport `json:"viewport,omitempty"`
	// Engaged: the agent acts on the tab. A tab the user shared shows its badge alone until then (FR-BRW-011).
	Engaged bool `json:"engaged,omitempty"`
	// Since: when the agent got the tab (Unix ms), for the library's Sent to AI (FR-SHELL-088).
	Since int64 `json:"since,omitempty"`
	// ShownTs: when the agent last put this page in front of the developer, by opening the tab, going to another page
	// or tabs_show (Unix ms, always increasing). A panel off-screen on the 360 carpet scrolls into view, a magnified
	// panel hiding it in a grid gives way, and the tab's bar says why, when it changes (#1812, #1994).
	ShownTs int64 `json:"shownts,omitempty"`
}

type Viewport struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// PermissionPrompt asks the user whether the agent may use a site (kind site) or do one sensitive action (kind action,
// Action saying what). Must match frontend/moltenterm-shell/browser/browser-agent.ts.
type PermissionPrompt struct {
	RequestId string `json:"requestid"`
	Site      string `json:"site"`
	Kind      string `json:"kind"`
	Action    string `json:"action,omitempty"`
	// ActionText: Action's code for the window (#656).
	ActionText *uimsg.Text `json:"actiontext,omitempty"`
	// FrameKey: set on a sensitive frame click, whose bar also offers Always for this frame.
	FrameKey string `json:"framekey,omitempty"`
}

// PanelReuseAsk is an agent asking to use a page the user opened in this panel (#2333): the tab's bar asks, and the
// answer goes to wavesrv as an Answer with this request. Must match AgentReuseAsk in
// frontend/moltenterm-shell/browser/browser-agent.ts.
type PanelReuseAsk struct {
	BrowserTabId string `json:"browsertabid"`
	RequestId    string `json:"requestid"`
	AgentName    string `json:"agentname"`
	// AgentBlockId: the agent's terminal.
	AgentBlockId string `json:"agentblockid,omitempty"`
	// Since: when the agent asked (Unix ms).
	Since int64 `json:"since,omitempty"`
}

type PanelState struct {
	BlockId string          `json:"blockid"`
	Tabs    []PanelAgentTab `json:"tabs"`
	// Asks: the agents waiting for the user's Allow on a page of this panel that is not theirs yet, oldest first.
	Asks []PanelReuseAsk `json:"asks"`
}

type ControlRequest struct {
	BlockId           string `json:"blockid"`
	BrowserTabId      string `json:"browsertabid"`
	Action            string `json:"action"`
	ExpectedSessionId string `json:"expectedsessionid,omitempty"`
}

type StateRequest struct {
	BlockId string `json:"blockid"`
}

// AnswerRequest is the user's answer in the permission bar: once, always, block or dismiss (Escape) for a site; allow,
// deny, always for a sensitive frame, or dismiss for a sensitive action.
type AnswerRequest struct {
	BlockId      string `json:"blockid"`
	BrowserTabId string `json:"browsertabid"`
	RequestId    string `json:"requestid"`
	Decision     string `json:"decision"`
}

// SiteRequest sets or forgets (empty decision) a stored site decision, from the panel's menu.
type SiteRequest struct {
	Site     string `json:"site"`
	Decision string `json:"decision,omitempty"`
}

// DownloadRequest is emain asking whether a download a controlled tab started may go on; Host is the download's.
type DownloadRequest struct {
	BlockId      string `json:"blockid"`
	BrowserTabId string `json:"browsertabid"`
	Host         string `json:"host"`
}

// DownloadAnswer carries the agent's name with an Allow, so the download shows in the Downloads section with the agent
// that started it (FR-MC-019 AC7, #1992). A denial names no one: nothing is received.
type DownloadAnswer struct {
	Allow     bool   `json:"allow"`
	AgentName string `json:"agentname,omitempty"`
}

// Env is what the sessions need from wavesrv, the windows and emain; tests replace it.
type Env interface {
	// VerifyToken checks a pane's WAVETERM_JWT signature and returns the block it was issued for.
	VerifyToken(token string) (string, error)
	LocateBlock(ctx context.Context, blockId string) (BlockLocation, error)
	// TabPanels lists the browser panels of a Wave tab in layout order, with the tab's focus history
	// (molten.BrowserRecentMetaKey).
	TabPanels(ctx context.Context, tabId string) ([]string, any, error)
	// ReadPanel returns a panel and where it is; false when the block is gone or is not a browser panel.
	ReadPanel(ctx context.Context, panelId string) (Panel, bool, error)
	// WorkspacePanels lists the browser panels of every Wave tab of a workspace (#2333), never another workspace's.
	WorkspacePanels(ctx context.Context, workspaceId string) ([]WorkspacePanel, error)
	// AgentName is the display name of the agent detected in the terminal block, "" when none is.
	AgentName(blockId string) string
	// OpenTab queues the tab in its panel (or creates the panel) and returns the panel's block id.
	OpenTab(ctx context.Context, req OpenTabRequest) (string, error)
	// CloseTab closes a panel tab; a tab still queued for opening is closed as soon as it opens.
	CloseTab(ctx context.Context, key TabKey) error
	// Cdp runs one DevTools method on the tab's webview through emain's allow-list (DS-BRW-012).
	Cdp(ctx context.Context, key TabKey, method string, params any) (json.RawMessage, error)
	// SetControl tells emain whether a tab is driven by an agent: takeover detection, no background throttling,
	// and detaching the debugger when control ends. privateConfirmed says the developer shared the tab while its page is
	// private and confirmed it: emain drives a page of a private session only with that (#2727).
	SetControl(key TabKey, controlled bool, privateConfirmed bool)
	Publish(state PanelState)
	// AgentSites is browser:agentsites, the stored site decisions (site to allow or block).
	AgentSites() map[string]string
	// SetAgentSite stores a site decision in the user's settings; an empty decision removes it.
	SetAgentSite(site string, decision string) error
	// AgentFrameConsents is browser:agentframeconsents, the persistent consent to click a specific sensitive frame.
	AgentFrameConsents() map[string]string
	// SetAgentFrameConsent stores or revokes a frame's persistent click consent.
	SetAgentFrameConsent(frameKey string, allow bool) error
	// TypeLine types a line into the prompt of the agent in a terminal, without Enter, with the guarded agent input's
	// checks (pkg/molten/termupdate); it says whether it typed and why not.
	TypeLine(ctx context.Context, blockId string, line string) TypeLineResult
}

type TypeLineResult struct {
	Sent        bool
	Message     string
	MessageText *uimsg.Text
}
