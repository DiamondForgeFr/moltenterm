// Copyright 2025, Command Line Inc.
// SPDX-License-Identifier: Apache-2.0

package wconfig

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"reflect"
	"sort"
	"strings"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/util/fileutil"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig/defaultconfig"
)

const SettingsFile = "settings.json"
const ConnectionsFile = "connections.json"
const ProfilesFile = "profiles.json"

var configWriteLock sync.Mutex

// MOLTENTERM-PATCH (#1758): held across SetBaseConfigValue's read-merge-write; configWriteLock only covers the write.
var setBaseConfigLock sync.Mutex

const AnySchema = `
{
  "type": "object",
  "additionalProperties": true
}
`

// old AI Widget presets (deprecated)
type AiSettingsType struct {
	AiClear         bool    `json:"ai:*,omitempty"`
	AiPreset        string  `json:"ai:preset,omitempty"`
	AiApiType       string  `json:"ai:apitype,omitempty"`
	AiBaseURL       string  `json:"ai:baseurl,omitempty"`
	AiApiToken      string  `json:"ai:apitoken,omitempty"`
	AiName          string  `json:"ai:name,omitempty"`
	AiModel         string  `json:"ai:model,omitempty"`
	AiOrgID         string  `json:"ai:orgid,omitempty"`
	AIApiVersion    string  `json:"ai:apiversion,omitempty"`
	AiMaxTokens     float64 `json:"ai:maxtokens,omitempty"`
	AiTimeoutMs     float64 `json:"ai:timeoutms,omitempty"`
	AiProxyUrl      string  `json:"ai:proxyurl,omitempty"`
	AiFontSize      float64 `json:"ai:fontsize,omitempty"`
	AiFixedFontSize float64 `json:"ai:fixedfontsize,omitempty"`
	DisplayName     string  `json:"display:name,omitempty"`
	DisplayOrder    float64 `json:"display:order,omitempty"`
}

type SettingsType struct {
	// MOLTENTERM-PATCH (#371): opt-in system-native context menu escape hatch.
	AppNativeContextMenu          bool   `json:"app:nativecontextmenu,omitempty"`
	AppClear                      bool   `json:"app:*,omitempty"`
	AppGlobalHotkey               string `json:"app:globalhotkey,omitempty"`
	AppDismissArchitectureWarning bool   `json:"app:dismissarchitecturewarning,omitempty"`
	AppDefaultNewBlock            string `json:"app:defaultnewblock,omitempty"`
	AppShowOverlayBlockNums       *bool  `json:"app:showoverlayblocknums,omitempty"`
	AppCtrlVPaste                 *bool  `json:"app:ctrlvpaste,omitempty"`
	AppConfirmQuit                *bool  `json:"app:confirmquit,omitempty"`
	AppHideAiButton               bool   `json:"app:hideaibutton,omitempty"`
	AppDisableCtrlShiftArrows     bool   `json:"app:disablectrlshiftarrows,omitempty"`
	AppDisableCtrlShiftDisplay    bool   `json:"app:disablectrlshiftdisplay,omitempty"`
	AppFocusFollowsCursor         string `json:"app:focusfollowscursor,omitempty" jsonschema:"enum=off,enum=on,enum=term"`
	AppTabBar                     string `json:"app:tabbar,omitempty" jsonschema:"enum=top,enum=left"`
	// MOLTENTERM-PATCH (#111): an empty pane shows Wave's tile launcher instead of the command palette.
	AppTileLauncher bool `json:"app:tilelauncher,omitempty" jsonschema_description:"Show the tile launcher in an empty pane instead of the command palette"`

	FeatureWaveAppBuilder bool `json:"feature:waveappbuilder,omitempty"`

	AiClear         bool    `json:"ai:*,omitempty"`
	AiPreset        string  `json:"ai:preset,omitempty"`
	AiApiType       string  `json:"ai:apitype,omitempty"`
	AiBaseURL       string  `json:"ai:baseurl,omitempty"`
	AiApiToken      string  `json:"ai:apitoken,omitempty"`
	AiName          string  `json:"ai:name,omitempty"`
	AiModel         string  `json:"ai:model,omitempty"`
	AiOrgID         string  `json:"ai:orgid,omitempty"`
	AIApiVersion    string  `json:"ai:apiversion,omitempty"`
	AiMaxTokens     float64 `json:"ai:maxtokens,omitempty"`
	AiTimeoutMs     float64 `json:"ai:timeoutms,omitempty"`
	AiProxyUrl      string  `json:"ai:proxyurl,omitempty"`
	AiFontSize      float64 `json:"ai:fontsize,omitempty"`
	AiFixedFontSize float64 `json:"ai:fixedfontsize,omitempty"`

	WaveAiShowCloudModes bool   `json:"waveai:showcloudmodes,omitempty"`
	WaveAiDefaultMode    string `json:"waveai:defaultmode,omitempty"`

	TermClear                  bool     `json:"term:*,omitempty"`
	TermFontSize               float64  `json:"term:fontsize,omitempty"`
	TermFontFamily             string   `json:"term:fontfamily,omitempty"`
	TermTheme                  string   `json:"term:theme,omitempty"`
	TermDisableWebGl           bool     `json:"term:disablewebgl,omitempty"`
	TermLocalShellPath         string   `json:"term:localshellpath,omitempty"`
	TermLocalShellOpts         []string `json:"term:localshellopts,omitempty"`
	TermGitBashPath            string   `json:"term:gitbashpath,omitempty"`
	TermScrollback             *int64   `json:"term:scrollback,omitempty"`
	TermCopyOnSelect           *bool    `json:"term:copyonselect,omitempty"`
	TermTransparency           *float64 `json:"term:transparency,omitempty"`
	TermAllowBracketedPaste    *bool    `json:"term:allowbracketedpaste,omitempty"`
	TermShiftEnterNewline      *bool    `json:"term:shiftenternewline,omitempty"`
	TermMacOptionIsMeta        *bool    `json:"term:macoptionismeta,omitempty"`
	TermCursor                 string   `json:"term:cursor,omitempty"`
	TermCursorBlink            *bool    `json:"term:cursorblink,omitempty"`
	TermBellSound              *bool    `json:"term:bellsound,omitempty"`
	TermBellIndicator          *bool    `json:"term:bellindicator,omitempty"`
	TermOsc52                  string   `json:"term:osc52,omitempty" jsonschema:"enum=focus,enum=always"`
	TermDurable                *bool    `json:"term:durable,omitempty"`
	TermShowSplitButtons       bool     `json:"term:showsplitbuttons,omitempty"`
	TermTrimTrailingWhitespace *bool    `json:"term:trimtrailingwhitespace,omitempty"`

	// MOLTENTERM-PATCH (#141): the agent companion also reads coding agents' sessions from these configuration folders.
	AgentSessionRoots map[string][]string `json:"agent:sessionroots,omitempty" jsonschema_description:"Extra configuration folders per coding agent (claude: like CLAUDE_CONFIG_DIR, codex: like CODEX_HOME) whose sessions the agent companion reads"`
	// MOLTENTERM-PATCH (#2687): the agent accounts (FR-ACCT-001), one configuration folder of an agent each (pkg/molten/agentaccounts).
	AgentAccounts []AgentAccountConfig `json:"agent:accounts,omitempty" jsonschema_description:"The accounts of coding agents (claude, codex), each one configuration folder of the agent with a name: terminals of a workspace bound to an account start with the agent's folder variable (CLAUDE_CONFIG_DIR, CODEX_HOME) set to its folder. An empty folder is the agent's default folder, with the variable removed. Changed from MoltenTerm's own window only"`
	// MOLTENTERM-PATCH (#322): turn MoltenTerm's agent integration at launch off, for every agent or some (FR-SHELL-040).
	AgentIntegrate    *bool    `json:"agent:integrate,omitempty" jsonschema_description:"Add MoltenTerm's integration (state hooks, session link, status line relay, browser server) to claude and codex started in a local terminal, for that run only; nothing of yours is edited. Default true; false turns it off for every agent from the next launch"`
	AgentIntegrateOff []string `json:"agent:integrateoff,omitempty" jsonschema_description:"Agents (claude, codex) started without MoltenTerm's integration, from the next launch; the others keep it"`

	// MOLTENTERM-PATCH (#583, #623): the language the review session talks and briefs in (FR-REV-005, pkg/molten/reviewsession).
	ReviewLanguage string `json:"review:language,omitempty" jsonschema_description:"The language of the code review session's briefing and answers, as a language name or code (fr, French, en...); unset, the interface language (app:language)"`
	// MOLTENTERM-PATCH (#588): the language review comments are published in on GitHub when the project declares none (FR-REV-010).
	ReviewPublishLanguage string `json:"review:publishlanguage,omitempty" jsonschema_description:"The language review comments are published in on GitHub (en, English, fr...) when the project's .saasfoundry.json declares none; unset, detected from the project's pull requests and README, else English"`
	// MOLTENTERM-PATCH (#847): the developer's first name on the PRs they validate (pkg/molten/review/reviewer.go).
	ReviewReviewerName string `json:"review:reviewername,omitempty" jsonschema_description:"Your first name in the Reviewed by line MoltenTerm writes in a pull request's body when you validate it; unset, the first word of the project's git user.name"`
	// MOLTENTERM-PATCH (#912): Validate stays blocked while checks run instead of queuing the PR (FR-REV-026 AC10).
	ReviewValidateGreenOnly bool `json:"review:validategreenonly,omitempty" jsonschema_description:"Validate a pull request only once its CI is green; off (the default), a pull request whose checks still run can be validated and the merge queue merges it once green"`
	// MOLTENTERM-PATCH (#2589): the consent to start a security fix without a click (FR-REV-036 AC10, pkg/molten/secfix). A
	// pointer: unset means the Integration panel never asked, false that the developer said it only offers the fix.
	ReviewSecurityFix *bool `json:"review:securityfix,omitempty" jsonschema_description:"Start the fix of a dependency advisory that blocks pull requests on its own, in the background, as soon as MoltenTerm sees the block (one ticket and one agent per set of advisories; it never merges). Off when unset or false: MoltenTerm only offers the fix. Counts only once confirmed in MoltenTerm's own window, which asks once; a terminal cannot set it"`
	// MOLTENTERM-PATCH (#3129, #3140): the explanation of a pull request, written by itself as soon as it is ready to merge
	// or when its Validate window opens (FR-REV-039). A pointer: unset is on, false is off (pkg/molten/prexplain/consent.go).
	ReviewExplainPr *bool `json:"review:explainpr,omitempty" jsonschema_description:"Write the explanation of a pull request by itself, in the interface language, with the project's coding agent and no tool, as soon as the pull request is ready to merge or when its Validate window opens. What is sent to that agent: the pull request's title, description, branch names and commit messages, the names of its changed files, its tickets' numbers, titles, labels and first lines, the titles of the other parts of those tickets, and its changed lines (cut, with what looks like a secret left out, and the files that usually hold secrets left out, their names too), at most 10 times an hour and 40 times a day; a pull request from a fork is written only when its window opens. On when unset; false writes nothing by itself, and a click on Explain in the window still writes one explanation. A terminal cannot set it"`
	// MOLTENTERM-PATCH (#623): the interface language (FR-I18N-001, frontend/moltenterm-shell/i18n).
	AppLanguage string `json:"app:language,omitempty" jsonschema_description:"The interface language: system (the OS preferred languages, the default), en, fr or an installed language"`

	// MOLTENTERM-PATCH (#261): the coding agents whose plan usage gauges the agent companion shows (FR-SHELL-027, pkg/molten/usage).
	CompanionUsageGauges []string `json:"companion:usagegauges,omitempty" jsonschema_description:"Coding agents (claude, codex, kimi) whose plan usage gauges the agent companion shows; empty shows none. Set from the companion's Show plan usage"`
	// MOLTENTERM-PATCH (#262): Claude Code's experimental plan usage source, off unless confirmed in the companion (FR-SHELL-028).
	CompanionUsageClaudeOAuth bool `json:"companion:usageclaudeoauth,omitempty" jsonschema_description:"Also read Claude Code's model limits and credits from Anthropic's undocumented usage endpoint, with Claude Code's own sign-in token (experimental). Set from the companion's confirmation"`
	// MOLTENTERM-PATCH (#2393): Kimi Code's experimental managed plan usage source, off unless confirmed in the companion (FR-CONT-030).
	CompanionUsageKimiOAuth bool `json:"companion:usagekimioauth,omitempty" jsonschema_description:"Also read Kimi Code's managed usage limits, booster balance and monthly spending from its undocumented endpoint for the configured .com or .ai region, with the configured file-backed managed OAuth sign-in (experimental). Set from the companion's confirmation"`
	// MOLTENTERM-PATCH (#2392): one sentence per milestone ticket in the interface language, off until the developer agrees (FR-SHELL-018).
	CompanionTicketSummaries bool `json:"companion:ticketsummaries,omitempty" jsonschema_description:"Explain each ticket of the active milestone in one sentence in the interface language, written by the project's coding agent with a small model, at most 24 times a day. Off by default; turned on from the companion's offer or here, with a confirmation"`
	// MOLTENTERM-PATCH (#403): the All line maps and All CI/CD panels scopes of their command panel options (FR-SHELL-049).
	LineMapAnimation *bool  `json:"linemap:animation,omitempty" jsonschema_description:"Whether the line map panels animate (the load sequence and the moving trains); reduced motion turns it off anyway"`
	CicdRuns         string `json:"cicd:runs,omitempty" jsonschema:"enum=live,enum=history,enum=builds" jsonschema_description:"Which tab a CI/CD panel opens on: what runs now, the history of the runs, or the builds and releases (default live). The values local, remote and cd, saved before the panel's tabs changed, open the history or the builds"`

	EditorMinimapEnabled      bool    `json:"editor:minimapenabled,omitempty"`
	EditorStickyScrollEnabled bool    `json:"editor:stickyscrollenabled,omitempty"`
	EditorWordWrap            bool    `json:"editor:wordwrap,omitempty"`
	EditorFontSize            float64 `json:"editor:fontsize,omitempty"`
	EditorInlineDiff          bool    `json:"editor:inlinediff,omitempty"`

	WebClear               bool   `json:"web:*,omitempty"`
	WebOpenLinksInternally bool   `json:"web:openlinksinternally,omitempty"`
	WebDefaultUrl          string `json:"web:defaulturl,omitempty"`
	WebDefaultSearch       string `json:"web:defaultsearch,omitempty"`

	// MOLTENTERM-PATCH (#206): pages handed off to the user's installed Chromium browser (FR-BRW-002, pkg/molten/browsers).
	BrowserInstalled string            `json:"browser:installed,omitempty" jsonschema_description:"The installed Chromium browser pages are handed off to: brave, chrome, edge, arc, vivaldi, opera, chromium, or the path of its app bundle (macOS) or desktop entry (Linux); empty uses the first one found"`
	BrowserDefault   string            `json:"browser:default,omitempty" jsonschema_description:"Where web pages open by default: app (MoltenTerm's browser panel) installed (the installed browser) or a browser id"`
	BrowserSites     map[string]string `json:"browser:sites,omitempty" jsonschema_description:"Per-site engine, host (subdomains included) to app, installed or a browser id"`
	// MOLTENTERM-PATCH (#301): site permissions of the agents in the browser panel (FR-BRW-009, pkg/molten/browseragent).
	BrowserAgentSites map[string]string `json:"browser:agentsites,omitempty" jsonschema_description:"Sites agents may use in the browser panel: a site (registrable domain, or host:port for localhost and IP addresses) to allow or block; set from the panel's permission bar, Block wins"`
	// MOLTENTERM-PATCH (#1984): the sensitive frames whose clicks the user allowed permanently (FR-BRW-010).
	BrowserAgentFrameConsents map[string]string `json:"browser:agentframeconsents,omitempty" jsonschema_description:"Sensitive frames whose clicks are allowed without asking again: the site and normalized frame source to allow; set from the sensitive-frame bar, never by a terminal"`
	// MOLTENTERM-PATCH (#1992): where the downloads of web pages are saved (FR-MC-019 AC12).
	BrowserDownloadAsk bool `json:"browser:downloadask,omitempty" jsonschema_description:"Ask where to save each download of a web page; off (the default) saves it straight to the system Downloads folder with no dialog"`
	// MOLTENTERM-PATCH (#663): what pages of the browser panel may use (camera, microphone, location, notifications).
	BrowserSitePermissions map[string]map[string]string `json:"browser:sitepermissions,omitempty" jsonschema_description:"What each site in the browser panel may use: a host (with its port) to a map of camera, microphone, location or notifications to allow or block; set from the panel's permission bar"`
	// MOLTENTERM-PATCH (#1979): the client certificate the user picked for a site (FR-BRW-016).
	BrowserClientCertificates map[string]string `json:"browser:clientcertificates,omitempty" jsonschema_description:"The client certificate each site in the browser panel gets: a host (with its port) to the fingerprint of the certificate the user picked, or none to go without one; set from the panel's certificate bar"`
	// MOLTENTERM-PATCH (#1978): files a terminal may open in the browser panel without asking (FR-BRW-014).
	BrowserLocalPages map[string]string `json:"browser:localpages,omitempty" jsonschema_description:"Files from this computer that terminals and agents may open in the browser panel without asking: an absolute path to allow; set from the panel's question, never by a terminal"`

	AutoUpdateClear         bool    `json:"autoupdate:*,omitempty"`
	AutoUpdateEnabled       bool    `json:"autoupdate:enabled,omitempty"`
	AutoUpdateIntervalMs    float64 `json:"autoupdate:intervalms,omitempty"`
	AutoUpdateInstallOnQuit bool    `json:"autoupdate:installonquit,omitempty"`
	AutoUpdateChannel       string  `json:"autoupdate:channel,omitempty"`

	MarkdownFontSize      float64 `json:"markdown:fontsize,omitempty"`
	MarkdownFixedFontSize float64 `json:"markdown:fixedfontsize,omitempty"`

	PreviewShowHiddenFiles *bool  `json:"preview:showhiddenfiles,omitempty"`
	PreviewDefaultSort     string `json:"preview:defaultsort,omitempty" jsonschema:"enum=name,enum=type,enum=modtime"` // MOLTENTERM-PATCH (#1626): type

	TabPreset       string `json:"tab:preset,omitempty"`
	TabConfirmClose bool   `json:"tab:confirmclose,omitempty"`
	TabBackground   string `json:"tab:background,omitempty"`

	// MOLTENTERM-PATCH (#255, #354, #368): the tab bars' close button closes after a press-and-hold (FR-SHELL-025, frontend/moltenterm-shell/hold-to-close.tsx).
	// The rail pencil shared the gesture from #354 until #368, which made it a simple click again (FR-SHELL-030).
	TabHoldToClose   *bool  `json:"tab:holdtoclose,omitempty" jsonschema_description:"Closing a tab with its close button takes a press-and-hold; false closes it on a single click"`
	TabHoldToCloseMs *int64 `json:"tab:holdtoclosems,omitempty" jsonschema_description:"How long a tab's close button is held before it closes the tab, in milliseconds (200 to 2000)"`

	// MOLTENTERM-PATCH (#276, #493, #2089): keep-awake (FR-SHELL-023, pkg/molten/keepawake). Two activation modes, Manual
	// (a workspace's switch, held in the keeper) and Automatic (power:automatic), and a configuration: what counts as
	// work, the grace delay and what a terminal's request gets. power:sleeppolicy is the setting they replace; it is
	// read once at startup to migrate (MigratePowerSettings) and never written again.
	PowerSleepPolicy      string `json:"power:sleeppolicy,omitempty" jsonschema:"enum=allow,enum=untilworkends,enum=letsleep" jsonschema_description:"Replaced by power:automatic and power:terminalrequests; MoltenTerm moves its value to them at startup and removes it"`
	PowerAutomatic        bool   `json:"power:automatic,omitempty" jsonschema_description:"Automatic keep-awake: while any agent works on this computer, MoltenTerm keeps it awake itself and releases it after the grace delay (power:graceminutes). The display may always sleep"`
	PowerGraceMinutes     *int64 `json:"power:graceminutes,omitempty" jsonschema:"enum=1,enum=2,enum=5,enum=10,enum=15" jsonschema_description:"Minutes the computer stays awake after the last work stopped (1, 2, 5, 10 or 15); 2 when unset"`
	PowerWorkAgents       *bool  `json:"power:workagents,omitempty" jsonschema_description:"An agent at work, or still busy with background subagents or commands after its turn, counts as work; true when unset"`
	PowerWorkCommands     *bool  `json:"power:workcommands,omitempty" jsonschema_description:"A foreground command in a terminal that is not an idle shell counts as work; true when unset"`
	PowerWorkProjects     *bool  `json:"power:workprojects,omitempty" jsonschema_description:"A Mission Control run of a project counts as work; true when unset"`
	PowerTerminalRequests string `json:"power:terminalrequests,omitempty" jsonschema:"enum=always,enum=never" jsonschema_description:"What happens when a program in a terminal asks to keep the computer awake (caffeinate, systemd-inhibit). always: their blocks go through. never: their blocks are stopped and the computer sleeps as planned. Unset: the first request asks"`

	// MOLTENTERM-PATCH (#1183): the workspace sidebar replaces the tab bar, the rail and the status bar (FR-SHELL-079, frontend/moltenterm-shell/sidebar).
	ShellWorkspaceSidebar *bool `json:"shell:workspacesidebar,omitempty" jsonschema_description:"Each workspace's sidebar on the left replaces the tab bar, the workspace rail and the status bar; false brings the tab bar, the rail and the status bar back"`

	// MOLTENTERM-PATCH (#1232): what a new view opens, and the favourites of its chooser (FR-SHELL-089, frontend/moltenterm-shell/newview).
	AppNewViewOpen      string   `json:"app:newviewopen,omitempty" jsonschema_description:"What a new view opens: unset shows the chooser (favourites on top, the launcher's full list below); a launcher entry id opens it directly, such as panel:defwidget@terminal for a terminal or agent:<preset> for an agent"`
	AppNewViewFavorites []string `json:"app:newviewfavorites,omitempty" jsonschema_description:"The 2 to 4 favourites of the new view chooser, in order, as launcher entry ids (panel:defwidget@terminal, panel:defwidget@web, agent:<preset>...); each opens directly with Option+Cmd+1 to 4 (Alt+Shift+1 to 4 off macOS). Unset: Terminal and Web page"`

	// MOLTENTERM-PATCH (#1305): the views a new workspace starts with (FR-SHELL-092, pkg/wcore/moltenterm_workspaceviews.go).
	AppNewWorkspaceViews []NewWorkspaceViewType `json:"app:newworkspaceviews,omitempty" jsonschema_description:"The views a workspace created from now on starts with, pinned in that workspace and opened the first time they are shown: each has a name (or namekey, a dictionary key shown in the interface language) and its panels in order, among agent, terminal, browser, files, project, integration, cicd and linemap. Agents go on the left, the other panels on the right. An empty list gives no view; existing workspaces never change"`

	// MOLTENTERM-PATCH (#450): tab views about to be shown and the hot spare load at the foreground priority (FR-PERF-004, emain/moltenterm-tabview-priority.ts).
	MoltentermTabViewPriority *bool `json:"moltenterm:tabviewpriority,omitempty" jsonschema_description:"Tab views being opened and the hot spare load at the same scheduling priority as the view on screen, so a busy machine cannot starve them; false restores the previous behaviour (Chromium backgrounds them)"`

	// MOLTENTERM-PATCH (#454): hidden tab view budget and real hiding (FR-PERF-008, emain/moltenterm-tabview-budget.ts).
	MoltentermTabViewBudget    *bool `json:"moltenterm:tabviewbudget,omitempty" jsonschema_description:"Tab views of the workspaces not on screen are really hidden and at most moltenterm:hiddentabviews of them stay loaded (least recently used destroyed first, a workspace with a working agent kept); false restores the previous behaviour (up to window:maxtabcachesize views kept off-screen and shown)"`
	MoltentermHiddenTabViews   int   `json:"moltenterm:hiddentabviews,omitempty" jsonschema:"minimum=1,maximum=10" jsonschema_description:"How many hidden tab views stay loaded so that switching back to them is instant (1 to 10, default 3)"`
	MoltentermHiddenTabViewsMb int   `json:"moltenterm:hiddentabviewsmb,omitempty" jsonschema:"minimum=200,maximum=8000" jsonschema_description:"Memory the hidden tab views may use together, in MB, before the least recently used is destroyed (200 to 8000, default 1200)"`

	// MOLTENTERM-PATCH (#461): the tab view host's behaviour changes (FR-PERF-015, emain/moltenterm-tabview-host.ts).
	MoltentermTabViewHost *bool `json:"moltenterm:tabviewhost,omitempty" jsonschema_description:"A new tab renders off-screen and replaces the tab on screen once ready, with a pending state if it is slow; a tab view that does not render is only rebuilt while its window is focused and in use; dev builds stop on an invalid tab view transition. tab views are only evicted while hidden, never shown once destroyed, and never shared by two windows. false restores the previous behaviour (a new tab shown at once while it loads, the paint check whatever the window's state, the previous evictions and reuse, invalid transitions only logged)"`

	// MOLTENTERM-PATCH (#459): hidden browser pages frozen and discarded (FR-PERF-013, emain/moltenterm-webview-lifecycle.ts).
	MoltentermHiddenPageFreeze     *bool    `json:"moltenterm:hiddenpagefreeze,omitempty" jsonschema_description:"A browser panel page not on screen is frozen after a few seconds (no timers, frames or network callbacks) and resumes when shown; pages an agent drives, that play audio or whose DevTools are open keep running. false turns freezing off"`
	MoltentermHiddenPageDiscardMin *float64 `json:"moltenterm:hiddenpagediscardmin,omitempty" jsonschema:"minimum=0,maximum=1440" jsonschema_description:"Minutes a browser panel page stays loaded while not on screen; past that it is unloaded and reloads at its URL and scroll position when shown (default 10, 0 never). Pages an agent drives, that play audio or hold unsaved input are kept"`

	// MOLTENTERM-PATCH (#188): the notification of a newer release (FR-REL-005, emain/moltenterm-release-feed.ts).
	MoltentermReleaseNotify *bool `json:"moltenterm:releasenotify,omitempty" jsonschema_description:"A release build asks GitHub at start, at most once a day, whether a newer release of its channel is out, and says so once with its notes and a download link; false never asks. Golds and dev builds never ask"`
	// MOLTENTERM-PATCH (#948): whether release candidates are offered, whatever build was installed first (FR-REL-005).
	MoltentermReleaseCandidates bool `json:"moltenterm:releasecandidates,omitempty" jsonschema_description:"Also offer release candidates (previews of the next version, possibly less stable) besides public releases. Off by default: only public releases are offered, also to a release candidate install, which moves to the next newer public release and is never downgraded. Applies at the next check"`

	// MOLTENTERM-PATCH (#489): a close that would stop what runs in a terminal asks first (FR-SHELL-061, frontend/moltenterm-shell/busy-close*.ts).
	MoltentermConfirmBusyClose *bool `json:"moltenterm:confirmbusyclose,omitempty" jsonschema_description:"Closing a pane, a tab or replacing a terminal in which something runs (a coding agent, even idle, or a command other than the shell) asks first and names what would stop; false closes at once as before (the worktree and Sessions confirmations still ask)"`

	// MOLTENTERM-PATCH (#1335): the opt-in sidebar tint of theme Coulée (FR-SHELL-115, frontend/moltenterm-shell/sidebar-tint.ts).
	MoltentermSidebarTint bool `json:"moltenterm:sidebartint,omitempty" jsonschema_description:"Tint the sidebar with the workspace's colour. Off: the sidebar is the same warm grey in every workspace, and the workspace colour shows only on its place cues (the strip at the top of the sidebar, the bar beside its name, the active view's underline and its dot)"`

	// MOLTENTERM-PATCH (#1409): the sidebar's heat while agents work (FR-SHELL-122, frontend/moltenterm-shell/sidebar/sidebar-heat.tsx).
	MoltentermSidebarHeat *bool `json:"moltenterm:sidebarheat,omitempty" jsonschema_description:"While agents of the workspace work, a faint heat rises in the free space at the bottom of the sidebar, stronger with more working agents. On when unset; false removes it. Reduced motion removes it too"`

	// MOLTENTERM-PATCH (#1883): the foreman's bubble, the pennant and the hover peek (FR-BOSS-001, frontend/moltenterm-shell/boss).
	BossName           string `json:"boss:name,omitempty" jsonschema_description:"The name of the foreman whose avatar shows what waits across every workspace: 1 to 24 characters, Brokk when unset. His tooltip, his card, his menus and his settings use it"`
	BossShow           *bool  `json:"boss:show,omitempty" jsonschema_description:"Show the foreman's avatar in the title bar of every window. On when unset; false shows no avatar and he never comes"`
	BossCollapseOnType *bool  `json:"boss:collapseontype,omitempty" jsonschema_description:"Obsolete since the bubble was replaced by the title-bar avatar, which is never over a terminal: nothing reads it"`

	// MOLTENTERM-PATCH (#2001): when Brokk comes to fetch the developer (FR-BOSS-009, frontend/moltenterm-shell/boss/brokk-visit-events.ts).
	BossVisitSecurity string `json:"boss:visitsecurity,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What a security alert on a dependency (high or critical) does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Vient when unset"`
	BossVisitBlocked  string `json:"boss:visitblocked,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What an agent blocked waiting for you for longer than boss:blockedmin does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Vient when unset"`
	BossVisitError    string `json:"boss:visiterror,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What an agent stopped on an error does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitCi       string `json:"boss:visitci,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What a failed CI on your pull request does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitReady    string `json:"boss:visitready,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What a pull request ready to merge does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitFinished string `json:"boss:visitfinished,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What an agent that finished its work does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitDownload string `json:"boss:visitdownload,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What a download that finished or failed does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitUpdate   string `json:"boss:visitupdate,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What an update that is available does: vient, Brokk comes to fetch you; badge, only the badge counts it; rien, it is ignored. Badge when unset"`
	BossVisitUsage    string `json:"boss:visitusage,omitempty" jsonschema:"enum=vient,enum=badge,enum=rien" jsonschema_description:"What a plan usage above 90 % does: vient, Brokk comes to fetch you; rien, it is ignored. It has no card to count, so badge reads as rien (#2213). Rien when unset"`
	BossBlockedMin    *int64 `json:"boss:blockedmin,omitempty" jsonschema:"enum=2,enum=5,enum=10,enum=15" jsonschema_description:"Minutes an agent may wait for you before it counts as blocked and Brokk may come (2, 5, 10 or 15). 5 when unset; after three times as long it is a grave visit"`
	BossQuiet         *bool  `json:"boss:quiet,omitempty" jsonschema_description:"Quiet hours: between boss:quietfrom and boss:quietto Brokk does not come, only the badge changes. On when unset"`
	BossQuietFrom     string `json:"boss:quietfrom,omitempty" jsonschema_description:"When the quiet hours begin, as HH:MM on the local clock. 22:00 when unset or invalid"`
	BossQuietTo       string `json:"boss:quietto,omitempty" jsonschema_description:"When the quiet hours end, as HH:MM on the local clock. 08:00 when unset or invalid"`
	BossNeverCome     bool   `json:"boss:nevercome,omitempty" jsonschema_description:"Brokk never comes to fetch you, whatever the events are set to: only the badge counts. Off when unset"`

	// MOLTENTERM-PATCH (#2203): how near Brokk stands (FR-BOSS-009, AC75, frontend/moltenterm-shell/boss/brokk-colleague.ts).
	BossProximity string `json:"boss:proximity,omitempty" jsonschema:"enum=discreet,enum=colleague" jsonschema_description:"How near Brokk stands. discreet: only the events that matter, no moments and no model call; colleague: he says hello, suggests breaks and lets you know in the evening, and his model may phrase them. Colleague when unset"`

	// MOLTENTERM-PATCH (#2941): Brokk's tips (FR-BOSS-015, frontend/moltenterm-shell/boss/brokk-tips.ts).
	BossTips *bool `json:"boss:tips,omitempty" jsonschema_description:"Now and then a MoltenTerm tip in Brokk's bubble, at most one a day. On when unset; false shows no tip"`

	// MOLTENTERM-PATCH (#3069): the conversation view of an agent's session (FR-CONV-002, frontend/moltenterm-shell/conversation).
	ConversationPreview bool `json:"conversation:preview,omitempty" jsonschema_description:"A preview while it is built: a terminal that runs Claude Code gets a Terminal and Conversation switch in its header, and Conversation shows the agent's session as a conversation that follows it live, from which you can write to the agent. Off when unset"`
	// MOLTENTERM-PATCH (#3068): the look a terminal opens with, per agent (FR-CONV-001); a terminal keeps the look it was last given.
	AgentConversation []string `json:"agent:conversation,omitempty" jsonschema_description:"Agents (claude) whose terminal opens as a conversation instead of the terminal, while conversation:preview is on. A terminal keeps the look it was last given; the others open as the terminal"`

	// MOLTENTERM-PATCH (#2341): the developer's choice over which providers Brokk's usage grid shows (FR-BOSS-009, AC97, frontend/moltenterm-shell/boss/brokk-usage-model.ts).
	BossUsageShow []string `json:"boss:usageshow,omitempty" jsonschema_description:"Coding agents (claude, codex) that Brokk's usage grid always shows, even when they were not used for 7 days and their plan is not paid. Set from a row's menu in the grid and from the Not used lately list"`
	BossUsageHide []string `json:"boss:usagehide,omitempty" jsonschema_description:"Coding agents (claude, codex) that Brokk's usage grid never shows, even on a paid plan. Set from a row's menu in the grid"`

	// MOLTENTERM-PATCH (#2246, #2320): where the brainstorms with Brokk are saved (FR-BOSS-010, DS-BOSS-010, pkg/molten/brainstorm).
	BossBrainstormsDir string `json:"boss:brainstormsdir,omitempty" jsonschema_description:"The folder where the brainstorms with Brokk are saved, one folder per idea. ~/MoltenTerm/Brainstorms when unset"`

	// MOLTENTERM-PATCH (#2250, #2320): the parent folder of the last project a brainstorm became (FR-BOSS-010 AC15, pkg/molten/brainstorm/project.go).
	BossProjectsDir string `json:"boss:projectsdir,omitempty" jsonschema_description:"The parent folder where a clear brainstorm with Brokk becomes a project, chosen on the project card and then remembered. Each project still asks for its click"`

	// MOLTENTERM-PATCH (#2257): Brokk's agent's permission requests approved without asking (pkg/molten/brokksession/permit.go).
	BossAutoApprove bool `json:"boss:autoapprove,omitempty" jsonschema_description:"Approve without asking the requests of Brokk's agent that stay in his own folder (reading and editing his files, simple read-only commands, git status, diff, log, show, tests), each one shown as a line in his talk window; everything else still asks. Counts only once confirmed in MoltenTerm's settings. Off when unset"`

	// MOLTENTERM-PATCH (#2431): the days of recent use that put an installed agent in use (frontend/moltenterm-shell/agent-info/providers-in-use.ts).
	MoltentermProvidersUseDays *int64 `json:"moltenterm:providersusedays,omitempty" jsonschema_description:"The days of recent use that put an installed agent in use: it leads the agent lists and Brokk's usage gauges, the others are folded under Other agents and hidden from the gauges. 7 when unset"`

	// MOLTENTERM-PATCH (#2773): the budget of heavy work and of agents, by hand when the formula is too strict or too loose (FR-SHELL-161, pkg/molten/resources).
	// Pointers: unset is automatic, and so is the word auto or any value out of range, since a number of another type is skipped on read.
	MoltenResourcesReserveCores *int64 `json:"molten:resources:reservecores,omitempty" jsonschema:"minimum=1,maximum=32" jsonschema_description:"The processor cores MoltenTerm keeps for your own apps before it budgets heavy work (1 to 32, and fewer than this computer has). Unset, auto or out of range: a quarter of the cores, at least 2"`
	MoltenResourcesReserveMem   *int64 `json:"molten:resources:reservemem,omitempty" jsonschema:"minimum=1,maximum=512" jsonschema_description:"The memory MoltenTerm keeps for your own apps before it budgets heavy work, in GiB (1 to 512, and less than this computer has). Unset, auto or out of range: a fifth of the memory, at least 4 GiB"`
	MoltenResourcesSlots        *int64 `json:"molten:resources:slots,omitempty" jsonschema:"minimum=1,maximum=8" jsonschema_description:"How many heavy commands (full test suites, builds, browser tests) may run at once (1 to 8). A number wins over the formula, never below 1. Unset, auto or out of range: worked out from the cores and the memory"`
	MoltenResourcesAgents       *int64 `json:"molten:resources:agents,omitempty" jsonschema:"minimum=1,maximum=32" jsonschema_description:"How many agents may work at once (1 to 32). A number wins over the formula. Unset, auto or out of range: worked out from the heavy-work places, the memory and what this computer learned of your agents"`
	MoltenResourcesFreeIdle     *bool  `json:"molten:resources:freeidle,omitempty" jsonschema_description:"Free a heavy-work slot by itself once its command did nothing for 30 minutes while another run waits for it. The command is never stopped. Unset: on"`

	// MOLTENTERM-PATCH (#1407): the molten reveal of a settings block opened in the library (FR-SHELL-088, frontend/moltenterm-shell/library/settings-reveal.ts).
	MoltentermSettingsReveal *bool `json:"moltenterm:settingsreveal,omitempty" jsonschema_description:"A settings block opened in the library is revealed by molten flows that cool and break open, under 700 ms; false, or reduced motion, fades it in instead"`

	// MOLTENTERM-PATCH (#1341): the opt-in light theme of theme Coulée (FR-SHELL-121, frontend/moltenterm-shell/app-theme.ts, emain/moltenterm-theme.ts).
	MoltentermTheme string `json:"moltenterm:theme,omitempty" jsonschema:"enum=dark,enum=light,enum=system" jsonschema_description:"The interface's theme. dark (the default when unset), light, or system to follow the computer's light or dark setting. Terminals keep their own terminal theme, dark by default, in every interface theme"`

	// MOLTENTERM-PATCH (#615, #733, #1654): when a tab switches to 360 view (FR-SHELL-066, frontend/moltenterm-shell/view360/view360-decision.ts).
	MoltentermView360 string `json:"moltenterm:view360,omitempty" jsonschema:"enum=auto,enum=grid,enum=always" jsonschema_description:"When a tab with several columns shows in 360 view (its first column fixed, the other panels on a carpet that scrolls sideways). auto: beyond the screen's column threshold or when a panel would fall under its readable width, back when everything fits again. grid (Keep the grid): the panels stay side by side, only columns that cannot fit even at their readable widths still switch. always: every tab with several columns. Unset behaves as auto and asks once which to keep: a view that never was in 360 view is offered the choice, with a number of visible panels, when it first goes beyond the threshold (#2180), and any other view at its first automatic switch; a stored never reads as auto. A tab's own 360 button also turns it on on demand"`

	// MOLTENTERM-PATCH (#2180): the number of visible panels a view gets when it switches by itself under auto (FR-SHELL-066 AC11, frontend/moltenterm-shell/view360/view360-offer.ts).
	MoltentermView360Places string `json:"moltenterm:view360places,omitempty" jsonschema:"enum=1,enum=2,enum=3" jsonschema_description:"With the 360 view setting on auto: how many panels stay visible on the right of the first column (360 × N) when a view goes beyond the screen's column threshold (1, 2 or 3; a string, as the settings choices are). Unset: the plain 360 view. The first-time offer's check, Do the same in every view, stores it"`

	// MOLTENTERM-PATCH (#808): outside term:* so live accessibility never reconstructs a terminal.
	MoltentermTerminalScreenReader string `json:"moltenterm:terminalscreenreader,omitempty" jsonschema:"enum=auto,enum=on,enum=off" jsonschema_description:"Terminal screen reader support: auto follows system detection on macOS and Windows; on or off overrides detection. Applies immediately to existing terminals without restarting sessions. On is available when automatic detection is unavailable"`

	// MOLTENTERM-PATCH (#845): the coding agent MoltenTerm starts, by default for every project (pkg/molten/agentchoice).
	MoltentermCodingAgent string `json:"moltenterm:codingagent,omitempty" jsonschema:"enum=claude,enum=codex,enum=kimi" jsonschema_description:"The coding agent MoltenTerm starts on its own (reviews: investigate, rebase, restart work, batch merge, the assisted review; the release notes; the companion's Start the agent here) when a project chose none in a panel's options: claude (Claude Code), codex (Codex) or kimi (Kimi Code). Unset: the first installed of Claude Code, then Codex. A chosen agent that is not installed is reported, never replaced"`

	// MOLTENTERM-PATCH (#1758): the Integration panel's sort and folded sections, the same in every view and after a restart (frontend/moltenterm-shell/reviews/reviews-order-store.ts).
	MoltentermReviewsSort  string          `json:"moltenterm:reviewssort,omitempty" jsonschema:"enum=state,enum=merge" jsonschema_description:"How the Integration panel sorts its pull requests: state (by state, the default when unset) or merge (the suggested merge order, which reruns the fewest CI runs). Set by the panel's switch"`
	MoltentermReviewsFolds map[string]bool `json:"moltenterm:reviewsfolds,omitempty" jsonschema_description:"The Integration panel's sections the developer opened (true) or folded (false), by section: yours, ready, agents, blocked, waiting, notes, leftovers, upcoming, merged. A section not listed follows its default. Set by the sections' headers"`

	// MOLTENTERM-PATCH (#2697, #2747): obsolete since #2747, which drew the actions as a block that is always shown. A saved value stays valid, and nothing reads it.
	MoltentermCicdActions map[string]bool `json:"moltenterm:cicdactions,omitempty" jsonschema_description:"Obsolete since #2747: the CI/CD panel's Actions list is always shown; nothing reads it"`

	// MOLTENTERM-PATCH (#2747): the CI/CD panel's live blocks the developer folded, the same in every view and after a restart (frontend/moltenterm-shell/mission/cicd-live-folds.ts).
	MoltentermCicdFolds map[string]bool `json:"moltenterm:cicdfolds,omitempty" jsonschema_description:"The CI/CD panel's live blocks the developer folded (false), by block: running, waiting, recent. A block not listed is open. Set by the blocks' label chips"`

	// MOLTENTERM-PATCH (#1763): the Settings screen's last tab and the materials seen per project, kept after a restart (frontend/moltenterm-shell/library/library-prefs.ts).
	MoltentermSettingsTab   string           `json:"moltenterm:settingstab,omitempty" jsonschema_description:"The tab the Settings screen opens on: the one the developer chose last (overview when unset). Set by the screen's tabs"`
	MoltentermMaterialsSeen map[string]int64 `json:"moltenterm:materialsseen,omitempty" jsonschema_description:"When the developer last saw each project's materials, by project, in milliseconds since 1970: newer materials are counted as new in the library. Set by opening the materials section"`

	// MOLTENTERM-PATCH (#2310): the share of a web page panel its docked developer tools take, the same for every panel and after a restart (frontend/moltenterm-shell/browser/browser-inspector.ts).
	MoltentermBrowserInspectorSize float64 `json:"moltenterm:browserinspectorsize,omitempty" jsonschema_description:"The share of a web page panel's page area its docked developer tools take, from 0.15 to 0.85 (0.4 when unset or out of range). Set by dragging the tools' divider"`

	// MOLTENTERM-PATCH (#2312): the note about the default search engine, shown once (frontend/moltenterm-shell/browser/search-engine.ts).
	MoltentermSearchEngineNote bool `json:"moltenterm:searchenginenote,omitempty" jsonschema_description:"Whether the one-time note about the default search engine was shown in a web page panel (Searches use Brave Search, with a way to change it). Set by the panel the first time it shows the note"`

	// MOLTENTERM-PATCH (#2537): the comment mode's first-use hint, shown once (frontend/moltenterm-shell/browser/annotate-layer.tsx).
	MoltentermAnnotateHint bool `json:"moltenterm:annotatehint,omitempty" jsonschema_description:"Whether the comment mode of a web page panel already showed its first-use hint (Draw, frame or click an element to comment on it. Escape to leave). Set by the mode the first time it starts"`

	// MOLTENTERM-PATCH (#3128): whether the technical summary of the Validate window's Explanation step is open, kept for the next pull requests (frontend/moltenterm-shell/review/review-validate-prefs.ts).
	MoltentermValidateTech bool `json:"moltenterm:validatetech,omitempty" jsonschema_description:"Whether the technical summary of the Validate window's Explanation step is open (true) or folded (unset, the default). Set by the summary's header; kept for the next pull requests"`

	WidgetClear    bool  `json:"widget:*,omitempty"`
	WidgetShowHelp *bool `json:"widget:showhelp,omitempty"`

	WindowClear                         bool     `json:"window:*,omitempty"`
	WindowFullscreenOnLaunch            bool     `json:"window:fullscreenonlaunch,omitempty"`
	WindowTransparent                   bool     `json:"window:transparent,omitempty"`
	WindowBlur                          bool     `json:"window:blur,omitempty"`
	WindowOpacity                       *float64 `json:"window:opacity,omitempty"`
	WindowTexture                       string   `json:"window:texture,omitempty"` // MOLTENTERM-PATCH (#1629): the global layer of the window look carries a texture (FR-SHELL-091)
	WindowTextureIntensity              *float64 `json:"window:textureintensity,omitempty"`
	WindowBgColor                       string   `json:"window:bgcolor,omitempty"`
	WindowReducedMotion                 bool     `json:"window:reducedmotion,omitempty"`
	WindowTileGapSize                   *int64   `json:"window:tilegapsize,omitempty"`
	WindowShowMenuBar                   bool     `json:"window:showmenubar,omitempty"`
	WindowNativeTitleBar                bool     `json:"window:nativetitlebar,omitempty"`
	WindowDisableHardwareAcceleration   bool     `json:"window:disablehardwareacceleration,omitempty"`
	WindowMaxTabCacheSize               int      `json:"window:maxtabcachesize,omitempty"`
	WindowMagnifiedBlockOpacity         *float64 `json:"window:magnifiedblockopacity,omitempty"`
	WindowMagnifiedBlockSize            *float64 `json:"window:magnifiedblocksize,omitempty"`
	WindowMagnifiedBlockBlurPrimaryPx   *int64   `json:"window:magnifiedblockblurprimarypx,omitempty"`
	WindowMagnifiedBlockBlurSecondaryPx *int64   `json:"window:magnifiedblockblursecondarypx,omitempty"`
	WindowConfirmClose                  bool     `json:"window:confirmclose,omitempty"`
	WindowSaveLastWindow                bool     `json:"window:savelastwindow,omitempty"`
	WindowDimensions                    string   `json:"window:dimensions,omitempty"`
	WindowZoom                          *float64 `json:"window:zoom,omitempty"`

	TelemetryClear   bool `json:"telemetry:*,omitempty"`
	TelemetryEnabled bool `json:"telemetry:enabled,omitempty"`

	ConnClear                bool    `json:"conn:*,omitempty"`
	ConnAskBeforeWshInstall  *bool   `json:"conn:askbeforewshinstall,omitempty"`
	ConnWshEnabled           bool    `json:"conn:wshenabled,omitempty"`
	ConnLocalHostnameDisplay *string `json:"conn:localhostdisplayname,omitempty"`

	DebugClear               bool `json:"debug:*,omitempty"`
	DebugPprofPort           *int `json:"debug:pprofport,omitempty"`
	DebugPprofMemProfileRate *int `json:"debug:pprofmemprofilerate,omitempty"`
	DebugWebGlStatus         bool `json:"debug:webglstatus,omitempty"`

	TsunamiClear          bool   `json:"tsunami:*,omitempty"`
	TsunamiScaffoldPath   string `json:"tsunami:scaffoldpath,omitempty"`
	TsunamiSdkReplacePath string `json:"tsunami:sdkreplacepath,omitempty"`
	TsunamiSdkVersion     string `json:"tsunami:sdkversion,omitempty"`
	TsunamiGoPath         string `json:"tsunami:gopath,omitempty"`
}

func (s *SettingsType) GetAiSettings() *AiSettingsType {
	return &AiSettingsType{
		AiClear:         s.AiClear,
		AiPreset:        s.AiPreset,
		AiApiType:       s.AiApiType,
		AiBaseURL:       s.AiBaseURL,
		AiApiToken:      s.AiApiToken,
		AiName:          s.AiName,
		AiModel:         s.AiModel,
		AiOrgID:         s.AiOrgID,
		AIApiVersion:    s.AIApiVersion,
		AiMaxTokens:     s.AiMaxTokens,
		AiTimeoutMs:     s.AiTimeoutMs,
		AiProxyUrl:      s.AiProxyUrl,
		AiFontSize:      s.AiFontSize,
		AiFixedFontSize: s.AiFixedFontSize,
	}
}

func MergeAiSettings(settings ...*AiSettingsType) *AiSettingsType {
	result := &AiSettingsType{}

	for _, s := range settings {
		if s == nil {
			continue
		}

		// If this setting has AiClear=true, replace result with this entire setting
		if s.AiClear {
			result = s
			result.AiClear = false
			continue
		}

		// Merge non-empty values
		if s.AiPreset != "" {
			result.AiPreset = s.AiPreset
		}
		if s.AiApiType != "" {
			result.AiApiType = s.AiApiType
		}
		if s.AiBaseURL != "" {
			result.AiBaseURL = s.AiBaseURL
		}
		if s.AiApiToken != "" {
			result.AiApiToken = s.AiApiToken
		}
		if s.AiName != "" {
			result.AiName = s.AiName
		}
		if s.AiModel != "" {
			result.AiModel = s.AiModel
		}
		if s.AiOrgID != "" {
			result.AiOrgID = s.AiOrgID
		}
		if s.AIApiVersion != "" {
			result.AIApiVersion = s.AIApiVersion
		}
		if s.AiProxyUrl != "" {
			result.AiProxyUrl = s.AiProxyUrl
		}
		if s.AiMaxTokens != 0 {
			result.AiMaxTokens = s.AiMaxTokens
		}
		if s.AiTimeoutMs != 0 {
			result.AiTimeoutMs = s.AiTimeoutMs
		}
		if s.AiFontSize != 0 {
			result.AiFontSize = s.AiFontSize
		}
		if s.AiFixedFontSize != 0 {
			result.AiFixedFontSize = s.AiFixedFontSize
		}
		if s.DisplayName != "" {
			result.DisplayName = s.DisplayName
		}
		if s.DisplayOrder != 0 {
			result.DisplayOrder = s.DisplayOrder
		}
	}

	return result
}

type ConfigError struct {
	File string `json:"file"`
	Err  string `json:"err"`
}

type WebBookmark struct {
	Url          string  `json:"url"`
	Title        string  `json:"title,omitempty"`
	Icon         string  `json:"icon,omitempty"`
	IconColor    string  `json:"iconcolor,omitempty"`
	IconUrl      string  `json:"iconurl,omitempty"`
	DisplayOrder float64 `json:"display:order,omitempty"`
}

// Wave AI panel mode configuration (NEW)
type AIModeConfigType struct {
	DisplayName        string   `json:"display:name"`
	DisplayOrder       float64  `json:"display:order,omitempty"`
	DisplayIcon        string   `json:"display:icon,omitempty"`
	DisplayDescription string   `json:"display:description,omitempty"`
	Provider           string   `json:"ai:provider,omitempty" jsonschema:"enum=wave,enum=google,enum=groq,enum=openrouter,enum=nanogpt,enum=openai,enum=azure,enum=azure-legacy,enum=custom"`
	APIType            string   `json:"ai:apitype,omitempty" jsonschema:"enum=google-gemini,enum=openai-responses,enum=openai-chat"`
	Model              string   `json:"ai:model,omitempty"`
	ThinkingLevel      string   `json:"ai:thinkinglevel,omitempty" jsonschema:"enum=low,enum=medium,enum=high"`
	Verbosity          string   `json:"ai:verbosity,omitempty" jsonschema:"enum=low,enum=medium,enum=high,description=Text verbosity level (OpenAI Responses API only)"`
	Endpoint           string   `json:"ai:endpoint,omitempty"`
	ProxyURL           string   `json:"ai:proxyurl,omitempty"`
	AzureAPIVersion    string   `json:"ai:azureapiversion,omitempty"`
	APIToken           string   `json:"ai:apitoken,omitempty"`
	APITokenSecretName string   `json:"ai:apitokensecretname,omitempty"`
	AzureResourceName  string   `json:"ai:azureresourcename,omitempty"`
	AzureDeployment    string   `json:"ai:azuredeployment,omitempty"`
	Capabilities       []string `json:"ai:capabilities,omitempty" jsonschema:"enum=pdfs,enum=images,enum=tools"`
	SwitchCompat       []string `json:"ai:switchcompat,omitempty"`
	WaveAICloud        bool     `json:"waveai:cloud,omitempty"`
	WaveAIPremium      bool     `json:"waveai:premium,omitempty"`
}

type AIModeConfigUpdate struct {
	Configs map[string]AIModeConfigType `json:"configs"`
}

type WidgetConfigType struct {
	DisplayOrder  float64          `json:"display:order,omitempty"`
	DisplayHidden bool             `json:"display:hidden,omitempty"`
	Icon          string           `json:"icon,omitempty"`
	Color         string           `json:"color,omitempty"`
	Label         string           `json:"label,omitempty"`
	Description   string           `json:"description,omitempty"`
	Workspaces    []string         `json:"workspaces,omitempty"`
	Magnified     bool             `json:"magnified,omitempty"`
	BlockDef      waveobj.BlockDef `json:"blockdef"`
}

type BackgroundConfigType struct {
	Bg                  string  `json:"bg,omitempty" jsonschema_description:"CSS background property value"`
	BgOpacity           float64 `json:"bg:opacity,omitempty" jsonschema_description:"Background opacity (0.0-1.0)"`
	BgBlendMode         string  `json:"bg:blendmode,omitempty" jsonschema_description:"CSS background-blend-mode property value"`
	BgBorderColor       string  `json:"bg:bordercolor,omitempty" jsonschema_description:"Block frame border color"`
	BgActiveBorderColor string  `json:"bg:activebordercolor,omitempty" jsonschema_description:"Block frame focused border color"`
	DisplayName         string  `json:"display:name" jsonschema_description:"The name shown in the context menu"`
	DisplayOrder        float64 `json:"display:order,omitempty" jsonschema_description:"Determines the order of the background in the context menu"`
}

type MimeTypeConfigType struct {
	Icon  string `json:"icon"`
	Color string `json:"color"`
}

type TermThemeType struct {
	DisplayName         string  `json:"display:name"`
	DisplayOrder        float64 `json:"display:order"`
	Black               string  `json:"black"`
	Red                 string  `json:"red"`
	Green               string  `json:"green"`
	Yellow              string  `json:"yellow"`
	Blue                string  `json:"blue"`
	Magenta             string  `json:"magenta"`
	Cyan                string  `json:"cyan"`
	White               string  `json:"white"`
	BrightBlack         string  `json:"brightBlack"`
	BrightRed           string  `json:"brightRed"`
	BrightGreen         string  `json:"brightGreen"`
	BrightYellow        string  `json:"brightYellow"`
	BrightBlue          string  `json:"brightBlue"`
	BrightMagenta       string  `json:"brightMagenta"`
	BrightCyan          string  `json:"brightCyan"`
	BrightWhite         string  `json:"brightWhite"`
	Gray                string  `json:"gray"`
	CmdText             string  `json:"cmdtext"`
	Foreground          string  `json:"foreground"`
	SelectionBackground string  `json:"selectionBackground"`
	Background          string  `json:"background"`
	Cursor              string  `json:"cursor"`
}

type FullConfigType struct {
	Settings       SettingsType                    `json:"settings" merge:"meta"`
	MimeTypes      map[string]MimeTypeConfigType   `json:"mimetypes"`
	DefaultWidgets map[string]WidgetConfigType     `json:"defaultwidgets"`
	Widgets        map[string]WidgetConfigType     `json:"widgets"`
	Presets        map[string]waveobj.MetaMapType  `json:"presets"`
	Backgrounds    map[string]BackgroundConfigType `json:"backgrounds"`
	TermThemes     map[string]TermThemeType        `json:"termthemes"`
	Connections    map[string]ConnKeywords         `json:"connections"`
	Bookmarks      map[string]WebBookmark          `json:"bookmarks"`
	WaveAIModes    map[string]AIModeConfigType     `json:"waveai"`
	ConfigErrors   []ConfigError                   `json:"configerrors" configfile:"-"`
	Version        string                          `json:"version" configfile:"-"`
	BuildTime      string                          `json:"buildtime" configfile:"-"`
}

type ConnKeywords struct {
	ConnWshEnabled          *bool  `json:"conn:wshenabled,omitempty"`
	ConnAskBeforeWshInstall *bool  `json:"conn:askbeforewshinstall,omitempty"`
	ConnWshPath             string `json:"conn:wshpath,omitempty"`
	ConnShellPath           string `json:"conn:shellpath,omitempty"`
	ConnIgnoreSshConfig     *bool  `json:"conn:ignoresshconfig,omitempty"`

	DisplayHidden *bool   `json:"display:hidden,omitempty"`
	DisplayOrder  float32 `json:"display:order,omitempty"`

	TermClear      bool    `json:"term:*,omitempty"`
	TermFontSize   float64 `json:"term:fontsize,omitempty"`
	TermFontFamily string  `json:"term:fontfamily,omitempty"`
	TermTheme      string  `json:"term:theme,omitempty"`
	TermDurable    *bool   `json:"term:durable,omitempty"`

	CmdEnv            map[string]string `json:"cmd:env,omitempty"`
	CmdInitScript     string            `json:"cmd:initscript,omitempty"`
	CmdInitScriptSh   string            `json:"cmd:initscript.sh,omitempty"`
	CmdInitScriptBash string            `json:"cmd:initscript.bash,omitempty"`
	CmdInitScriptZsh  string            `json:"cmd:initscript.zsh,omitempty"`
	CmdInitScriptPwsh string            `json:"cmd:initscript.pwsh,omitempty"`
	CmdInitScriptFish string            `json:"cmd:initscript.fish,omitempty"`

	SshUser                         *string  `json:"ssh:user,omitempty"`
	SshHostName                     *string  `json:"ssh:hostname,omitempty"`
	SshPort                         *string  `json:"ssh:port,omitempty"`
	SshIdentityFile                 []string `json:"ssh:identityfile,omitempty"`
	SshPasswordSecretName           *string  `json:"ssh:passwordsecretname,omitempty"`
	SshBatchMode                    *bool    `json:"ssh:batchmode,omitempty"`
	SshPubkeyAuthentication         *bool    `json:"ssh:pubkeyauthentication,omitempty"`
	SshPasswordAuthentication       *bool    `json:"ssh:passwordauthentication,omitempty"`
	SshKbdInteractiveAuthentication *bool    `json:"ssh:kbdinteractiveauthentication,omitempty"`
	SshPreferredAuthentications     []string `json:"ssh:preferredauthentications,omitempty"`
	SshAddKeysToAgent               *bool    `json:"ssh:addkeystoagent,omitempty"`
	SshIdentityAgent                *string  `json:"ssh:identityagent,omitempty"`
	SshIdentitiesOnly               *bool    `json:"ssh:identitiesonly,omitempty"`
	SshProxyJump                    []string `json:"ssh:proxyjump,omitempty"`
	SshUserKnownHostsFile           []string `json:"ssh:userknownhostsfile,omitempty"`
	SshGlobalKnownHostsFile         []string `json:"ssh:globalknownhostsfile,omitempty"`
}

func DefaultBoolPtr(arg *bool, def bool) bool {
	if arg == nil {
		return def
	}
	return *arg
}

func goBackWS(barr []byte, offset int) int {
	if offset >= len(barr) {
		offset = offset - 1
	}
	for i := offset - 1; i >= 0; i-- {
		if barr[i] == ' ' || barr[i] == '\t' || barr[i] == '\n' || barr[i] == '\r' {
			continue
		}
		return i
	}
	return 0
}

func isTrailingCommaError(barr []byte, offset int) bool {
	if offset >= len(barr) {
		offset = offset - 1
	}
	offset = goBackWS(barr, offset)
	if barr[offset] == '}' {
		offset = goBackWS(barr, offset)
		if barr[offset] == ',' {
			return true
		}
	}
	return false
}

func resolveEnvReplacements(m waveobj.MetaMapType) {
	if m == nil {
		return
	}

	for key, value := range m {
		switch v := value.(type) {
		case string:
			if resolved, ok := resolveEnvValue(v); ok {
				m[key] = resolved
			}
		case map[string]interface{}:
			resolveEnvReplacements(waveobj.MetaMapType(v))
		case []interface{}:
			resolveEnvArray(v)
		}
	}
}

func resolveEnvArray(arr []interface{}) {
	for i, value := range arr {
		switch v := value.(type) {
		case string:
			if resolved, ok := resolveEnvValue(v); ok {
				arr[i] = resolved
			}
		case map[string]interface{}:
			resolveEnvReplacements(waveobj.MetaMapType(v))
		case []interface{}:
			resolveEnvArray(v)
		}
	}
}

func resolveEnvValue(value string) (string, bool) {
	if !strings.HasPrefix(value, "$ENV:") {
		return "", false
	}

	envSpec := value[5:] // Remove "$ENV:" prefix
	parts := strings.SplitN(envSpec, ":", 2)
	envVar := parts[0]
	var fallback string
	if len(parts) > 1 {
		fallback = parts[1]
	}

	// Get the environment variable value
	if envValue, exists := os.LookupEnv(envVar); exists {
		return envValue, true
	}

	// Return fallback if provided, otherwise return empty string
	if fallback != "" {
		return fallback, true
	}
	return "", true
}

func readConfigHelper(fileName string, barr []byte, readErr error) (waveobj.MetaMapType, []ConfigError) {
	var cerrs []ConfigError
	if readErr != nil && !os.IsNotExist(readErr) {
		cerrs = append(cerrs, ConfigError{File: fileName, Err: readErr.Error()})
	}
	if len(barr) == 0 {
		return nil, cerrs
	}
	var rtn waveobj.MetaMapType
	err := json.Unmarshal(barr, &rtn)
	if err != nil {
		if syntaxErr, ok := err.(*json.SyntaxError); ok {
			offset := syntaxErr.Offset
			if offset > 0 {
				offset = offset - 1
			}
			lineNum, colNum := utilfn.GetLineColFromOffset(barr, int(offset))
			isTrailingComma := isTrailingCommaError(barr, int(offset))
			if isTrailingComma {
				err = fmt.Errorf("json syntax error at line %d, col %d: probably an extra trailing comma: %v", lineNum, colNum, syntaxErr)
			} else {
				err = fmt.Errorf("json syntax error at line %d, col %d: %v", lineNum, colNum, syntaxErr)
			}
		}
		cerrs = append(cerrs, ConfigError{File: fileName, Err: err.Error()})
	}

	// Resolve environment variable replacements
	if rtn != nil {
		resolveEnvReplacements(rtn)
	}

	return rtn, cerrs
}

func readConfigFileFS(fsys fs.FS, logPrefix string, fileName string) (waveobj.MetaMapType, []ConfigError) {
	barr, readErr := fs.ReadFile(fsys, fileName)
	if readErr != nil {
		// If we get an error, we may be using the wrong path separator for the given FS interface. Try switching the separator.
		barr, readErr = fs.ReadFile(fsys, filepath.ToSlash(fileName))
	}
	return readConfigHelper(logPrefix+fileName, barr, readErr)
}

func ReadDefaultsConfigFile(fileName string) (waveobj.MetaMapType, []ConfigError) {
	return readConfigFileFS(defaultconfig.ConfigFS, "defaults:", fileName)
}

func ReadWaveHomeConfigFile(fileName string) (waveobj.MetaMapType, []ConfigError) {
	configDirAbsPath := wavebase.GetWaveConfigDir()
	configDirFsys := os.DirFS(configDirAbsPath)
	return readConfigFileFS(configDirFsys, "", fileName)
}

func WriteWaveHomeConfigFile(fileName string, m waveobj.MetaMapType) error {
	configWriteLock.Lock()
	defer configWriteLock.Unlock()

	configDirAbsPath := wavebase.GetWaveConfigDir()
	fullFileName := filepath.Join(configDirAbsPath, fileName)
	barr, err := jsonMarshalConfigInOrder(m)
	if err != nil {
		return err
	}
	return fileutil.AtomicWriteFile(fullFileName, barr, 0644)
}

// simple merge that overwrites
func mergeMetaMapSimple(m waveobj.MetaMapType, toMerge waveobj.MetaMapType) waveobj.MetaMapType {
	if m == nil {
		return toMerge
	}
	if toMerge == nil {
		return m
	}
	for k, v := range toMerge {
		if v == nil {
			delete(m, k)
			continue
		}
		m[k] = v
	}
	if len(m) == 0 {
		return nil
	}
	return m
}

func mergeMetaMap(m waveobj.MetaMapType, toMerge waveobj.MetaMapType, simpleMerge bool) waveobj.MetaMapType {
	if simpleMerge {
		return mergeMetaMapSimple(m, toMerge)
	} else {
		return waveobj.MergeMeta(m, toMerge, true)
	}
}

func selectDirEntsBySuffix(dirEnts []fs.DirEntry, fileNameSuffix string) []fs.DirEntry {
	var rtn []fs.DirEntry
	for _, ent := range dirEnts {
		if ent.IsDir() {
			continue
		}
		if !strings.HasSuffix(ent.Name(), fileNameSuffix) {
			continue
		}
		rtn = append(rtn, ent)
	}
	return rtn
}

func SortFileNameDescend(files []fs.DirEntry) {
	sort.Slice(files, func(i, j int) bool {
		return files[i].Name() > files[j].Name()
	})
}

// Read and merge all files in the specified directory matching the supplied suffix
func readConfigFilesForDir(fsys fs.FS, logPrefix string, dirName string, fileName string, simpleMerge bool) (waveobj.MetaMapType, []ConfigError) {
	dirEnts, _ := fs.ReadDir(fsys, dirName)
	suffixEnts := selectDirEntsBySuffix(dirEnts, fileName+".json")
	SortFileNameDescend(suffixEnts)
	var rtn waveobj.MetaMapType
	var errs []ConfigError
	for _, ent := range suffixEnts {
		fileVal, cerrs := readConfigFileFS(fsys, logPrefix, filepath.Join(dirName, ent.Name()))
		rtn = mergeMetaMap(rtn, fileVal, simpleMerge)
		errs = append(errs, cerrs...)
	}
	return rtn, errs
}

// Read and merge all files in the specified config filesystem matching the patterns `<partName>.json` and `<partName>/*.json`
func readConfigPartForFS(fsys fs.FS, logPrefix string, partName string, simpleMerge bool) (waveobj.MetaMapType, []ConfigError) {
	config, errs := readConfigFilesForDir(fsys, logPrefix, partName, "", simpleMerge)
	allErrs := errs
	rtn := config
	config, errs = readConfigFileFS(fsys, logPrefix, partName+".json")
	allErrs = append(allErrs, errs...)
	return mergeMetaMap(rtn, config, simpleMerge), allErrs
}

// Combine files from the defaults and home directory for the specified config part name
func readConfigPart(partName string, simpleMerge bool) (waveobj.MetaMapType, []ConfigError) {
	configDirAbsPath := wavebase.GetWaveConfigDir()
	configDirFsys := os.DirFS(configDirAbsPath)
	defaultConfigs, cerrs := readConfigPartForFS(defaultconfig.ConfigFS, "defaults:", partName, simpleMerge)
	homeConfigs, cerrs1 := readConfigPartForFS(configDirFsys, "", partName, simpleMerge)

	rtn := defaultConfigs
	allErrs := append(cerrs, cerrs1...)
	return mergeMetaMap(rtn, homeConfigs, simpleMerge), allErrs
}

// this function should only be called by the wconfig code.
// in golang code, the best way to get the current config is via the watcher -- wconfig.GetWatcher().GetFullConfig()
func ReadFullConfig() FullConfigType {
	var fullConfig FullConfigType
	configRType := reflect.TypeOf(fullConfig)
	configRVal := reflect.ValueOf(&fullConfig).Elem()
	for fieldIdx := 0; fieldIdx < configRType.NumField(); fieldIdx++ {
		field := configRType.Field(fieldIdx)
		if field.PkgPath != "" {
			continue
		}
		configFile := field.Tag.Get("configfile")
		if configFile == "-" {
			continue
		}
		jsonTag := utilfn.GetJsonTag(field)
		simpleMerge := field.Tag.Get("merge") == ""
		var configPart waveobj.MetaMapType
		var errs []ConfigError
		if jsonTag == "-" || jsonTag == "" {
			continue
		} else {
			configPart, errs = readConfigPart(jsonTag, simpleMerge)
		}
		fullConfig.ConfigErrors = append(fullConfig.ConfigErrors, errs...)
		if configPart != nil {
			fieldPtr := configRVal.Field(fieldIdx).Addr().Interface()
			utilfn.ReUnmarshal(fieldPtr, configPart)
		}
	}
	// MOLTENTERM-PATCH (#5): telemetry cannot be turned on, even from a user's
	// settings.json, so the frontend and the backend always agree it is off.
	fullConfig.Settings.TelemetryEnabled = false
	// MOLTENTERM-PATCH (#25): Moltenterm ships no built-in AI, so the tab bars never show the AI panel button.
	fullConfig.Settings.AppHideAiButton = true
	// MOLTENTERM-PATCH (#1421): a new-workspace template an earlier version wrote names its views as today's.
	fullConfig.Settings.AppNewWorkspaceViews = migrateNewWorkspaceViews(fullConfig.Settings.AppNewWorkspaceViews)
	fullConfig.Version = wavebase.WaveVersion
	fullConfig.BuildTime = wavebase.BuildTime
	return fullConfig
}

func GetConfigSubdirs() []string {
	var fullConfig FullConfigType
	configRType := reflect.TypeOf(fullConfig)
	var retVal []string
	configDirAbsPath := wavebase.GetWaveConfigDir()
	for fieldIdx := 0; fieldIdx < configRType.NumField(); fieldIdx++ {
		field := configRType.Field(fieldIdx)
		if field.PkgPath != "" {
			continue
		}
		configFile := field.Tag.Get("configfile")
		if configFile == "-" {
			continue
		}
		jsonTag := utilfn.GetJsonTag(field)
		if jsonTag != "-" && jsonTag != "" && jsonTag != "settings" {
			retVal = append(retVal, filepath.Join(configDirAbsPath, jsonTag))
		}
	}
	log.Printf("subdirs: %v\n", retVal)
	return retVal
}

func getConfigKeyType(configKey string) reflect.Type {
	ctype := reflect.TypeOf(SettingsType{})
	for i := 0; i < ctype.NumField(); i++ {
		field := ctype.Field(i)
		jsonTag := utilfn.GetJsonTag(field)
		if jsonTag == configKey {
			return field.Type
		}
	}
	return nil
}

func getConfigKeyNamespace(key string) string {
	colonIdx := strings.Index(key, ":")
	if colonIdx == -1 {
		return ""
	}
	return key[:colonIdx]
}

func orderConfigKeys(m waveobj.MetaMapType) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool {
		k1 := keys[i]
		k2 := keys[j]
		k1ns := getConfigKeyNamespace(k1)
		k2ns := getConfigKeyNamespace(k2)
		if k1ns != k2ns {
			return k1ns < k2ns
		}
		return k1 < k2
	})
	return keys
}

func reindentJson(barr []byte, indentStr string) []byte {
	if len(barr) < 2 {
		return barr
	}
	if barr[0] != '{' && barr[0] != '[' {
		return barr
	}
	if !bytes.Contains(barr, []byte("\n")) {
		return barr
	}
	outputLines := bytes.Split(barr, []byte("\n"))
	for i, line := range outputLines {
		if i == 0 {
			continue
		}
		outputLines[i] = append([]byte(indentStr), line...)
	}
	return bytes.Join(outputLines, []byte("\n"))
}

func jsonMarshalConfigInOrder(m waveobj.MetaMapType) ([]byte, error) {
	if len(m) == 0 {
		return []byte("{}"), nil
	}
	var buf bytes.Buffer
	orderedKeys := orderConfigKeys(m)
	buf.WriteString("{\n")
	for idx, key := range orderedKeys {
		val := m[key]
		keyBarr, err := json.Marshal(key)
		if err != nil {
			return nil, err
		}
		valBarr, err := json.MarshalIndent(val, "", "  ")
		if err != nil {
			return nil, err
		}
		valBarr = reindentJson(valBarr, "  ")
		buf.WriteString("  ")
		buf.Write(keyBarr)
		buf.WriteString(": ")
		buf.Write(valBarr)
		if idx < len(orderedKeys)-1 {
			buf.WriteString(",")
		}
		buf.WriteString("\n")
	}
	buf.WriteString("}")
	return buf.Bytes(), nil
}

var dummyNumber json.Number

func convertJsonNumber(num json.Number, ctype reflect.Type) (interface{}, error) {
	// ctype might be int64, float64, string, *int64, *float64, *string
	// switch on ctype first
	if ctype.Kind() == reflect.Pointer {
		ctype = ctype.Elem()
	}
	if reflect.Int64 == ctype.Kind() {
		if ival, err := num.Int64(); err == nil {
			return ival, nil
		}
		return nil, fmt.Errorf("invalid number for int64: %s", num)
	}
	if reflect.Float64 == ctype.Kind() {
		if fval, err := num.Float64(); err == nil {
			return fval, nil
		}
		return nil, fmt.Errorf("invalid number for float64: %s", num)
	}
	if reflect.String == ctype.Kind() {
		return num.String(), nil
	}
	return nil, fmt.Errorf("cannot convert number to %s", ctype)
}

// MOLTENTERM-PATCH (#322): convertConfigList turns a decoded JSON list into the setting's slice type when every item
// converts (a list of strings for []string); ok is false otherwise.
func convertConfigList(val any, ctype reflect.Type) (any, bool) {
	src := reflect.ValueOf(val)
	elem := ctype.Elem()
	rtn := reflect.MakeSlice(ctype, 0, src.Len())
	for i := 0; i < src.Len(); i++ {
		item := reflect.ValueOf(src.Index(i).Interface())
		if !item.IsValid() || !item.Type().ConvertibleTo(elem) || item.Kind() != elem.Kind() {
			return nil, false
		}
		rtn = reflect.Append(rtn, item.Convert(elem))
	}
	return rtn.Interface(), true
}

// MOLTENTERM-PATCH (#663): convertConfigMap turns a decoded JSON object into the setting's map type through a JSON
// round trip, so nested maps convert too; ok is false when the object does not fit the type.
func convertConfigMap(val any, ctype reflect.Type) (any, bool) {
	barr, err := json.Marshal(val)
	if err != nil {
		return nil, false
	}
	ptr := reflect.New(ctype)
	if err := json.Unmarshal(barr, ptr.Interface()); err != nil {
		return nil, false
	}
	return ptr.Elem().Interface(), true
}

func SetBaseConfigValue(toMerge waveobj.MetaMapType) error {
	// MOLTENTERM-PATCH (#1758): two writes at once (two toggles clicked in a row) each read the file before the other
	// wrote it, and the later one dropped the earlier key; the read, merge and write now run one at a time.
	setBaseConfigLock.Lock()
	defer setBaseConfigLock.Unlock()
	m, cerrs := ReadWaveHomeConfigFile(SettingsFile)
	if len(cerrs) > 0 {
		return fmt.Errorf("error reading config file: %v", cerrs[0])
	}
	if m == nil {
		m = make(waveobj.MetaMapType)
	}
	for configKey, val := range toMerge {
		ctype := getConfigKeyType(configKey)
		if ctype == nil {
			return fmt.Errorf("invalid config key: %s", configKey)
		}
		if val == nil {
			delete(m, configKey)
		} else {
			rtype := reflect.TypeOf(val)
			if rtype == reflect.TypeOf(dummyNumber) {
				convertedVal, err := convertJsonNumber(val.(json.Number), ctype)
				if err != nil {
					return fmt.Errorf("cannot convert %s: %v", configKey, err)
				}
				val = convertedVal
				rtype = reflect.TypeOf(val)
			}
			// MOLTENTERM-PATCH (#322): a list from JSON ([]any of strings) is accepted for a []string setting.
			if rtype != ctype && ctype.Kind() == reflect.Slice && rtype.Kind() == reflect.Slice {
				if converted, ok := convertConfigList(val, ctype); ok {
					val, rtype = converted, ctype
				} else if converted, ok := convertConfigMap(val, ctype); ok {
					// MOLTENTERM-PATCH (#1305): a list of objects (app:newworkspaceviews) converts through JSON, as a map does.
					val, rtype = converted, ctype
				}
			}
			// MOLTENTERM-PATCH (#663): an object from JSON (map[string]any) is accepted for a map setting.
			if rtype != ctype && ctype.Kind() == reflect.Map && rtype.Kind() == reflect.Map {
				if converted, ok := convertConfigMap(val, ctype); ok {
					val, rtype = converted, ctype
				}
			}
			if rtype != ctype {
				if ctype == reflect.PointerTo(rtype) {
					m[configKey] = &val
				} else {
					return fmt.Errorf("invalid value type for %s: %T", configKey, val)
				}
			}
			m[configKey] = val
		}
	}
	return WriteWaveHomeConfigFile(SettingsFile, m)
}

func SetConnectionsConfigValue(connName string, toMerge waveobj.MetaMapType) error {
	m, cerrs := ReadWaveHomeConfigFile(ConnectionsFile)
	if len(cerrs) > 0 {
		return fmt.Errorf("error reading config file: %v", cerrs[0])
	}
	if m == nil {
		m = make(waveobj.MetaMapType)
	}
	connData := m.GetMap(connName)
	if connData == nil {
		connData = make(waveobj.MetaMapType)
	}
	for configKey, val := range toMerge {
		connData[configKey] = val
	}
	m[connName] = connData
	return WriteWaveHomeConfigFile(ConnectionsFile, m)
}

func MigratePresetsBackgrounds() {
	configDirAbsPath := wavebase.GetWaveConfigDir()
	backgroundsFile := filepath.Join(configDirAbsPath, "backgrounds.json")
	if _, err := os.Stat(backgroundsFile); err == nil {
		return
	} else if !os.IsNotExist(err) {
		log.Printf("error checking backgrounds.json during migration: %v\n", err)
		return
	}
	bgFile := filepath.Join(configDirAbsPath, "presets", "bg.json")
	bgData, err := os.ReadFile(bgFile)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("error reading presets/bg.json for migration: %v\n", err)
		}
		return
	}
	var rawMap map[string]json.RawMessage
	if err := json.Unmarshal(bgData, &rawMap); err != nil {
		log.Printf("error parsing presets/bg.json for migration: %v\n", err)
		return
	}
	filtered := make(map[string]json.RawMessage)
	for k, v := range rawMap {
		if strings.HasPrefix(k, "bg@") {
			filtered[k] = v
		}
	}
	if len(filtered) == 0 {
		return
	}
	outBarr, err := json.MarshalIndent(filtered, "", "  ")
	if err != nil {
		log.Printf("error marshaling backgrounds.json during migration: %v\n", err)
		return
	}
	if err := fileutil.AtomicWriteFile(backgroundsFile, outBarr, 0644); err != nil {
		log.Printf("error writing backgrounds.json during migration: %v\n", err)
		return
	}
	log.Printf("migrated %d background presets from presets/bg.json to backgrounds.json\n", len(filtered))
}

// CountCustomWidgets returns the number of custom widgets the user has defined.
// Custom widgets are identified as widgets whose ID doesn't start with "defwidget@".
func (fc *FullConfigType) CountCustomWidgets() int {
	count := 0
	for widgetID := range fc.Widgets {
		if !strings.HasPrefix(widgetID, "defwidget@") {
			count++
		}
	}
	return count
}

// CountCustomAIPresets returns the number of custom AI presets the user has defined.
// Custom AI presets are identified as presets that start with "ai@" but aren't "ai@global" or "ai@wave".
func (fc *FullConfigType) CountCustomAIPresets() int {
	count := 0
	for presetID := range fc.Presets {
		if strings.HasPrefix(presetID, "ai@") && presetID != "ai@global" && presetID != "ai@wave" {
			count++
		}
	}
	return count
}

// CountCustomAIModes returns the number of custom AI modes the user has defined.
// Custom AI modes are identified as modes that don't start with "waveai@".
func (fc *FullConfigType) CountCustomAIModes() int {
	count := 0
	for modeID := range fc.WaveAIModes {
		if !strings.HasPrefix(modeID, "waveai@") {
			count++
		}
	}
	return count
}

// CountCustomSettings returns the number of settings in the user's settings file.
// This excludes telemetry:enabled and autoupdate:channel which don't count as customizations.
func CountCustomSettings() int {
	// Load user settings
	userSettings, _ := ReadWaveHomeConfigFile("settings.json")
	if userSettings == nil {
		return 0
	}

	// Count all keys except telemetry:enabled and autoupdate:channel
	count := 0
	for key := range userSettings {
		if key == "telemetry:enabled" || key == "autoupdate:channel" {
			continue
		}
		count++
	}

	return count
}
