// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package mission

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/util/utilfn"
)

// The trust rule for a project's declared commands (DS-MC-005), as for mods (FR-MORPH-004): MoltenTerm runs them
// only after the user trusted them, and asks again whenever they change. Trust is a hash of every command the pipeline
// declares, recorded per project folder.

const TrustFileName = "trust.json"

type TrustedCommand struct {
	Kind  string            `json:"kind"`
	Id    string            `json:"id"`
	Title string            `json:"title,omitempty"`
	Run   string            `json:"run"`
	Cwd   string            `json:"cwd,omitempty"`
	Env   map[string]string `json:"env,omitempty"`
	// Remote: the remote jobs whose verdict stands for a CI job when it overflows (#2980). Trusted with its command: who
	// changes them changes what counts as a run of the job.
	Remote []string `json:"remote,omitempty"`
	// Placement: where the job says it runs (FR-MC-050), as the pipeline file writes it; empty when the project's default
	// decides. Pinned: the job needs this computer. Both change what counts as a run of the job, so both are trusted.
	Placement string `json:"placement,omitempty"`
	Pinned    bool   `json:"pinned,omitempty"`
	// Where and WhereText tell the developer reviewing the commands where the job goes once they are trusted, and why
	// (FR-MC-050): what the sheet shows. They are read from the others and the project's switch, never trusted themselves,
	// so CommandsHash leaves them out.
	Where     string      `json:"where,omitempty"`
	WhereText *uimsg.Text `json:"wheretext,omitempty"`
}

type UntrustedInfo struct {
	Hash     string           `json:"hash"`
	Commands []TrustedCommand `json:"commands"`
}

// PipelineCommands lists every command a pipeline declares, in a stable order.
func PipelineCommands(p *molten.Pipeline) []TrustedCommand {
	var rtn []TrustedCommand
	if p == nil {
		return rtn
	}
	if p.Ci != nil {
		if p.Ci.Prepare != nil {
			prepare := p.Ci.Prepare
			rtn = append(rtn, TrustedCommand{Kind: "ciprepare", Id: "prepare", Title: "Prepare the CI", Run: prepare.Run, Cwd: prepare.Cwd, Env: prepare.Env})
		}
		for _, job := range p.Ci.Jobs {
			rtn = append(rtn, TrustedCommand{Kind: "ci", Id: job.Name, Title: job.Title, Run: job.Run, Cwd: job.Cwd, Env: job.Env, Remote: job.RemoteJobs,
				Placement: job.Placement, Pinned: job.NeedsComputer})
		}
	}
	for _, build := range p.Builds {
		if build.Prepare != nil {
			rtn = append(rtn, TrustedCommand{Kind: "buildprepare", Id: build.Id, Title: build.Title, Run: build.Prepare.Run, Cwd: build.Prepare.Cwd, Env: build.Prepare.Env})
		}
		rtn = append(rtn, TrustedCommand{Kind: "build", Id: build.Id, Title: build.Title, Run: build.Run, Cwd: build.Cwd, Env: build.Env})
	}
	if p.Release != nil {
		// The cut runs these before it tags (#2365), inside a step that is already trusted: declaring or changing one asks again.
		for _, check := range p.Release.Preflight {
			rtn = append(rtn, TrustedCommand{Kind: "preflight", Id: check.Id, Title: check.Title, Run: check.Run, Cwd: check.Cwd})
		}
		for _, step := range p.Release.Rc {
			if step.IsManual() {
				continue
			}
			rtn = append(rtn, TrustedCommand{Kind: "rc", Id: step.Id, Title: step.Title, Run: step.Run, Cwd: step.Cwd, Env: step.Env})
		}
		for _, step := range p.Release.Public {
			if step.IsManual() {
				continue
			}
			rtn = append(rtn, TrustedCommand{Kind: "public", Id: step.Id, Title: step.Title, Run: step.Run, Cwd: step.Cwd, Env: step.Env})
		}
	}
	// The release chain runs the declared formatter on the files it writes (#1095): declaring or changing it asks again.
	if p.Versions != nil && strings.TrimSpace(p.Versions.Format) != "" {
		rtn = append(rtn, TrustedCommand{Kind: "format", Id: "format", Title: "Format the release's files", Run: p.Versions.Format})
	}
	// The release runs the declared notes agent on commit and issue text (#2121): declaring or changing it asks again.
	if p.Versions != nil && len(p.Versions.NotesAgent) > 0 {
		rtn = append(rtn, TrustedCommand{Kind: "notesagent", Id: "notesagent", Title: "Write the release notes", Run: argvLine(p.Versions.NotesAgent)})
	}
	for _, step := range p.Steps {
		rtn = append(rtn, TrustedCommand{Kind: "step", Id: step.Id, Title: step.Title, Run: step.Run, Cwd: step.Cwd, Env: step.Env})
	}
	// A dependency's sync runs in this project's root like any step (FR-MC-030-AC2): declaring or changing one asks again.
	for i, dep := range p.DependsOn {
		if dep.Sync == "" {
			continue
		}
		id := fmt.Sprintf("%s %s@%s", DepSyncStepId(i), strings.ToLower(strings.TrimSpace(dep.Project)), strings.TrimSpace(dep.Branch))
		rtn = append(rtn, TrustedCommand{Kind: RunKindSync, Id: id, Title: "Sync from " + strings.TrimSpace(dep.Project), Run: dep.Sync})
	}
	return rtn
}

// argvLine shows an argv as a shell would read it: each argument quoted when it needs to be, so two different argvs
// never show (or hash) the same.
func argvLine(argv []string) string {
	parts := make([]string, len(argv))
	for i, arg := range argv {
		parts[i] = utilfn.ShellQuote(arg, false, -1)
		if arg == "" {
			parts[i] = "''"
		}
	}
	return strings.Join(parts, " ")
}

// CommandsHash changes whenever a command, its folder or its environment changes; titles do not count.
func CommandsHash(commands []TrustedCommand) string {
	type key struct {
		Kind string            `json:"kind"`
		Id   string            `json:"id"`
		Run  string            `json:"run"`
		Cwd  string            `json:"cwd"`
		Env  map[string]string `json:"env"`
		// omitempty: a pipeline that declares no remote job keeps the hash it was trusted under.
		Remote []string `json:"remote,omitempty"`
		// omitempty, likewise: a job with no placement of its own, and not pinned, keeps its hash (FR-MC-050).
		Placement string `json:"placement,omitempty"`
		Pinned    bool   `json:"pinned,omitempty"`
	}
	keys := make([]key, 0, len(commands))
	for _, c := range commands {
		keys = append(keys, key{Kind: c.Kind, Id: c.Id, Run: c.Run, Cwd: c.Cwd, Env: c.Env, Remote: c.Remote, Placement: c.Placement, Pinned: c.Pinned})
	}
	sort.SliceStable(keys, func(i, j int) bool {
		if keys[i].Kind != keys[j].Kind {
			return keys[i].Kind < keys[j].Kind
		}
		return keys[i].Id < keys[j].Id
	})
	data, _ := json.Marshal(keys)
	sum := sha256.Sum256(data)
	return hex.EncodeToString(sum[:])
}

type TrustStore struct {
	lock sync.Mutex
	file string
}

func MakeTrustStore(file string) *TrustStore {
	return &TrustStore{file: file}
}

func (t *TrustStore) readLocked() map[string]string {
	trusted := map[string]string{}
	data, err := os.ReadFile(t.file)
	if err == nil {
		json.Unmarshal(data, &trusted)
	}
	return trusted
}

func (t *TrustStore) IsTrusted(dir string, hash string) bool {
	t.lock.Lock()
	defer t.lock.Unlock()
	return hash != "" && t.readLocked()[dir] == hash
}

func (t *TrustStore) Trust(dir string, hash string) error {
	t.lock.Lock()
	defer t.lock.Unlock()
	trusted := t.readLocked()
	trusted[dir] = hash
	if err := os.MkdirAll(filepath.Dir(t.file), 0700); err != nil {
		return err
	}
	data, err := json.MarshalIndent(trusted, "", "  ")
	if err != nil {
		return err
	}
	tmp := t.file + ".tmp"
	if err := os.WriteFile(tmp, data, 0600); err != nil {
		return err
	}
	return os.Rename(tmp, t.file)
}
