// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// The placement of a CI job in the pipeline file (FR-MC-050, DS-MC-033): what `molten project validate` says of it, and the
// edit `molten ci placement` makes. Where a job runs when it has no placement of its own is decided when a run starts
// (pkg/molten/mission/ci_placement.go), never written here.

const maxWorkflowBytes = 1 << 20

// checkPlacement: what the file alone contradicts is an error, since the job could never run where it says. What depends
// on the rest of the checkout (the workflows, the manifest) is a warning: a renamed workflow job, or a manifest not merged
// yet, sends the job to this computer, which is safe, and must not stop the whole local CI.
func (c *pipelineChecker) checkPlacement(where string, job PipelineJob) {
	switch job.Placement {
	case "", PipelinePlacementLocal:
	case PipelinePlacementRemote, PipelinePlacementLoaded:
		if len(job.RemoteJobs) == 0 {
			c.errorf("%s: placement %q needs remotejobs: no remote job is declared to run this job's commands", where, job.Placement)
		}
		if job.NeedsComputer {
			c.warnf("%s: needscomputer keeps this job on this computer, so placement %q never applies", where, job.Placement)
		}
	default:
		c.errorf("%s: placement must be %s or left out (got %q)", where, strings.Join(PipelinePlacements, ", "), job.Placement)
	}
	c.checkRemoteJobsDefined(where, job.RemoteJobs)
	if job.MovesRemote() && UsesSaaSFoundry(c.dir) {
		if _, declared := SaaSFoundryCiOverflow(c.dir); !declared {
			c.warnf("%s: placement %q needs ci.overflow in %s: a SaaSFoundryAI project sends no job to the remote CI without it, so this job runs here",
				where, job.Placement, ProjectSaaSFoundryFile)
		}
	}
}

// workflowIndex reads the repository's workflow files once, for the names GitHub gives their jobs.
type workflowIndex struct {
	root  string
	files map[string]workflowJobs
}

type workflowJobs struct {
	// err: why the file is not read (missing, too large, not a workflow).
	err error
	// labels: what GitHub calls each job of the file, its name or else its key.
	labels []string
}

func (c *pipelineChecker) workflowOf(path string) workflowJobs {
	if c.workflows == nil {
		root := FindGitRoot(c.dir)
		if root == "" {
			root = c.dir
		}
		c.workflows = &workflowIndex{root: root, files: map[string]workflowJobs{}}
	}
	if known, ok := c.workflows.files[path]; ok {
		return known
	}
	read := readWorkflowJobs(filepath.Join(c.workflows.root, filepath.FromSlash(path)))
	c.workflows.files[path] = read
	return read
}

func readWorkflowJobs(file string) workflowJobs {
	info, err := os.Stat(file)
	if err != nil {
		return workflowJobs{err: err}
	}
	if info.Size() > maxWorkflowBytes {
		return workflowJobs{err: fmt.Errorf("the file is too large to read")}
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return workflowJobs{err: err}
	}
	var doc struct {
		Jobs map[string]struct {
			Name string `yaml:"name"`
		} `yaml:"jobs"`
	}
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return workflowJobs{err: err}
	}
	var labels []string
	for key, job := range doc.Jobs {
		label := job.Name
		if label == "" {
			label = key
		}
		labels = append(labels, label)
	}
	slices.Sort(labels)
	return workflowJobs{labels: labels}
}

// workflowJobMatches: name is how GitHub shows a run of a job labelled label. A matrix adds its values after the label
// ("Test (ubuntu)"), a reusable workflow its caller before the called job's name, and a label with an expression
// (`${{ matrix.os }}`) can only be matched up to it.
func workflowJobMatches(label string, name string) bool {
	if i := strings.Index(label, "${{"); i >= 0 {
		return strings.HasPrefix(name, label[:i])
	}
	return name == label || strings.HasPrefix(name, label+" (") || strings.HasPrefix(name, label+" / ")
}

// checkRemoteJobsDefined warns about a remote job the repository's workflows do not define. The names that are not in the
// form of a remote job are already an error (checkRemoteJobs).
func (c *pipelineChecker) checkRemoteJobsDefined(where string, names []string) {
	for _, name := range names {
		path, job, ok := SplitRemoteJob(name)
		if !ok {
			continue
		}
		workflow := c.workflowOf(path)
		switch {
		case workflow.err != nil && os.IsNotExist(workflow.err):
			c.warnf("%s: remotejobs names %q, but %s does not exist in this repository", where, name, path)
		case workflow.err != nil:
			c.warnf("%s: remotejobs names %q, but %s could not be read as a workflow (%v)", where, name, path, workflow.err)
		case !slices.ContainsFunc(workflow.labels, func(label string) bool { return workflowJobMatches(label, job) }):
			c.warnf("%s: remotejobs names %q, but %s defines no job of that name", where, name, path)
		}
	}
}

type jsonSpan struct {
	key      string
	keyStart int
	keyEnd   int
	valStart int
	valEnd   int
}

// jsonSpanScanner finds where the members of a JSON document lie, so an edit changes only its own bytes: the pipeline
// file is written and reviewed by hand, and its layout is the author's. It reads documents that parse already.
type jsonSpanScanner struct {
	data []byte
}

func (s jsonSpanScanner) skipSpace(i int) int {
	for i < len(s.data) && (s.data[i] == ' ' || s.data[i] == '\t' || s.data[i] == '\n' || s.data[i] == '\r') {
		i++
	}
	return i
}

func (s jsonSpanScanner) stringEnd(i int) (int, error) {
	if i >= len(s.data) || s.data[i] != '"' {
		return 0, fmt.Errorf("the pipeline file is not the JSON it was read as (offset %d)", i)
	}
	for j := i + 1; j < len(s.data); j++ {
		switch s.data[j] {
		case '\\':
			j++
		case '"':
			return j + 1, nil
		}
	}
	return 0, fmt.Errorf("the pipeline file ends inside a string")
}

// valueEnd is the offset after the value that starts at i.
func (s jsonSpanScanner) valueEnd(i int) (int, error) {
	if i >= len(s.data) {
		return 0, fmt.Errorf("the pipeline file ends before a value")
	}
	switch s.data[i] {
	case '"':
		return s.stringEnd(i)
	case '{', '[':
		depth := 0
		for i < len(s.data) {
			switch s.data[i] {
			case '"':
				end, err := s.stringEnd(i)
				if err != nil {
					return 0, err
				}
				i = end
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					return i + 1, nil
				}
			}
			i++
		}
		return 0, fmt.Errorf("the pipeline file ends inside an object or an array")
	}
	for i < len(s.data) && !strings.ContainsRune(" \t\n\r,]}", rune(s.data[i])) {
		i++
	}
	return i, nil
}

// object lists the members of the object that starts at i, and the offset after it.
func (s jsonSpanScanner) object(i int) ([]jsonSpan, int, error) {
	if i >= len(s.data) || s.data[i] != '{' {
		return nil, 0, fmt.Errorf("an object was expected in the pipeline file (offset %d)", i)
	}
	var members []jsonSpan
	i = s.skipSpace(i + 1)
	for i < len(s.data) && s.data[i] != '}' {
		keyEnd, err := s.stringEnd(i)
		if err != nil {
			return nil, 0, err
		}
		var key string
		if err := json.Unmarshal(s.data[i:keyEnd], &key); err != nil {
			return nil, 0, err
		}
		valStart := s.skipSpace(keyEnd)
		if valStart >= len(s.data) || s.data[valStart] != ':' {
			return nil, 0, fmt.Errorf("a colon was expected after %q in the pipeline file", key)
		}
		valStart = s.skipSpace(valStart + 1)
		valEnd, err := s.valueEnd(valStart)
		if err != nil {
			return nil, 0, err
		}
		members = append(members, jsonSpan{key: key, keyStart: i, keyEnd: keyEnd, valStart: valStart, valEnd: valEnd})
		i = s.skipSpace(valEnd)
		if i < len(s.data) && s.data[i] == ',' {
			i = s.skipSpace(i + 1)
		}
	}
	if i >= len(s.data) {
		return nil, 0, fmt.Errorf("the pipeline file ends inside an object")
	}
	return members, i + 1, nil
}

// elements lists the offsets where the elements of the array that starts at i begin.
func (s jsonSpanScanner) elements(i int) ([]int, error) {
	if i >= len(s.data) || s.data[i] != '[' {
		return nil, fmt.Errorf("an array was expected in the pipeline file (offset %d)", i)
	}
	var starts []int
	i = s.skipSpace(i + 1)
	for i < len(s.data) && s.data[i] != ']' {
		end, err := s.valueEnd(i)
		if err != nil {
			return nil, err
		}
		starts = append(starts, i)
		i = s.skipSpace(end)
		if i < len(s.data) && s.data[i] == ',' {
			i = s.skipSpace(i + 1)
		}
	}
	return starts, nil
}

// memberOf finds the member of an object the way the decoder does: a key matches case-insensitively. A member that is there
// twice is refused, since the decoder keeps one of them and an edit of the other would change nothing the runs read.
func memberOf(members []jsonSpan, key string) (int, bool, error) {
	found := -1
	for i, m := range members {
		if !strings.EqualFold(m.key, key) {
			continue
		}
		if found >= 0 {
			return 0, false, fmt.Errorf("the pipeline file has the member %q more than once, so which one counts is not clear: keep one of them", key)
		}
		found = i
	}
	return max(found, 0), found >= 0, nil
}

// lastMemberOf is the last member that matches key, for where to insert after it.
func lastMemberOf(members []jsonSpan, key string) (int, bool) {
	for i := len(members) - 1; i >= 0; i-- {
		if strings.EqualFold(members[i].key, key) {
			return i, true
		}
	}
	return 0, false
}

// SetJobPlacement is the contents of a `.molten/project.json` with the placement of the CI job named job set, or taken
// away when placement is empty (the project's default applies again). Everything else stays byte for byte as it was.
func SetJobPlacement(data []byte, job string, placement string) ([]byte, error) {
	if placement != "" && !slices.Contains(PipelinePlacements, placement) {
		return nil, fmt.Errorf("a placement is %s (got %q)", strings.Join(PipelinePlacements, ", "), placement)
	}
	s := jsonSpanScanner{data: data}
	rootMembers, _, err := s.object(s.skipSpace(0))
	if err != nil {
		return nil, err
	}
	missing := fmt.Errorf("the pipeline declares no CI job %q", job)
	at, ok, err := memberOf(rootMembers, "ci")
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, missing
	}
	ciMembers, _, err := s.object(rootMembers[at].valStart)
	if err != nil {
		return nil, err
	}
	at, ok, err = memberOf(ciMembers, "jobs")
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, missing
	}
	starts, err := s.elements(ciMembers[at].valStart)
	if err != nil {
		return nil, err
	}
	for _, start := range starts {
		members, _, err := s.object(start)
		if err != nil {
			return nil, err
		}
		nameAt, ok, err := memberOf(members, "name")
		if err != nil {
			return nil, err
		}
		if !ok {
			continue
		}
		var name string
		if json.Unmarshal(data[members[nameAt].valStart:members[nameAt].valEnd], &name) != nil || name != job {
			continue
		}
		return s.editPlacement(start, members, placement)
	}
	return nil, missing
}

func splice(data []byte, from int, to int, with string) []byte {
	rtn := make([]byte, 0, len(data)-(to-from)+len(with))
	rtn = append(rtn, data[:from]...)
	rtn = append(rtn, with...)
	return append(rtn, data[to:]...)
}

// editPlacement changes the placement member of the job object that starts at start.
func (s jsonSpanScanner) editPlacement(start int, members []jsonSpan, placement string) ([]byte, error) {
	quoted, _ := json.Marshal(placement)
	at, has, err := memberOf(members, "placement")
	if err != nil {
		return nil, err
	}
	switch {
	case has && placement == "":
		if at > 0 {
			return splice(s.data, members[at-1].valEnd, members[at].valEnd, ""), nil
		}
		// The job has its name besides, so a member that comes first is followed by another.
		return splice(s.data, members[0].keyStart, members[1].keyStart, ""), nil
	case has:
		return splice(s.data, members[at].valStart, members[at].valEnd, string(quoted)), nil
	case placement == "":
		return slices.Clone(s.data), nil
	}
	// The new member follows the job's remotejobs when it has them, and takes the layout of the members around it.
	after := len(members) - 1
	if remote, ok := lastMemberOf(members, "remotejobs"); ok {
		after = remote
	}
	separator := "," + string(s.data[start+1:members[0].keyStart])
	if len(members) > 1 {
		separator = string(s.data[members[0].valEnd:members[1].keyStart])
	}
	colon := string(s.data[members[0].keyEnd:members[0].valStart])
	member := separator + `"placement"` + colon + string(quoted)
	return splice(s.data, members[after].valEnd, members[after].valEnd, member), nil
}
