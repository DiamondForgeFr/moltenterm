// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package companion

import (
	"context"
	"fmt"
	"path/filepath"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/usage"
	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
	"github.com/wavetermdev/waveterm/pkg/wconfig"
)

// A network or process source (#262, #263) never holds the companion longer than this.
const usageReadTimeout = 10 * time.Second

// Unchanged windows are published again this often, so the gauges' age stays true.
const usageRepublishInterval = 30 * time.Second

// Values older than this are shown only while the source is still set up (must match UsageStaleMs in
// frontend/moltenterm-shell/companion/companion-gauges-model.ts).
const usageStaleAfter = 5 * time.Minute

// Fetch: the companion asks while its window shows, so a network source may call (NFR-SHELL-013).
type usageRequest struct {
	BlockId string `json:"blockid"`
	Refresh bool   `json:"refresh,omitempty"`
	Fetch   bool   `json:"fetch,omitempty"`
}

type usageGaugesRequest struct {
	BlockId string `json:"blockid"`
	On      bool   `json:"on"`
}

// ExperimentalInfo is the agent's experimental source as the companion offers it (FR-SHELL-028): whether the user
// turned it on, where it reads the credentials it uses (for the confirmation) and, when on, why it gave nothing.
type ExperimentalInfo struct {
	Source string `json:"source"`
	Name   string `json:"name"`
	On     bool   `json:"on"`
	Store  string `json:"store"`
	Reason string `json:"reason,omitempty"`
}

// UsageInfo answers `moltencompanionusage` (DS-SHELL-029, DS-SHELL-030): the agent's usage page, and its plan
// gauges when the user turned them on for the agent. It is also the data of the `molten:companionusage` event.
type UsageInfo struct {
	BlockId string `json:"blockid"`
	// Global: the reading of the whole app, without a block (#2074).
	Global   bool   `json:"global,omitempty"`
	Agent    string `json:"agent"`
	PageURL  string `json:"pageurl"`
	PageName string `json:"pagename"`
	// HasGauges: the agent has a gauges source, so the companion offers "Show plan usage".
	HasGauges  bool                 `json:"hasgauges,omitempty"`
	Gauges     string               `json:"gauges"`
	SourceName string               `json:"sourcename,omitempty"`
	Reason     string               `json:"reason,omitempty"`
	Setup      *usage.UsageSetup    `json:"setup,omitempty"`
	Snapshot   *usage.UsageSnapshot `json:"snapshot,omitempty"`
	// Experimental: only while the agent's gauges are on and it has such a source.
	Experimental *ExperimentalInfo `json:"experimental,omitempty"`
	// RefreshMs: how often a visible companion asks again, while a source that is not pushed is on.
	RefreshMs int64 `json:"refreshms,omitempty"`
	// Provider, ProviderName: the run talks to another provider (FR-AGC-008); no gauges show.
	Provider     string `json:"provider,omitempty"`
	ProviderName string `json:"providername,omitempty"`
}

// blockAgent is the agent the block's companion follows, else the one the agent states know.
func (m *Manager) blockAgent(blockId string) string {
	if w := m.watcher(blockId); w != nil {
		if run, ok := w.currentRun(); ok && run.Agent != "" {
			return run.Agent
		}
	}
	if m.runOf != nil {
		if run, ok := m.runOf(blockId); ok {
			return run.Agent
		}
	}
	return ""
}

func (m *Manager) currentSettings() *wconfig.SettingsType {
	if m.settings == nil {
		return nil
	}
	return m.settings()
}

func (m *Manager) usageAdapter(blockId string) (string, usage.UsageAdapter, error) {
	if blockId == "" {
		return "", nil, fmt.Errorf("no block")
	}
	agent := m.blockAgent(blockId)
	if agent == "" {
		return "", nil, fmt.Errorf("no agent runs in this terminal")
	}
	a := usage.For(agent)
	if a == nil {
		return agent, nil, fmt.Errorf("no usage page is known for %s", molten.AgentDisplayName(agent))
	}
	return agent, a, nil
}

// Usage answers the companion's own request; a refresh is the user's click, so it may call too.
func (m *Manager) Usage(blockId string, refresh bool) (UsageInfo, error) {
	return m.usageFor(usageRequest{BlockId: blockId, Refresh: refresh})
}

// usageFor answers `moltencompanionusage`: only a companion that shows may make a network source call
// (NFR-SHELL-013).
func (m *Manager) usageFor(req usageRequest) (UsageInfo, error) {
	agent, a, err := m.usageAdapter(req.BlockId)
	if err != nil {
		return UsageInfo{}, err
	}
	m.setUsageVisible(req.BlockId, req.Fetch || req.Refresh)
	return m.usageInfo(req.BlockId, agent, a, m.currentSettings(), usageRead{refresh: req.Refresh, fetch: req.Fetch || req.Refresh}), nil
}

// usageRead says what a read may do: fetch lets a network source call, refresh is the user's Refresh.
type usageRead struct {
	refresh bool
	fetch   bool
}

// runProvider is the provider host the block's run of agent talks to, "" for its own provider's (FR-AGC-008).
func (m *Manager) runProvider(blockId string, agent string) string {
	if m.runOf == nil {
		return ""
	}
	run, ok := m.runOf(blockId)
	if !ok || run.Agent != agent {
		return ""
	}
	return run.Settings.Provider
}

// runRelaysStatusLine tells whether the launcher added its status line relay to the block's current run.
func (m *Manager) runRelaysStatusLine(blockId string) bool {
	if m.integrationOf == nil {
		return false
	}
	rep, ok := m.integrationOf(blockId)
	return ok && rep.RelaysStatusLine()
}

// usageInfo reads the gauges with the given settings. A source the user sets up outside MoltenTerm that never
// reported is looked up, read-only, for the setup to show, unless another source gives the windows.
func (m *Manager) usageInfo(blockId string, agent string, a usage.UsageAdapter, settings *wconfig.SettingsType, read usageRead) UsageInfo {
	return m.usageInfoCtx(context.Background(), blockId, agent, a, settings, read)
}

func (m *Manager) usageInfoCtx(parent context.Context, blockId string, agent string, a usage.UsageAdapter, settings *wconfig.SettingsType, read usageRead) UsageInfo {
	info := UsageInfo{BlockId: blockId, Agent: agent, PageURL: a.PageURL(), PageName: a.PageName(), HasGauges: usage.HasSources(a)}
	// Behind another provider (FR-AGC-008) the agent's plan gauges would be another account's, or empty: none show.
	if host := m.runProvider(blockId, agent); host != "" {
		info.HasGauges, info.Gauges, info.PageURL, info.PageName = false, usage.GaugesUnavailable, "", ""
		info.Provider, info.ProviderName = host, molten.ProviderDisplayName(host)
		return info
	}
	ctx := usage.WithFetch(usage.WithRefresh(parent, read.refresh), read.fetch)
	ctx, cancel := context.WithTimeout(ctx, usageReadTimeout)
	defer cancel()
	nowMs := m.now().UnixMilli()
	res := usage.ReadGauges(ctx, a, settings, blockId, nowMs)
	info.Experimental = experimentalInfo(a, settings, res)
	info.RefreshMs = usage.RefreshEveryOf(a, settings).Milliseconds()
	info.Gauges, info.Snapshot, info.Reason, info.SourceName = res.State, res.Snapshot, res.Reason, res.SourceName
	// A source with its own confirmation is not enabled yet, but the agent's gauges are: show its offer rather than off.
	if info.Gauges == usage.GaugesOff && info.Experimental != nil && usage.GaugesOn(settings, agent) {
		info.Gauges, info.Reason = usage.GaugesUnavailable, usage.ReasonWaiting
	}
	waiting := res.State == usage.GaugesUnavailable && res.Reason == usage.ReasonWaiting
	// Values that stopped coming may be those of a relay the user took out of the settings: they show, with their
	// age, only while the settings still run it.
	stale := res.State == usage.GaugesEnabled && res.PushedStale(nowMs, usageStaleAfter.Milliseconds())
	if !waiting && !stale {
		return info
	}
	cwd := ""
	if m.blockInfo != nil {
		if bi, err := m.blockInfo(blockId); err == nil {
			cwd = bi.cwd
		}
	}
	var setup *usage.UsageSetup
	// The launcher's relay already runs for this run: there is nothing to paste, the values come with the next
	// response (FR-SHELL-040-AC6).
	if !m.runRelaysStatusLine(blockId) {
		setup = usage.SetupOf(a, settings, cwd)
	}
	if setup == nil {
		// Still set up but quiet: a window another source still reports comes from it.
		if stale {
			fresh := res.FreshFirst(nowMs, usageStaleAfter.Milliseconds())
			info.Snapshot, info.SourceName = fresh.Snapshot, fresh.SourceName
		}
		return info
	}
	// Another source's windows (the experimental one's session and week) show rather than the setup.
	if other := res.Without(setup.Source, nowMs); other.State == usage.GaugesEnabled {
		info.Gauges, info.Snapshot, info.Reason, info.SourceName = other.State, other.Snapshot, "", other.SourceName
		return info
	}
	info.Gauges, info.Reason, info.Setup, info.Snapshot = usage.GaugesUnavailable, usage.ReasonNotSetUp, setup, nil
	return info
}

// experimentalInfo offers the agent's experimental source only while its gauges are on.
func experimentalInfo(a usage.UsageAdapter, settings *wconfig.SettingsType, res usage.GaugesResult) *ExperimentalInfo {
	src := usage.OptInOf(a)
	if src == nil || !usage.GaugesOn(settings, a.Id()) {
		return nil
	}
	on := src.OptedIn(settings)
	info := &ExperimentalInfo{Source: src.Id(), Name: src.Name(), On: on, Store: src.Store()}
	if on {
		info.Reason = res.Failures[src.Id()]
	}
	return info
}

// SetUsageGauges turns the plan gauges of the block's agent on or off, for that agent only, in
// `companion:usagegauges`; off clears what its sources read. The other open companions of the agent follow.
func (m *Manager) SetUsageGauges(blockId string, on bool) (UsageInfo, error) {
	agent, a, err := m.usageAdapter(blockId)
	if err != nil {
		return UsageInfo{}, err
	}
	if !usage.HasSources(a) {
		return UsageInfo{}, fmt.Errorf("no plan usage is known for %s yet", molten.AgentDisplayName(agent))
	}
	settings := wconfig.SettingsType{}
	if current := m.currentSettings(); current != nil {
		settings = *current
	}
	settings.CompanionUsageGauges = usage.WithGauges(settings.CompanionUsageGauges, agent, on)
	if m.writeGauges != nil {
		if err := m.writeGauges(settings.CompanionUsageGauges); err != nil {
			return UsageInfo{}, fmt.Errorf("the setting was not saved: %w", err)
		}
	}
	if !on {
		usage.ClearValues(a)
	}
	usage.SyncSources(a, &settings)
	m.syncLimits(agent, &settings)
	// Showing plan usage is the user's click: an experimental source already turned on calls within the Refresh limit.
	info := m.usageInfo(blockId, agent, a, &settings, usageRead{refresh: on, fetch: on})
	m.publishAgentUsage(blockId, agent, a, &settings)
	return info, nil
}

// publishAgentUsage gives the agent's other open companions the gauges the settings now give, from memory only.
func (m *Manager) publishAgentUsage(blockId string, agent string, a usage.UsageAdapter, settings *wconfig.SettingsType) {
	for _, other := range m.OpenBlocks() {
		if other == blockId || m.blockAgent(other) != agent {
			continue
		}
		m.publishBlockUsage(m.usageInfo(other, agent, a, settings, usageRead{}))
	}
}

// SetUsageExperimental turns the experimental source of the block's agent on or off (FR-SHELL-028). On comes only
// from the companion's confirmation and needs the agent's gauges on; off stops its calls and forgets what it read.
func (m *Manager) SetUsageExperimental(blockId string, on bool) (UsageInfo, error) {
	agent, a, err := m.usageAdapter(blockId)
	if err != nil {
		return UsageInfo{}, err
	}
	src := usage.OptInOf(a)
	if src == nil {
		return UsageInfo{}, fmt.Errorf("no experimental usage source for %s", molten.AgentDisplayName(agent))
	}
	settings := wconfig.SettingsType{}
	if current := m.currentSettings(); current != nil {
		settings = *current
	}
	if on && !usage.GaugesOn(&settings, agent) {
		return UsageInfo{}, fmt.Errorf("show plan usage first")
	}
	// Stopped before the setting is written: a companion asking meanwhile, with the settings not yet reloaded,
	// makes no call.
	if !on {
		if c, ok := src.(interface{ Clear() }); ok {
			c.Clear()
		}
	}
	if m.writeSetting != nil {
		var value any
		if on {
			value = true
		}
		if err := m.writeSetting(src.SettingKey(), value); err != nil {
			return UsageInfo{}, fmt.Errorf("the setting was not saved: %w", err)
		}
	}
	src.SetOptIn(&settings, on)
	usage.SyncSources(a, &settings)
	// Turning it on is the user's click: it calls at once, within the Refresh limit.
	info := m.usageInfo(blockId, agent, a, &settings, usageRead{refresh: on, fetch: on})
	m.publishAgentUsage(blockId, agent, a, &settings)
	return info, nil
}

func writeUsageSetting(key string, value any) error {
	return wconfig.SetBaseConfigValue(waveobj.MetaMapType{key: value})
}

func writeGaugesSetting(agents []string) error {
	var value any
	if len(agents) > 0 {
		value = agents
	}
	return wconfig.SetBaseConfigValue(waveobj.MetaMapType{wconfig.ConfigKey_CompanionUsageGauges: value})
}

// RecordStatusLine keeps what `molten agent statusline` read of Claude Code's status line input, only while the user
// shows Claude Code's plan usage, and publishes the block's gauges when they changed.
func (m *Manager) RecordStatusLine(req molten.AgentStatusLineRequest) error {
	if req.BlockId == "" {
		return fmt.Errorf("molten agent statusline must run in a MoltenTerm terminal")
	}
	settings := m.currentSettings()
	if !usage.GaugesOn(settings, "claude") {
		return nil
	}
	if m.blockInfo != nil {
		info, err := m.blockInfo(req.BlockId)
		if err != nil {
			return err
		}
		if info.remote {
			return fmt.Errorf("no plan usage for a remote terminal")
		}
	}
	now := m.now()
	changed := usage.DefaultStatusLineStore.Record(req, now.UnixMilli())
	if !m.usageDue(req.BlockId, changed, now) {
		return nil
	}
	a := usage.For("claude")
	m.publishBlockUsage(m.usageInfo(req.BlockId, "claude", a, settings, usageRead{}))
	return nil
}

func (m *Manager) usageDue(blockId string, changed bool, now time.Time) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	last, ok := m.usagePublished[blockId]
	if !changed && ok && now.Sub(last) < usageRepublishInterval {
		return false
	}
	m.usagePublished[blockId] = now
	return true
}

func (m *Manager) publishBlockUsage(info UsageInfo) {
	if m.publishUsage == nil {
		return
	}
	m.publishUsage(info)
}

// settingsUnreadable tells a settings.json that failed to read: its values then fall back to the defaults, which would
// read as every source turned off and clear what the sources recorded (#2451). The sources wait for a readable file.
func settingsUnreadable(config wconfig.FullConfigType) bool {
	for _, e := range config.ConfigErrors {
		if filepath.Base(e.File) == "settings.json" {
			return true
		}
	}
	return false
}

// settingsChanged clears what a source read once the user turned it off (the agent's gauges or the source's own
// opt-in), from the companion or in settings.json.
func settingsChanged(settings *wconfig.SettingsType) {
	for _, agent := range usage.Agents() {
		usage.SyncSources(usage.For(agent), settings)
	}
}

func (m *Manager) settingsChanged(settings *wconfig.SettingsType) {
	settingsChanged(settings)
	for _, agent := range usage.Agents() {
		m.syncLimits(agent, settings)
	}
}

const (
	limitsUnset = iota
	limitsKept
	limitsForgotten
)

// syncLimits makes the plan limits a session log gave follow the agent's gauges (NFR-SHELL-011): turned off, they
// are forgotten and none is kept; turned on, the session is read again from its start, since none was kept before.
func (m *Manager) syncLimits(agent string, settings *wconfig.SettingsType) {
	if agent != "codex" {
		return
	}
	if !usage.GaugesOn(settings, agent) {
		m.limitsState.Store(limitsForgotten)
		m.forEachWatcher((*watcher).forgetLimits)
		return
	}
	if m.limitsState.Swap(limitsKept) != limitsKept {
		m.forEachWatcher((*watcher).rereadLimits)
	}
}

// codexLimitsKept: whether a session's plan limits are kept now.
func (m *Manager) codexLimitsKept() bool {
	switch m.limitsState.Load() {
	case limitsKept:
		return true
	case limitsForgotten:
		return false
	}
	return usage.GaugesOn(m.currentSettings(), "codex")
}

func (m *Manager) forEachWatcher(fn func(w *watcher)) {
	m.lock.Lock()
	list := make([]*watcher, 0, len(m.watchers))
	for _, w := range m.watchers {
		list = append(list, w)
	}
	m.lock.Unlock()
	for _, w := range list {
		fn(w)
	}
}

func (w *watcher) forgetLimits() {
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	if w.agent == "codex" && w.session != nil {
		w.session.ClearCodexLimits()
	}
}

// rereadLimits asks the loop to read the followed session again from its start; until it did, the session is
// loading, so the gauges wait instead of showing nothing known.
func (w *watcher) rereadLimits() {
	w.lock.Lock()
	unlock := w.lockSession()
	if w.agent != "codex" || w.session == nil {
		unlock()
		w.lock.Unlock()
		return
	}
	w.session.ClearCodexLimits()
	unlock()
	w.reread = true
	w.status = StatusLoading
	w.version++
	w.lock.Unlock()
	w.poke()
}

// rereadIfAsked follows the session again from its start. The transcript's other readers read it with the limits the
// gauges forgot, so it is read again for all of them, into a session that is swapped in whole.
func (w *watcher) rereadIfAsked() {
	w.lock.Lock()
	asked := w.reread
	w.reread = false
	path, linkedBy, started, guess := w.path, w.linkedBy, w.linkedStarted, w.guess
	w.lock.Unlock()
	if !asked || w.tr == nil || path == "" {
		return
	}
	w.fresh = true
	w.dropTranscript()
	w.follow(path, linkedBy, started, guess)
}

func (m *Manager) setUsageVisible(blockId string, visible bool) {
	m.lock.Lock()
	defer m.lock.Unlock()
	m.usageVisible[blockId] = visible
}

// usageIsVisible: whether the block's companion last asked from a window that shows. Unknown counts as hidden, so a
// read nobody asked for never starts a process or a call.
func (m *Manager) usageIsVisible(blockId string) bool {
	m.lock.Lock()
	defer m.lock.Unlock()
	return m.usageVisible[blockId]
}

// CodexLimits is the Codex usage source's lookup (DS-SHELL-033): the plan limits of the Codex session the block's
// companion follows, read with the transcript; nothing else is opened for them.
func (m *Manager) CodexLimits(blockId string) (usage.CodexTranscriptLimits, bool) {
	w := m.watcher(blockId)
	if w == nil {
		return usage.CodexTranscriptLimits{}, false
	}
	return w.codexLimits()
}

func (w *watcher) codexLimits() (usage.CodexTranscriptLimits, bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	if w.agent != "codex" || w.session == nil {
		return usage.CodexTranscriptLimits{}, false
	}
	limits, _ := w.session.CodexLimits()
	limits.Loading = w.status == StatusLoading
	return limits, true
}

// limitsState: the session the loop follows for Codex, its limits' revision, and whether it was read through.
func (w *watcher) limitsState() (*Session, int64, bool) {
	w.lock.Lock()
	defer w.lock.Unlock()
	defer w.lockSession()()
	if w.agent != "codex" || w.session == nil {
		return nil, 0, false
	}
	return w.session, w.session.LimitsRev(), w.status == StatusLive
}

// publishLimitsIfChanged publishes the block's Codex gauges once its session is read through, and whenever a new
// token_count changes its limits, so they show within a tick of Codex writing them (FR-SHELL-029).
func (w *watcher) publishLimitsIfChanged() {
	session, rev, ready := w.limitsState()
	if session != w.limitsSession {
		w.limitsSession, w.limitsReady, w.limitsRev = session, false, 0
	}
	if session == nil || !ready {
		return
	}
	first := !w.limitsReady
	if !first && rev == w.limitsRev {
		return
	}
	w.limitsReady, w.limitsRev = true, rev
	w.m.codexLimitsChanged(w.blockId, first)
}

// codexLimitsChanged publishes a block's Codex gauges while they show. A new token_count never waits for a process;
// a session read through without any may start the app-server, off the companion's loop.
func (m *Manager) codexLimitsChanged(blockId string, first bool) {
	settings := m.currentSettings()
	if !usage.GaugesOn(settings, "codex") {
		return
	}
	a := usage.For("codex")
	if a == nil {
		return
	}
	if !first {
		m.publishBlockUsage(m.usageInfoCtx(usage.WithoutProcess(context.Background()), blockId, "codex", a, settings, usageRead{}))
		return
	}
	m.running.Add(1)
	go func() {
		defer m.running.Done()
		defer func() {
			panichandler.PanicHandler("molten:companion:usage", recover())
		}()
		m.publishBlockUsage(m.usageInfo(blockId, "codex", a, settings, usageRead{fetch: m.usageIsVisible(blockId)}))
	}()
}
