// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"os"
	"path/filepath"
	"slices"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/panichandler"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
)

// Using MoltenTerm means using its guides (FR-ONB-006, DS-ONB-006): at every start wavesrv installs them for each
// coding agent found on the login shell's PATH, and rewrites them when MoltenTerm's version changes. The agents the
// user removed them from with `molten agent remove` are remembered here and left alone.
// The same record keeps what the hook setup offer (#221, agenthooks.go) must remember: the agents the user dismissed
// it for, and the agents whose hooks reported once, so a later run does not offer what is already set up.

const agentGuidesFileName = "agent-guides.json"

var agentGuidesLock = &sync.Mutex{}

type agentGuidesState struct {
	Declined []string `json:"declined,omitempty"`
	// Agent state ids (claude, codex), not guide profile ids.
	HooksDeclined []string `json:"hooksdeclined,omitempty"`
	HooksSeen     []string `json:"hooksseen,omitempty"`
	// agent + ":" + revision key; unlike HooksDeclined these suppress only one reviewed revision.
	HookUpdatesDeclined []string `json:"hookupdatesdeclined,omitempty"`
}

type AgentSyncResult struct {
	Id  string
	Err error
}

func agentGuidesFile(dataDir string) string {
	return filepath.Join(dataDir, "molten", agentGuidesFileName)
}

func readAgentGuidesState(dataDir string) (agentGuidesState, error) {
	var state agentGuidesState
	data, err := os.ReadFile(agentGuidesFile(dataDir))
	if errors.Is(err, fs.ErrNotExist) {
		return state, nil
	}
	if err != nil {
		return state, err
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return state, fmt.Errorf("%s: %w", agentGuidesFile(dataDir), err)
	}
	return state, nil
}

func writeAgentGuidesState(dataDir string, state agentGuidesState) error {
	path := agentGuidesFile(dataDir)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

// An unreadable file counts as no refusal: the guides are part of MoltenTerm, a broken record must not hide them.
func IsAgentDeclined(dataDir string, agentId string) bool {
	agentGuidesLock.Lock()
	defer agentGuidesLock.Unlock()
	state, err := readAgentGuidesState(dataDir)
	if err != nil {
		return false
	}
	return slices.Contains(state.Declined, agentId)
}

func SetAgentDeclined(dataDir string, agentId string, declined bool) error {
	agentGuidesLock.Lock()
	defer agentGuidesLock.Unlock()
	state, err := readAgentGuidesState(dataDir)
	if err != nil && declined {
		return err
	}
	state.Declined = slices.DeleteFunc(state.Declined, func(id string) bool { return id == agentId })
	if declined {
		state.Declined = append(state.Declined, agentId)
	}
	return writeAgentGuidesState(dataDir, state)
}

// An unreadable file counts as nothing remembered: the offer may show, which is harmless.
func agentGuidesListHas(dataDir string, list func(*agentGuidesState) *[]string, id string) bool {
	agentGuidesLock.Lock()
	defer agentGuidesLock.Unlock()
	state, err := readAgentGuidesState(dataDir)
	if err != nil {
		return false
	}
	return slices.Contains(*list(&state), id)
}

// agentGuidesListAdd never rewrites a record it could not read: the other lists would be lost.
func agentGuidesListAdd(dataDir string, list func(*agentGuidesState) *[]string, id string) error {
	agentGuidesLock.Lock()
	defer agentGuidesLock.Unlock()
	state, err := readAgentGuidesState(dataDir)
	if err != nil {
		return err
	}
	ids := list(&state)
	if slices.Contains(*ids, id) {
		return nil
	}
	*ids = append(*ids, id)
	return writeAgentGuidesState(dataDir, state)
}

func hooksDeclinedList(state *agentGuidesState) *[]string { return &state.HooksDeclined }
func hooksSeenList(state *agentGuidesState) *[]string     { return &state.HooksSeen }

func IsAgentHooksOfferDeclined(dataDir string, agent string) bool {
	return agentGuidesListHas(dataDir, hooksDeclinedList, agent)
}

func DeclineAgentHooksOffer(dataDir string, agent string) error {
	return agentGuidesListAdd(dataDir, hooksDeclinedList, agent)
}

func AgentHooksSeen(dataDir string, agent string) bool {
	return agentGuidesListHas(dataDir, hooksSeenList, agent)
}

func MarkAgentHooksSeen(dataDir string, agent string) error {
	return agentGuidesListAdd(dataDir, hooksSeenList, agent)
}

func hookUpdateDismissalId(agent string, updateKey string) string {
	if agent == "" || updateKey == "" {
		return ""
	}
	return agent + ":" + updateKey
}

func IsAgentHookUpdateDeclined(dataDir string, agent string, updateKey string) bool {
	id := hookUpdateDismissalId(agent, updateKey)
	return id != "" && agentGuidesListHas(dataDir, func(state *agentGuidesState) *[]string {
		return &state.HookUpdatesDeclined
	}, id)
}

func DeclineAgentHookUpdate(dataDir string, agent string, updateKey string) error {
	id := hookUpdateDismissalId(agent, updateKey)
	if id == "" {
		return fmt.Errorf("a hook update dismissal needs its agent and revision key")
	}
	return agentGuidesListAdd(dataDir, func(state *agentGuidesState) *[]string {
		return &state.HookUpdatesDeclined
	}, id)
}

// SyncAgentGuides installs the guides for every agent found in pathList that the user did not decline and whose
// guides are missing or out of date. It returns one result per agent it installed for.
func SyncAgentGuides(env AgentEnv, version string, pathList string) []AgentSyncResult {
	var results []AgentSyncResult
	for _, profile := range AgentProfiles {
		if profile.Executable == "" || LookPathIn(profile.Executable, pathList) == "" {
			continue
		}
		if IsAgentDeclined(env.DataDir, profile.Id) || !profile.NeedsInstall(env, version) {
			continue
		}
		_, err := profile.Install(env, version)
		results = append(results, AgentSyncResult{Id: profile.Id, Err: err})
	}
	return results
}

var guideEnvsLock sync.Mutex
var guideEnvs func(base AgentEnv) []AgentEnv

// UseGuideEnvs sets where else the guides go: one environment per configuration folder of an agent account (FR-ACCT-008,
// pkg/molten/agentaccounts), which this package cannot import. Each gets the guides' rules: declined agents, up to date.
func UseGuideEnvs(fn func(base AgentEnv) []AgentEnv) {
	guideEnvsLock.Lock()
	defer guideEnvsLock.Unlock()
	guideEnvs = fn
}

func extraGuideEnvs(base AgentEnv) []AgentEnv {
	guideEnvsLock.Lock()
	fn := guideEnvs
	guideEnvsLock.Unlock()
	if fn == nil {
		return nil
	}
	return fn(base)
}

// Reading the login shell's PATH can take seconds; the start never waits for it.
func StartAgentGuideSync() {
	go func() {
		defer func() {
			panichandler.PanicHandler("molten:AgentGuideSync", recover())
		}()
		home, err := os.UserHomeDir()
		if err != nil {
			log.Printf("molten: agent guides not installed: %v\n", err)
			return
		}
		env := AgentEnv{Home: home, DataDir: wavebase.GetWaveDataDir(), Getenv: os.Getenv}
		pathList := LoginPath()
		envs := append([]AgentEnv{env}, extraGuideEnvs(env)...)
		for _, e := range envs {
			for _, result := range SyncAgentGuides(e, wavebase.WaveVersion, pathList) {
				if result.Err != nil {
					log.Printf("molten: agent guides for %s: %v\n", result.Id, result.Err)
					continue
				}
				log.Printf("molten: agent guides installed for %s (v%s)\n", result.Id, wavebase.WaveVersion)
			}
		}
		// The agents' SaaSFoundryAI identities (#2514): read once per start, saved for the agent launcher.
		if err := RefreshSfCatalog(context.Background(), env.DataDir, pathList); err != nil {
			log.Printf("molten: SaaSFoundryAI agent catalog not read, built-in identities apply: %v\n", err)
		}
	}()
}
