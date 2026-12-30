// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package settingsmeta is what the settings screen knows about each key of settings.json (FR-SHELL-050,
// DS-SHELL-091): its section, group, label, one-line description and control. cmd/generateschema writes it into
// schema/settings.json as "x-moltenterm", next to the type and the description the add-config path already produces,
// and the screen reads it from there. A key added to wconfig.SettingsType without an entry here still shows, under
// Advanced, with its key as label; adding its entry moves it to its section. Hidden keys stay in the JSON file only.
package settingsmeta

import (
	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/agentchoice"
)

const (
	SectionGeneral = "general"
	// Workspaces and views (FR-SHELL-106): the sidebar, the top row, new views and the new workspace template.
	SectionSpaces     = "spaces"
	SectionAppearance = "appearance"
	SectionTerminal   = "terminal"
	SectionAgents     = "agents"
	// The foreman's bubble (FR-BOSS-001): the screen titles the section with his name, which the developer chooses.
	SectionBoss     = "boss"
	SectionBrowser  = "browser"
	SectionMission  = "mission"
	SectionKeyboard = "keyboard"
	SectionAdvanced = "advanced"
)

const (
	ControlToggle = "toggle"
	ControlSelect = "select"
	ControlNumber = "number"
	ControlSlider = "slider"
	ControlText   = "text"
	ControlPath   = "path"
	ControlMulti  = "multi"
	// An object or a list the screen does not edit: the row opens settings.json.
	ControlJSON = "json"
)

// BrokkTableGroup is the group the screen draws as the table "Quand Brokk vient me chercher"; it must match
// BrokkTableGroup in frontend/moltenterm-shell/boss/brokk-coming-card.tsx.
const BrokkTableGroup = "When he comes to fetch me"

// Options filled by the screen at run time (the terminal themes come from the themes config).
const OptionsTermThemes = "termthemes"

// The interface languages: the shipped ones and the installed language packs (FR-I18N-001).
const OptionsLanguages = "languages"

// The launcher's entries a new view can open (FR-SHELL-089): panels, the registered agents, Sessions.
const OptionsNewViewChoices = "newviewchoices"

var Sections = []string{
	SectionGeneral,
	SectionSpaces,
	SectionAppearance,
	SectionTerminal,
	SectionAgents,
	SectionBoss,
	SectionBrowser,
	SectionMission,
	SectionKeyboard,
	SectionAdvanced,
}

var Controls = []string{
	ControlToggle,
	ControlSelect,
	ControlNumber,
	ControlSlider,
	ControlText,
	ControlPath,
	ControlMulti,
	ControlJSON,
}

type Option struct {
	Value string `json:"value"`
	Label string `json:"label"`
}

type Range struct {
	Min  float64 `json:"min"`
	Max  float64 `json:"max"`
	Step float64 `json:"step"`
}

type Setting struct {
	Key         string   `json:"-"`
	Section     string   `json:"section,omitempty"`
	Group       string   `json:"group,omitempty"`
	Label       string   `json:"label,omitempty"`
	Description string   `json:"description,omitempty"`
	Control     string   `json:"control,omitempty"`
	Options     []Option `json:"options,omitempty"`
	OptionsFrom string   `json:"optionsfrom,omitempty"`
	// The label of the empty choice of a select whose key has no default ("Ask the first time").
	UnsetLabel string `json:"unsetlabel,omitempty"`
	Range      *Range `json:"range,omitempty"`
	Unit       string `json:"unit,omitempty"`
	// The value the app falls back to when the key is unset and pkg/wconfig/defaultconfig/settings.json has none.
	Default any `json:"default,omitempty"`
	// darwin, linux or windows, comma separated: the row shows on those platforms only.
	Platform string `json:"platform,omitempty"`
	// gold, dev, local, rc or public, comma separated: the row shows on those build channels only (FR-REL-001), for a
	// feature a release does not have yet (FR-BOSS-010, #2246). No row uses it since the brainstorm shipped (#2320).
	Channels string `json:"channels,omitempty"`
	Hidden   bool   `json:"hidden,omitempty"`
	// Inverted: a multi whose list holds the options turned off, shown ticked when absent from it (#947).
	Inverted bool `json:"inverted,omitempty"`
	Order    int  `json:"order"`
}

func rng(min, max, step float64) *Range {
	return &Range{Min: min, Max: max, Step: step}
}

func hidden(key string) Setting {
	return Setting{Key: key, Hidden: true}
}

// codingAgentOptions are the agents the flows can start, named by the agent registry (#1460): an agent added there
// shows up without a change here.
func codingAgentOptions() []Option {
	var rtn []Option
	for _, id := range agentchoice.Supported {
		rtn = append(rtn, Option{Value: id, Label: molten.AgentDisplayName(id)})
	}
	return rtn
}

// What an event does (FR-BOSS-009, AC4): Brokk comes, only the badge counts it, or nothing.
var comingOptions = []Option{{Value: "vient", Label: "Comes to fetch me"}, {Value: "badge", Label: "Badge only"}, {Value: "rien", Label: "Nothing"}}

// How near Brokk stands (FR-BOSS-009, AC75): discreet, only the events that matter; colleague, his moments and their
// phrasing by his model. The scale grows: 1.1.0 adds close and partner (#2156), so a value is added, never a switch.
var proximityOptions = []Option{{Value: "discreet", Label: "Discreet"}, {Value: "colleague", Label: "Colleague"}}

var graceOptions = []Option{{Value: "1", Label: "1 minute"}, {Value: "2", Label: "2 minutes"}, {Value: "5", Label: "5 minutes"}, {Value: "10", Label: "10 minutes"}, {Value: "15", Label: "15 minutes"}}

var blockedOptions = []Option{{Value: "2", Label: "2 minutes"}, {Value: "5", Label: "5 minutes"}, {Value: "10", Label: "10 minutes"}, {Value: "15", Label: "15 minutes"}}

var onOff = []Option{{Value: "off", Label: "Off"}, {Value: "on", Label: "On"}, {Value: "term", Label: "Terminals only"}}

// The order of the list is the order of the rows inside each section.
var settings = []Setting{
	// General
	{Key: "app:confirmquit", Section: SectionGeneral, Group: "Quitting and closing", Label: "Confirm before quitting", Description: "Ask before quitting MoltenTerm.", Control: ControlToggle},
	{Key: "window:confirmclose", Section: SectionGeneral, Group: "Quitting and closing", Label: "Confirm before closing a window", Description: "Ask before closing a window that holds several tabs.", Control: ControlToggle},
	{Key: "tab:confirmclose", Section: SectionGeneral, Group: "Quitting and closing", Label: "Confirm before closing a tab", Description: "Ask before closing a tab.", Control: ControlToggle},
	{Key: "moltenterm:confirmbusyclose", Section: SectionGeneral, Group: "Quitting and closing", Label: "Ask before stopping what runs", Description: "Closing a pane or a tab in which an agent or a command runs asks first and names what would stop.", Control: ControlToggle},
	{Key: "tab:holdtoclose", Section: SectionGeneral, Group: "Quitting and closing", Label: "Hold to close a tab", Description: "A tab's close button closes it after a press-and-hold, not a single click.", Control: ControlToggle},
	{Key: "tab:holdtoclosems", Section: SectionGeneral, Group: "Quitting and closing", Label: "Hold duration", Description: "How long the close button is held before the tab closes.", Control: ControlNumber, Range: rng(200, 2000, 50), Unit: "ms"},
	{Key: "moltenterm:releasenotify", Section: SectionGeneral, Group: "Updates", Label: "Tell me about new releases", Description: "Once a day at most, ask GitHub for a newer release and show its notes with a download link.", Control: ControlToggle},
	{Key: "moltenterm:releasecandidates", Section: SectionGeneral, Group: "Updates", Label: "Also get release candidates", Description: "Release candidates preview the next version and may be less stable. Off: public releases only.", Control: ControlToggle},
	{Key: "window:savelastwindow", Section: SectionGeneral, Group: "Startup", Label: "Reopen the last window", Description: "Closing the last window keeps it, so it opens again at the next launch.", Control: ControlToggle},
	{Key: "window:fullscreenonlaunch", Section: SectionGeneral, Group: "Startup", Label: "Full screen at launch", Description: "Open windows in full screen.", Control: ControlToggle},
	// Workspaces and views (FR-SHELL-106): the sidebar first; its docked or floating mode is the window's, drawn by the
	// screen beside this row.
	{Key: "moltenterm:sidebartint", Section: SectionSpaces, Group: "Sidebar", Label: "Tint the sidebar", Description: "The sidebar takes the workspace's colour. Off, the colour shows only on the place marks.", Control: ControlToggle},
	// #1232: the choices are the launcher's entries, filled by the screen; the favourites have their own editor below.
	{Key: "app:newviewopen", Section: SectionSpaces, Group: "New views", Label: "When a new view opens", Description: "Ask shows the chooser; or open one type directly, without it.", Control: ControlSelect, OptionsFrom: OptionsNewViewChoices, UnsetLabel: "Ask"},
	hidden("app:newviewfavorites"),
	// #1305: edited by its own card, Workspaces and views › New workspace views (frontend/moltenterm-shell/workspace-views).
	hidden("app:newworkspaceviews"),
	{Key: "app:tilelauncher", Section: SectionGeneral, Group: "Panels", Label: "Tile launcher in empty panes", Description: "An empty pane shows the tile launcher instead of the command palette.", Control: ControlToggle},
	{Key: "app:focusfollowscursor", Section: SectionGeneral, Group: "Panels", Label: "Focus follows the pointer", Description: "Focus the panel under the pointer without a click.", Control: ControlSelect, Options: onOff},
	// #2089: keep-awake has two ways to turn on (Manual, a workspace's switch, and Automatic) and this configuration,
	// which says how it behaves once on: what counts as work, how long it lasts after the work, and what a terminal's
	// request gets. power:sleeppolicy, which mixed them, is read once at startup to move to these.
	{Key: "power:automatic", Section: SectionGeneral, Group: "Energy", Label: "Automatic", Description: "Keep this computer awake whenever an agent works, until it has finished.", Control: ControlToggle},
	{Key: "power:graceminutes", Section: SectionGeneral, Group: "Energy", Label: "Stay awake after the work ends", Description: "How long it stays awake after the last work stopped, so a pause between two turns is not a sleep.", Control: ControlSelect, Options: graceOptions, Default: 2, Unit: "min"},
	{Key: "power:workagents", Section: SectionGeneral, Group: "Energy", Label: "Agents at work count", Description: "An agent working, or busy with background subagents or commands after its turn.", Control: ControlToggle, Default: true},
	{Key: "power:workcommands", Section: SectionGeneral, Group: "Energy", Label: "Commands in terminals count", Description: "A command running in a terminal that is not an idle shell.", Control: ControlToggle, Default: true},
	{Key: "power:workprojects", Section: SectionGeneral, Group: "Energy", Label: "Project runs count", Description: "A build, release, sync or local CI run of a project.", Control: ControlToggle, Default: true},
	{Key: "power:terminalrequests", Section: SectionGeneral, Group: "Energy", Label: "When a terminal asks to stay awake", Description: "What happens when a program in a terminal asks to keep the computer awake (caffeinate, systemd-inhibit).", Control: ControlSelect, UnsetLabel: "Ask the first time", Options: []Option{{Value: "always", Label: "Always listen"}, {Value: "never", Label: "Never"}}},
	hidden("power:sleeppolicy"),
	{Key: "preview:showhiddenfiles", Section: SectionGeneral, Group: "Files and editor", Label: "Show hidden files", Description: "File views list dotfiles.", Control: ControlToggle, Default: true},
	{Key: "preview:defaultsort", Section: SectionGeneral, Group: "Files and editor", Label: "Sort files by", Description: "The order of a new file view's list, folders first; each panel keeps its own.", Control: ControlSelect, Options: []Option{{Value: "name", Label: "Name"}, {Value: "type", Label: "Type"}, {Value: "modtime", Label: "Last modified"}}},
	{Key: "editor:wordwrap", Section: SectionGeneral, Group: "Files and editor", Label: "Wrap long lines", Description: "The editor wraps lines wider than the panel.", Control: ControlToggle},
	{Key: "editor:minimapenabled", Section: SectionGeneral, Group: "Files and editor", Label: "Minimap", Description: "Show the code overview on the editor's right edge.", Control: ControlToggle},
	{Key: "editor:stickyscrollenabled", Section: SectionGeneral, Group: "Files and editor", Label: "Sticky scroll", Description: "Keep the enclosing scopes at the top of the editor while scrolling.", Control: ControlToggle},
	{Key: "editor:inlinediff", Section: SectionGeneral, Group: "Files and editor", Label: "Inline diffs", Description: "Show diffs in one column instead of side by side.", Control: ControlToggle},

	// Appearance
	// #1341: the interface's theme (FR-SHELL-121), first in Appearance; dark stays the default.
	{Key: "moltenterm:theme", Section: SectionAppearance, Group: "Theme", Label: "Theme", Description: "The interface's colours. Terminals stay dark unless you pick a light terminal theme.", Control: ControlSelect, Options: []Option{{Value: "dark", Label: "Dark"}, {Value: "light", Label: "Light"}, {Value: "system", Label: "Same as the system"}}, Default: "dark"},
	{Key: "moltenterm:view360", Section: SectionAppearance, Group: "360 view", Label: "360 view", Description: "When a tab fixes its first column and lays the others on a sideways carpet. Its 360 button turns it on too.", Control: ControlSelect, UnsetLabel: "Automatic (asks the first time)", Options: []Option{{Value: "auto", Label: "Automatic"}, {Value: "grid", Label: "Keep the grid"}, {Value: "always", Label: "Always"}}},
	// #2180: stored by the first-time offer's "Do the same in every view" (FR-SHELL-066 AC11).
	{Key: "moltenterm:view360places", Section: SectionAppearance, Group: "360 view", Label: "Visible panels when it switches by itself", Description: "With Automatic: how many panels stay visible beside the first column. Empty: the plain 360 view.", Control: ControlSelect, UnsetLabel: "Plain 360 view", Options: []Option{{Value: "1", Label: "1 visible panel"}, {Value: "2", Label: "2 visible panels"}, {Value: "3", Label: "3 visible panels"}}},
	{Key: "window:reducedmotion", Section: SectionAppearance, Group: "Window", Label: "Reduce motion", Description: "Turn off animations, as the system's reduced motion setting does.", Control: ControlToggle},
	{Key: "moltenterm:sidebarheat", Section: SectionAppearance, Group: "Window", Label: "Heat in the sidebar", Description: "While agents work or something builds or runs CI, a faint heat rises at the bottom of the sidebar.", Control: ControlToggle, Default: true},
	{Key: "moltenterm:settingsreveal", Section: SectionAppearance, Group: "Window", Label: "Molten reveal of settings", Description: "A settings block opened in the library pours, cools and breaks open. Off, or with reduced motion, it fades in.", Control: ControlToggle, Default: true},
	{Key: "window:tilegapsize", Section: SectionAppearance, Group: "Window", Label: "Gap between panels", Description: "The space between the panels of a tab.", Control: ControlNumber, Range: rng(0, 20, 1), Unit: "px"},
	{Key: "window:transparent", Section: SectionAppearance, Group: "Window", Label: "Transparent window", Description: "Let the desktop show through the window's background.", Control: ControlToggle},
	{Key: "window:blur", Section: SectionAppearance, Group: "Window", Label: "Blur behind the window", Description: "Blur the desktop behind a transparent window.", Control: ControlToggle},
	{Key: "window:opacity", Section: SectionAppearance, Group: "Window", Label: "Window opacity", Description: "How opaque a transparent or blurred window is.", Control: ControlSlider, Range: rng(0, 1, 0.05)},
	{Key: "window:texture", Section: SectionAppearance, Group: "Window", Label: "Window texture", Description: "The texture of the frame and the sidebar, for workspaces without a look of their own.", Control: ControlSelect, Options: []Option{{Value: "none", Label: "None"}, {Value: "grain", Label: "Grain"}, {Value: "dots", Label: "Fine dots"}, {Value: "lines", Label: "Fine lines"}, {Value: "paper", Label: "Paper"}}},
	{Key: "window:textureintensity", Section: SectionAppearance, Group: "Window", Label: "Texture intensity", Description: "How strong the Grain texture is; the other textures keep their own strength.", Control: ControlSlider, Range: rng(0.2, 1, 0.1)},
	{Key: "window:bgcolor", Section: SectionAppearance, Group: "Window", Label: "Window background", Description: "A CSS colour behind the panels, such as #1f1f1f.", Control: ControlText},
	{Key: "window:magnifiedblocksize", Section: SectionAppearance, Group: "Magnified panel", Label: "Magnified size", Description: "How much of the tab a magnified panel covers.", Control: ControlSlider, Range: rng(0.5, 1, 0.05)},
	{Key: "window:magnifiedblockopacity", Section: SectionAppearance, Group: "Magnified panel", Label: "Backdrop opacity", Description: "How much the panels behind a magnified panel fade.", Control: ControlSlider, Range: rng(0, 1, 0.05)},
	{Key: "editor:fontsize", Section: SectionAppearance, Group: "Text", Label: "Editor text size", Description: "The text size of file views and the editor.", Control: ControlNumber, Range: rng(6, 64, 1), Unit: "px", Default: 12},
	{Key: "markdown:fontsize", Section: SectionAppearance, Group: "Text", Label: "Markdown text size", Description: "The body text size of rendered Markdown.", Control: ControlNumber, Range: rng(6, 64, 1), Unit: "px"},
	{Key: "markdown:fixedfontsize", Section: SectionAppearance, Group: "Text", Label: "Markdown code size", Description: "The text size of code in rendered Markdown.", Control: ControlNumber, Range: rng(6, 64, 1), Unit: "px"},

	// Terminal
	{Key: "term:theme", Section: SectionTerminal, Group: "Look", Label: "Theme", Description: "The colours of every terminal without a theme of its own.", Control: ControlSelect, OptionsFrom: OptionsTermThemes, Default: "default-dark"},
	{Key: "term:fontsize", Section: SectionTerminal, Group: "Look", Label: "Font size", Description: "The text size of terminals.", Control: ControlNumber, Range: rng(6, 32, 1), Unit: "px", Default: 12},
	{Key: "term:fontfamily", Section: SectionTerminal, Group: "Look", Label: "Font", Description: "A monospace font installed on this computer, such as Hack.", Control: ControlText, Default: "Hack"},
	{Key: "term:cursor", Section: SectionTerminal, Group: "Look", Label: "Cursor", Description: "The shape of the terminal cursor.", Control: ControlSelect, Options: []Option{{Value: "block", Label: "Block"}, {Value: "bar", Label: "Bar"}, {Value: "underline", Label: "Underline"}}},
	{Key: "term:cursorblink", Section: SectionTerminal, Group: "Look", Label: "Blinking cursor", Description: "The cursor blinks.", Control: ControlToggle},
	{Key: "term:transparency", Section: SectionTerminal, Group: "Look", Label: "Transparency", Description: "How much of the window's background shows through a terminal.", Control: ControlSlider, Range: rng(0, 1, 0.05), Default: 0.5},
	{Key: "term:scrollback", Section: SectionTerminal, Group: "Behaviour", Label: "Scrollback", Description: "How many lines of output a terminal keeps.", Control: ControlNumber, Range: rng(0, 50000, 500), Unit: "lines", Default: 2000},
	{Key: "term:copyonselect", Section: SectionTerminal, Group: "Behaviour", Label: "Copy on select", Description: "Selecting text copies it.", Control: ControlToggle},
	{Key: "term:trimtrailingwhitespace", Section: SectionTerminal, Group: "Behaviour", Label: "Trim copied lines", Description: "Copying drops the spaces at the end of each line.", Control: ControlToggle},
	{Key: "term:allowbracketedpaste", Section: SectionTerminal, Group: "Behaviour", Label: "Bracketed paste", Description: "Programs can tell pasted text from typed text.", Control: ControlToggle, Default: true},
	{Key: "term:osc52", Section: SectionTerminal, Group: "Behaviour", Label: "Clipboard access", Description: "When programs in a terminal may write to the clipboard (OSC 52).", Control: ControlSelect, Options: []Option{{Value: "always", Label: "Always"}, {Value: "focus", Label: "When the terminal is focused"}}},
	{Key: "term:bellsound", Section: SectionTerminal, Group: "Behaviour", Label: "Bell sound", Description: "Play a sound when a program rings the bell.", Control: ControlToggle},
	{Key: "term:bellindicator", Section: SectionTerminal, Group: "Behaviour", Label: "Bell indicator", Description: "Mark the tab when a program rings the bell.", Control: ControlToggle},
	{Key: "term:durable", Section: SectionTerminal, Group: "Behaviour", Label: "Durable sessions", Description: "New terminals keep running when MoltenTerm quits or updates.", Control: ControlToggle},
	{Key: "term:localshellpath", Section: SectionTerminal, Group: "Shell", Label: "Shell", Description: "The shell local terminals start, such as /bin/zsh; empty uses your login shell.", Control: ControlPath},
	{Key: "term:localshellopts", Section: SectionTerminal, Group: "Shell", Label: "Shell arguments", Description: "The arguments passed to the local shell.", Control: ControlJSON},
	{Key: "term:gitbashpath", Section: SectionTerminal, Group: "Shell", Label: "Git Bash", Description: "Where Git Bash is installed.", Control: ControlPath, Platform: "windows"},
	{Key: "conn:wshenabled", Section: SectionTerminal, Group: "Connections", Label: "Shell integration on remotes", Description: "Install MoltenTerm's helper on SSH hosts, for file views and folder tracking.", Control: ControlToggle},
	{Key: "conn:askbeforewshinstall", Section: SectionTerminal, Group: "Connections", Label: "Ask before installing it", Description: "Ask before installing the helper on a new host.", Control: ControlToggle},
	{Key: "conn:localhostdisplayname", Section: SectionTerminal, Group: "Connections", Label: "Name of this computer", Description: "How the local connection is named in headers and menus.", Control: ControlText},

	// Agents
	{Key: "companion:usagegauges", Section: SectionAgents, Group: "Companion", Label: "Plan usage", Description: "The agents whose plan usage the companion shows.", Control: ControlMulti, Options: []Option{{Value: "claude", Label: "Claude Code"}, {Value: "codex", Label: "Codex"}, {Value: "kimi", Label: "Kimi Code"}}},
	{Key: "agent:sessionroots", Section: SectionAgents, Group: "Companion", Label: "More session folders", Description: "Extra configuration folders per agent whose sessions the companion reads.", Control: ControlJSON},
	// The accounts of the coding agents (FR-ACCT-001, #2687): the Accounts block of this section replaces the raw row;
	// Advanced › JSON still shows the list.
	{Key: "agent:accounts", Section: SectionAgents, Group: "Accounts", Label: "Accounts", Description: "The accounts of your coding agents, one folder each. Workspaces and contexts pick which one terminals use.", Control: ControlJSON},
	{Key: "companion:ticketsummaries", Section: SectionAgents, Group: "Companion", Label: "Explain each ticket in one sentence", Description: "The Tasks block's tickets, in your language. Uses your agent (a small model), at most 24 times a day.", Control: ControlToggle},

	// The foreman (FR-BOSS-001): the bubble that counts what waits across every workspace.
	// Range, for a text, is its length in characters.
	{Key: "boss:name", Section: SectionBoss, Group: "Avatar", Label: "Name", Description: "The name the foreman goes by, from 1 to 24 characters. His tooltip, card and menus use it.", Control: ControlText, Range: rng(1, 24, 1), Default: "Brokk"},
	{Key: "boss:show", Section: SectionBoss, Group: "Avatar", Label: "Show the avatar", Description: "An avatar in the title bar counts what waits and comes to fetch you. Off, it never shows.", Control: ControlToggle, Default: true},
	// How near he stands (FR-BOSS-009, AC75, #2203): a scale that grows (1.1.0 adds Close and Partner), so a select and not a switch.
	{Key: "boss:proximity", Section: SectionBoss, Group: "Avatar", Label: "Proximity", Description: "How near he stands to you.", Control: ControlSelect, Options: proximityOptions, Default: "colleague"},
	// His tips (FR-BOSS-015, #2941): its own switch, on by default, that Discreet does not touch.
	{Key: "boss:tips", Section: SectionBoss, Group: "Avatar", Label: "His tips", Description: "Now and then a tip about MoltenTerm in his bubble, at most one a day.", Control: ControlToggle, Default: true},
	// The avatar stays in the title row, never over a terminal: there is nothing left to fold (#2002).
	hidden("boss:collapseontype"),
	// Brokk's thought in 3D (FR-BOSS-010, DS-BOSS-010, #2246): a folder the developer owns, on every channel since #2320.
	{Key: "boss:brainstormsdir", Section: SectionBoss, Group: "Brainstorms", Label: "Brainstorms folder", Description: "Where your brainstorms with him are saved, one folder per idea, without asking.", Control: ControlPath, Default: "~/MoltenTerm/Brainstorms"},
	// A clear brainstorm becomes a project (FR-BOSS-010 AC15, #2250): the parent folder chosen on the project card, a
	// convenience and never an approval.
	{Key: "boss:projectsdir", Section: SectionBoss, Group: "Brainstorms", Label: "Projects folder", Description: "Where a clear brainstorm becomes a project folder, once you click to make it.", Control: ControlPath},
	// His agent's permission requests (#2257): off by default, turned on only after one explicit confirmation in the window.
	{Key: "boss:autoapprove", Section: SectionBoss, Group: "His agent", Label: "Approve his agent's requests without asking", Description: "Only what stays in his own folder goes without asking, each a line in his window; the rest still asks.", Control: ControlToggle},
	// When Brokk comes to fetch the developer (#2001 keys, #2003 table, FR-BOSS-009 AC4): the screen draws this group as
	// one table, "Quand Brokk vient me chercher", with a choice per event.
	{Key: "boss:visitsecurity", Section: SectionBoss, Group: BrokkTableGroup, Label: "A security alert on a dependency", Description: "A high or critical alert on a dependency of your projects.", Control: ControlSelect, Options: comingOptions, Default: "vient"},
	{Key: "boss:visitblocked", Section: SectionBoss, Group: BrokkTableGroup, Label: "An agent waits for my answer", Description: "An agent blocked on you for longer than the threshold below.", Control: ControlSelect, Options: comingOptions, Default: "vient"},
	{Key: "boss:visiterror", Section: SectionBoss, Group: BrokkTableGroup, Label: "An agent stopped on an error", Description: "An agent that stopped on an error.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitci", Section: SectionBoss, Group: BrokkTableGroup, Label: "CI failed on my pull request", Description: "The checks of one of your pull requests failed.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitready", Section: SectionBoss, Group: BrokkTableGroup, Label: "A pull request is ready to merge", Description: "A pull request that is approved and green.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitfinished", Section: SectionBoss, Group: BrokkTableGroup, Label: "An agent finished", Description: "An agent that finished its work. It counts on the badge and never brings him.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitdownload", Section: SectionBoss, Group: BrokkTableGroup, Label: "A download finished or failed", Description: "A file downloaded from a web page, finished or interrupted.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitupdate", Section: SectionBoss, Group: BrokkTableGroup, Label: "An update is available", Description: "A new version of MoltenTerm.", Control: ControlSelect, Options: comingOptions, Default: "badge"},
	{Key: "boss:visitusage", Section: SectionBoss, Group: BrokkTableGroup, Label: "Plan usage above 90 %", Description: "The plan usage of an agent crosses 90 %. It shows in his own block and never counts on the badge.", Control: ControlSelect, Options: comingOptions, Default: "rien"},
	{Key: "boss:blockedmin", Section: SectionBoss, Group: BrokkTableGroup, Label: "An agent counts as blocked after", Description: "How long an agent may wait for you before it counts as blocked; three times as long is grave.", Control: ControlSelect, Options: blockedOptions, Default: 5, Unit: "min"},
	{Key: "boss:quiet", Section: SectionBoss, Group: BrokkTableGroup, Label: "Quiet hours", Description: "During these hours only the badge changes, even for the events that come to fetch you.", Control: ControlToggle, Default: true},
	{Key: "boss:quietfrom", Section: SectionBoss, Group: BrokkTableGroup, Label: "Quiet hours begin", Description: "The hour the quiet hours begin, as HH:MM.", Control: ControlText, Default: "22:00"},
	{Key: "boss:quietto", Section: SectionBoss, Group: BrokkTableGroup, Label: "Quiet hours end", Description: "The hour the quiet hours end, as HH:MM.", Control: ControlText, Default: "08:00"},
	{Key: "boss:nevercome", Section: SectionBoss, Group: BrokkTableGroup, Label: "Never come, only the badge", Description: "Master switch: no scene leaves the avatar. The badge keeps counting.", Control: ControlToggle},

	// Browser
	{Key: "browser:default", Section: SectionBrowser, Group: "Opening pages", Label: "Open web pages in", Description: "Where links and web pages open by default.", Control: ControlSelect, UnsetLabel: "Ask for each site", Options: []Option{{Value: "app", Label: "MoltenTerm's browser"}, {Value: "installed", Label: "The installed browser"}}},
	{Key: "browser:installed", Section: SectionBrowser, Group: "Opening pages", Label: "Installed browser", Description: "The Chromium browser pages are handed off to.", Control: ControlSelect, UnsetLabel: "First one found", Options: []Option{{Value: "chrome", Label: "Chrome"}, {Value: "brave", Label: "Brave"}, {Value: "edge", Label: "Edge"}, {Value: "arc", Label: "Arc"}, {Value: "vivaldi", Label: "Vivaldi"}, {Value: "opera", Label: "Opera"}, {Value: "chromium", Label: "Chromium"}}},
	{Key: "web:openlinksinternally", Section: SectionBrowser, Group: "Opening pages", Label: "Open links in MoltenTerm", Description: "Links clicked in a terminal or a page open in a browser panel.", Control: ControlToggle},
	{Key: "browser:sites", Section: SectionBrowser, Group: "Opening pages", Label: "Per-site browser", Description: "Sites that always open in MoltenTerm's browser or the installed one.", Control: ControlJSON},
	{Key: "web:defaulturl", Section: SectionBrowser, Group: "Browser panel", Label: "Home page", Description: "The page a new browser panel opens.", Control: ControlText},
	{Key: "web:defaultsearch", Section: SectionBrowser, Group: "Browser panel", Label: "Search address", Description: "Search engine address, written by the list above; edit it to use another, with {query} where the words go.", Control: ControlText},
	{Key: "moltenterm:hiddenpagefreeze", Section: SectionBrowser, Group: "Browser panel", Label: "Pause hidden pages", Description: "A page not on screen stops running until shown, unless an agent drives it or it plays audio.", Control: ControlToggle, Default: true},
	{Key: "moltenterm:hiddenpagediscardmin", Section: SectionBrowser, Group: "Browser panel", Label: "Unload hidden pages after", Description: "A page not on screen this long is unloaded, then reloads when shown; 0 keeps pages loaded.", Control: ControlNumber, Range: rng(0, 1440, 1), Unit: "min", Default: 10},
	{Key: "browser:downloadask", Section: SectionBrowser, Group: "Downloads", Label: "Always ask where to save", Description: "Ask for a folder before each download; off saves it straight to your Downloads folder.", Control: ControlToggle},
	{Key: "browser:agentsites", Section: SectionBrowser, Group: "Agents", Label: "Agent site permissions", Description: "Sites agents may use or are blocked from in the browser panel.", Control: ControlJSON},
	{Key: "browser:agentframeconsents", Section: SectionBrowser, Group: "Agents", Label: "Sensitive frame permissions", Description: "Sensitive frames an agent may click without asking again. Remove an entry to ask again.", Control: ControlJSON},
	{Key: "browser:sitepermissions", Section: SectionBrowser, Group: "Browser panel", Label: "Site permissions", Description: "What each site may use: camera, microphone, location, notifications.", Control: ControlJSON},
	{Key: "browser:clientcertificates", Section: SectionBrowser, Group: "Browser panel", Label: "Client certificates", Description: "The certificate each site gets to identify you, or none.", Control: ControlJSON},
	{Key: "browser:localpages", Section: SectionBrowser, Group: "Browser panel", Label: "Files opened without asking", Description: "Files from this computer that a terminal or an agent may open in the browser panel without a question.", Control: ControlJSON},

	// Mission Control
	{Key: "linemap:animation", Section: SectionMission, Group: "Line map", Label: "Animate the line map", Description: "Play the load sequence and the moving trains; reduced motion turns it off.", Control: ControlToggle, Default: true},
	{Key: "cicd:runs", Section: SectionMission, Group: "CI/CD", Label: "Runs shown", Description: "Which runs a CI/CD panel shows first.", Control: ControlSelect, Default: "live", Options: []Option{{Value: "live", Label: "Live"}, {Value: "history", Label: "History"}, {Value: "builds", Label: "Builds and releases"}}},

	// Keyboard
	{Key: "app:globalhotkey", Section: SectionKeyboard, Group: "Keys", Label: "Global shortcut", Description: "A system-wide shortcut that brings MoltenTerm to the front.", Control: ControlText},
	{Key: "term:macoptionismeta", Section: SectionKeyboard, Group: "Keys", Label: "Option is Meta", Description: "The Option key sends Meta to terminal programs instead of typing symbols.", Control: ControlToggle, Platform: "darwin"},
	{Key: "term:shiftenternewline", Section: SectionKeyboard, Group: "Keys", Label: "Shift+Enter inserts a line", Description: "Shift+Enter sends a new line instead of Enter.", Control: ControlToggle},
	{Key: "app:ctrlvpaste", Section: SectionKeyboard, Group: "Keys", Label: "Ctrl+V pastes", Description: "Ctrl+V pastes in terminals instead of reaching the program.", Control: ControlToggle},
	{Key: "app:disablectrlshiftarrows", Section: SectionKeyboard, Group: "Keys", Label: "No Ctrl+Shift+arrow navigation", Description: "Ctrl+Shift+arrows reach the program instead of moving between panels.", Control: ControlToggle},
	{Key: "app:disablectrlshiftdisplay", Section: SectionKeyboard, Group: "Keys", Label: "No panel numbers on Ctrl+Shift", Description: "Holding Ctrl+Shift does not show the panels' numbers.", Control: ControlToggle},
	{Key: "app:showoverlayblocknums", Section: SectionKeyboard, Group: "Keys", Label: "Panel numbers", Description: "Show each panel's number while its shortcut keys are held.", Control: ControlToggle, Default: true},

	// Advanced: real settings few people change.
	{Key: "app:nativecontextmenu", Section: SectionAdvanced, Group: "App", Label: "System context menus", Description: "Use the system's context menus instead of MoltenTerm's.", Control: ControlToggle},
	// #1325: a new view follows app:newviewopen; app:defaultnewblock only changes ⌘N's terminal into Wave's launcher.
	hidden("app:defaultnewblock"),
	// #1325: the tab bar only exists without the workspace sidebar (shell:workspacesidebar false, hidden below).
	hidden("app:tabbar"),
	{Key: "feature:waveappbuilder", Section: SectionAdvanced, Group: "App", Label: "App builder", Description: "Show Apps in the Library and the builder in the File menu outside development builds.", Control: ControlToggle},
	// #1325: Wave's older name of tab:background, read only when tab:background is empty.
	hidden("tab:preset"),
	{Key: "tab:background", Section: SectionAdvanced, Group: "App", Label: "View background", Description: "The background new views get, from backgrounds.json.", Control: ControlText},
	{Key: "window:nativetitlebar", Section: SectionAdvanced, Group: "Window", Label: "Native title bar", Description: "Use the system's title bar.", Control: ControlToggle, Platform: "linux,windows"},
	{Key: "window:showmenubar", Section: SectionAdvanced, Group: "Window", Label: "Menu bar", Description: "Show the menu bar in the window.", Control: ControlToggle, Platform: "linux,windows"},
	// #1325: nothing reads it; the zoom is View › Zoom in and Zoom out, kept per view by Electron.
	hidden("window:zoom"),
	{Key: "window:disablehardwareacceleration", Section: SectionAdvanced, Group: "Window", Label: "No hardware acceleration", Description: "Draw without the GPU; takes effect at the next launch.", Control: ControlToggle},
	{Key: "window:maxtabcachesize", Section: SectionAdvanced, Group: "Window", Label: "Tabs kept in memory", Description: "How many tabs stay loaded in the background.", Control: ControlNumber, Range: rng(1, 50, 1)},
	{Key: "moltenterm:tabviewpriority", Section: SectionAdvanced, Group: "Window", Label: "Load tabs at full priority", Description: "Workspaces being opened load at the priority of the one on screen, so a busy machine cannot starve them.", Control: ControlToggle, Default: true},
	{Key: "moltenterm:tabviewbudget", Section: SectionAdvanced, Group: "Window", Label: "Limit hidden workspaces", Description: "Workspaces not on screen are hidden and only the most recent stay loaded; others reload when shown.", Control: ControlToggle, Default: true},
	{Key: "moltenterm:hiddentabviews", Section: SectionAdvanced, Group: "Window", Label: "Hidden workspaces kept loaded", Description: "How many workspaces not on screen stay loaded, so that coming back to them is instant.", Control: ControlNumber, Range: rng(1, 10, 1), Default: 3},
	{Key: "moltenterm:hiddentabviewsmb", Section: SectionAdvanced, Group: "Window", Label: "Memory for hidden workspaces", Description: "Past this, the least recently used hidden workspace is unloaded.", Control: ControlNumber, Range: rng(200, 8000, 100), Unit: "MB", Default: 1200},
	{Key: "moltenterm:tabviewhost", Section: SectionAdvanced, Group: "Window", Label: "Open tabs when ready", Description: "A new tab replaces the one on screen once it has rendered, with a pending state if it is slow.", Control: ControlToggle, Default: true},
	{Key: "window:magnifiedblockblurprimarypx", Section: SectionAdvanced, Group: "Window", Label: "Magnified backdrop blur", Description: "The blur behind a magnified panel.", Control: ControlNumber, Range: rng(0, 40, 1), Unit: "px"},
	{Key: "window:magnifiedblockblursecondarypx", Section: SectionAdvanced, Group: "Window", Label: "Secondary backdrop blur", Description: "The blur behind the other layers of a magnified panel.", Control: ControlNumber, Range: rng(0, 40, 1), Unit: "px"},
	{Key: "window:dimensions", Section: SectionAdvanced, Group: "Window", Label: "New window size", Description: "The size of new windows, such as 1400x900.", Control: ControlText},
	{Key: "term:disablewebgl", Section: SectionAdvanced, Group: "Terminal", Label: "No WebGL in terminals", Description: "Draw terminals without WebGL, slower but safer on some GPUs.", Control: ControlToggle},
	{Key: "term:showsplitbuttons", Section: SectionAdvanced, Group: "Terminal", Label: "Split buttons in headers", Description: "Show split buttons in terminal headers.", Control: ControlToggle},
	{Key: "companion:usageclaudeoauth", Section: SectionAdvanced, Group: "Agents", Label: "Claude Code limits (experimental)", Description: "Read Claude Code's limits from Anthropic's undocumented endpoint with its own sign-in.", Control: ControlToggle},
	{Key: "companion:usagekimioauth", Section: SectionAdvanced, Group: "Agents", Label: "Kimi Code managed limits (experimental)", Description: "Read Kimi Code's managed limits for its official .com or .ai region with its file-backed OAuth sign-in.", Control: ControlToggle},
	{Key: "debug:pprofport", Section: SectionAdvanced, Group: "Debugging", Label: "Profiler port", Description: "Serve Go's pprof on this port.", Control: ControlNumber, Range: rng(0, 65535, 1)},
	{Key: "debug:pprofmemprofilerate", Section: SectionAdvanced, Group: "Debugging", Label: "Memory profile rate", Description: "Go's memory profile sampling rate.", Control: ControlNumber, Range: rng(0, 1048576, 1)},
	{Key: "debug:webglstatus", Section: SectionAdvanced, Group: "Debugging", Label: "WebGL status", Description: "Show whether each terminal draws with WebGL.", Control: ControlToggle},
	{Key: "tsunami:scaffoldpath", Section: SectionAdvanced, Group: "App builder", Label: "Scaffold path", Description: "Where the app builder's scaffold lives.", Control: ControlPath},
	{Key: "tsunami:sdkreplacepath", Section: SectionAdvanced, Group: "App builder", Label: "SDK replace path", Description: "A local SDK used in place of the published one.", Control: ControlPath},
	{Key: "tsunami:sdkversion", Section: SectionAdvanced, Group: "App builder", Label: "SDK version", Description: "The SDK version apps build against.", Control: ControlText},
	{Key: "tsunami:gopath", Section: SectionAdvanced, Group: "App builder", Label: "Go binary", Description: "The Go binary apps build with.", Control: ControlPath},

	// Agents, Integration (FR-SHELL-040): kept here so adding them renumbers only the hidden rows; the screen sorts by
	// section first.
	{Key: "agent:integrate", Section: SectionAgents, Group: "Integration", Label: "Agent hookup", Description: "claude and codex get MoltenTerm's hooks and browser for each run; your files are not edited.", Control: ControlToggle, Default: true},
	{Key: "agent:integrateoff", Section: SectionAgents, Group: "Integration", Label: "Agents with the hookup", Description: "Unticked agents start without it. Applies to sessions started from now on.", Control: ControlMulti, Inverted: true, Options: []Option{{Value: "claude", Label: "Claude Code"}, {Value: "codex", Label: "Codex"}}},
	// Agents, Code review (FR-REV-005).
	{Key: "review:language", Section: SectionAgents, Group: "Code review", Label: "Review language", Description: "Language of the review briefing and answers (fr, French...); empty: the interface language.", Control: ControlText},
	// Agents, Code review (FR-REV-010).
	{Key: "review:publishlanguage", Section: SectionAgents, Group: "Code review", Label: "Publication language", Description: "Language of review comments on GitHub when the project names none; empty: from its PRs and README.", Control: ControlText},
	// Agents, Code review (#847).
	{Key: "review:reviewername", Section: SectionAgents, Group: "Code review", Label: "Your first name", Description: "Written as \"Reviewed by\" in the pull requests you validate; empty: from the project's git user name.", Control: ControlText},
	// Agents, Code review (FR-REV-026 AC10, #912).
	{Key: "review:validategreenonly", Section: SectionAgents, Group: "Code review", Label: "Validate only once CI is green", Description: "Off: a PR whose checks still run can be validated; the merge queue merges it once green.", Control: ControlToggle},
	// Agents, Code review (FR-REV-036 AC10, #2589): the one setting that lets MoltenTerm start an agent without a click.
	{Key: "review:securityfix", Section: SectionAgents, Group: "Code review", Label: "Fix a shared security block on its own", Description: "A shared advisory gets one ticket and one agent, started for you. Its ids are looked up on GitHub and OSV.", Control: ControlToggle},
	// Agents, Code review (FR-REV-039, #3129, #3140): on unless turned off, with no question asked; its own setting, apart from
	// the ticket summaries', since a diff leaves the computer.
	{Key: "review:explainpr", Section: SectionAgents, Group: "Code review", Label: "Explain pull requests automatically", Description: "Texts and changed lines, with what looks like a secret left out, go to your agent once a PR is ready to merge.", Control: ControlToggle, Default: true},
	// General, Language (FR-I18N-001): listed last so the rows above keep their order.
	{Key: "app:language", Section: SectionGeneral, Group: "Language", Label: "Interface language", Description: "The language of menus, panels and dialogs. Applies at once.", Control: ControlSelect, OptionsFrom: OptionsLanguages, UnsetLabel: "Same as the system"},
	// Agents, Coding agent (#845): the default of the Agent option in the panels that start an agent.
	{Key: "moltenterm:codingagent", Section: SectionAgents, Group: "Coding agent", Label: "Default coding agent", Description: "The agent MoltenTerm starts for reviews, release notes and the companion when a project chose none.", Control: ControlSelect, UnsetLabel: "The first installed", Options: codingAgentOptions()},

	// Agents, providers in use (#2431): the days of recent use that put an installed agent in use, first in the lists.
	{Key: "moltenterm:providersusedays", Section: SectionAgents, Group: "Coding agent", Label: "Days of recent use", Description: "Installed agents used within these days lead the agent lists and Brokk's gauges; the others fold away.", Control: ControlNumber, Range: rng(1, 30, 1), Unit: "days", Default: 7},

	// Agents, Resources (#2773, FR-SHELL-161): the budget of heavy work and of agents, by hand. An empty field is automatic, and
	// the screen says what automatic is worth on this computer (ResourceSettingKeys in settings/resources-settings-model.ts).
	{Key: "molten:resources:reservecores", Section: SectionAgents, Group: "Resources", Label: "Cores kept for you", Description: "Cores left to your own apps. Empty: worked out.", Control: ControlNumber, Range: rng(1, 32, 1), Unit: "cores"},
	{Key: "molten:resources:reservemem", Section: SectionAgents, Group: "Resources", Label: "Memory kept for you", Description: "Memory left to your own apps. Empty: worked out.", Control: ControlNumber, Range: rng(1, 512, 1), Unit: "GB"},
	{Key: "molten:resources:slots", Section: SectionAgents, Group: "Resources", Label: "Heavy commands at once", Description: "Full test suites and builds at once. Empty: worked out.", Control: ControlNumber, Range: rng(1, 8, 1), Unit: "slots"},
	{Key: "molten:resources:agents", Section: SectionAgents, Group: "Resources", Label: "Agents at once", Description: "Agents working together. Empty: worked out.", Control: ControlNumber, Range: rng(1, 32, 1), Unit: "agents"},
	// Terminal accessibility (#808): append to preserve existing row orders; the screen groups it under Behaviour.
	{Key: "moltenterm:terminalscreenreader", Section: SectionTerminal, Group: "Behaviour", Label: "Screen reader support", Description: "Automatic follows system detection. On and Off override it, without restarting terminals.", Control: ControlSelect, Options: []Option{{Value: "auto", Label: "Automatic"}, {Value: "on", Label: "On"}, {Value: "off", Label: "Off"}}},

	// Hidden: namespace resets (only meaningful in the JSON file), Wave's inert updater (MoltenTerm has its own update
	// flow, #5), telemetry (forced off, FR-FORK-003) and Wave-only surfaces MoltenTerm does not show.
	hidden("app:*"),
	hidden("term:*"),
	hidden("web:*"),
	hidden("autoupdate:*"),
	hidden("widget:*"),
	hidden("window:*"),
	hidden("telemetry:*"),
	hidden("conn:*"),
	hidden("debug:*"),
	hidden("tsunami:*"),
	hidden("autoupdate:enabled"),
	hidden("autoupdate:intervalms"),
	hidden("autoupdate:installonquit"),
	hidden("autoupdate:channel"),
	hidden("telemetry:enabled"),
	hidden("widget:showhelp"),
	hidden("app:dismissarchitecturewarning"),
	// The workspace sidebar's fallback (#1183): false brings back the tab bar, the rail and the status bar.
	hidden("shell:workspacesidebar"),
	// The Integration panel's sort and folds (#1758): its switch and section headers are their control.
	hidden("moltenterm:reviewssort"),
	hidden("moltenterm:reviewsfolds"),
	// The projects whose Pipeline actions the CI/CD panel showed unfolded (#2697), obsolete since #2747, and the live blocks
	// it folded (#2747): the blocks' label chips are the control.
	hidden("moltenterm:cicdactions"),
	hidden("moltenterm:cicdfolds"),
	// The Settings screen's last tab and the materials seen (#1763): the screen's tabs and the materials section set them.
	hidden("moltenterm:settingstab"),
	hidden("moltenterm:materialsseen"),
	// The size of a web page panel's docked developer tools (#2310): their divider sets it.
	hidden("moltenterm:browserinspectorsize"),
	// The note about the default search engine (#2312): the panel that shows it sets it.
	hidden("moltenterm:searchenginenote"),
	// The comment mode's first-use hint (#2537): the mode that shows it sets it.
	hidden("moltenterm:annotatehint"),
	// Whether the Validate window's technical summary is open (#3128): the summary's header is the control.
	hidden("moltenterm:validatetech"),
	// The providers Brokk's usage grid always shows or never shows (FR-BOSS-009, AC97, #2341): a row's menu and the
	// Not used lately list set them, so the screen has no row for them.
	hidden("boss:usageshow"),
	hidden("boss:usagehide"),

	// Agents, Resources (#3063, FR-MC-058): a slot whose command did nothing for 30 min is freed when another run waits. Last,
	// to keep the row orders of the entries above; the screen puts it under the four numbers of its group.
	{Key: "molten:resources:freeidle", Section: SectionAgents, Group: "Resources", Label: "Free an idle slot by itself", Description: "After 30 min without activity, when another run waits. The command is not stopped.", Control: ControlToggle, Default: true},

	// Agents, Companion (#3069, FR-CONV-002): the conversation view, a preview until its steps are built. Last, to keep the
	// row orders of the entries above.
	{Key: "conversation:preview", Section: SectionAgents, Group: "Companion", Label: "Conversation view (preview)", Description: "A preview while it is built: a Terminal and Conversation switch for terminals of agents it reads. You can write from it.", Control: ControlToggle},
	// Agents, Companion (#3068, FR-CONV-001): the look a terminal opens with, per agent. Only the agents the view reads are
	// offered (Claude Code so far).
	{Key: "agent:conversation", Section: SectionAgents, Group: "Companion", Label: "Agents that open as a conversation (preview)", Description: "Their terminals open as a conversation, with the view above on. A terminal keeps the look it was last given.", Control: ControlMulti, Options: []Option{{Value: "claude", Label: "Claude Code"}}},
}

func init() {
	for i := range settings {
		settings[i].Order = i
	}
}

// All returns the entries in screen order.
func All() []Setting {
	rtn := make([]Setting, len(settings))
	copy(rtn, settings)
	return rtn
}

// Lookup returns the entry of key and whether it has one.
func Lookup(key string) (Setting, bool) {
	for _, s := range settings {
		if s.Key == key {
			return s, true
		}
	}
	return Setting{}, false
}
