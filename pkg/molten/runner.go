// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"fmt"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"strings"

	"gopkg.in/yaml.v3"
)

// A machine of the project's own that runs its remote CI (#2982, FR-MC-051): a self-hosted runner of the repository,
// registered on that machine and named in the project by its label alone. MoltenTerm reads the label and what GitHub says
// of the runner (pkg/molten/remoteci); it never holds an address, a user, a key or a registration token, so nothing of the
// kind is a field of any file it reads, and the validator refuses one (RefusedField).

const (
	// RunnerLabelMax is the longest label, as SaaSFoundryAI's ci.resources.machines[].label allows.
	RunnerLabelMax = 32

	maxWorkflowFiles = 200
	workflowsFolder  = ".github/workflows"
)

// The label's shape is SaaSFoundryAI's (letters and digits joined by one underscore or hyphen, never only digits, no dot,
// so a host name or an address cannot be one).
var runnerLabelRe = regexp.MustCompile(`^[A-Za-z0-9]+([_-][A-Za-z0-9]+)*$`)

var digitsOnlyRe = regexp.MustCompile(`^[0-9]+$`)

// runnerBuiltinLabels are the labels every self-hosted runner carries, and the names SaaSFoundryAI reserves: a project's
// own runner is told apart from the others by none of them.
var runnerBuiltinLabels = []string{"self-hosted", "linux", "macos", "windows", "x64", "x86", "arm", "arm64", "github", "local"}

// ValidRunnerLabel says why a label cannot name a project's runner, nil when it can.
func ValidRunnerLabel(label string) error {
	switch {
	case label == "":
		return fmt.Errorf("the runner label is empty")
	case len(label) > RunnerLabelMax:
		return fmt.Errorf("the runner label %q is longer than %d characters", label, RunnerLabelMax)
	case !runnerLabelRe.MatchString(label):
		return fmt.Errorf("the runner label %q must be letters and digits joined by one '_' or '-': a label names the machine, never where it is (no dot, no address, no user)", label)
	case digitsOnlyRe.MatchString(label):
		return fmt.Errorf("the runner label %q is only digits", label)
	case slices.ContainsFunc(runnerBuiltinLabels, func(builtin string) bool { return strings.EqualFold(builtin, label) }):
		return fmt.Errorf("the runner label %q is one every self-hosted runner has (or a name reserved by SaaSFoundryAI): choose one that names this machine", label)
	}
	return nil
}

// Where a declared runner is declared: the file and the path of the field in it.
const (
	RunnerFromPipeline = "pipeline"
	RunnerFromManifest = "manifest"
)

// DeclaredRunner is a machine the project names: Label alone, and where it is named (File relative to the project, Key the
// path of the field, written "field" on the wire since "key" is a word the refusal of credentials keeps out of a manifest).
type DeclaredRunner struct {
	Label string `json:"label"`
	From  string `json:"from"`
	File  string `json:"file"`
	Key   string `json:"field"`
}

type sfMachinesManifest struct {
	Ci *struct {
		Resources *struct {
			Machines []struct {
				Label string `json:"label"`
			} `json:"machines"`
		} `json:"resources"`
	} `json:"ci"`
}

// SaaSFoundryMachines are the labels of the machines the project's .saasfoundry.json lends to its CI
// (ci.resources.machines[].label), in its order. A label SaaSFoundryAI itself would refuse reads as none, as it does there.
// MoltenTerm only reads this file and never writes it.
func SaaSFoundryMachines(dir string) []DeclaredRunner {
	var manifest sfMachinesManifest
	found, err := readJsonFile(filepath.Join(dir, ProjectSaaSFoundryFile), &manifest)
	if !found || err != nil || manifest.Ci == nil || manifest.Ci.Resources == nil {
		return nil
	}
	var rtn []DeclaredRunner
	for i, machine := range manifest.Ci.Resources.Machines {
		if ValidRunnerLabel(machine.Label) != nil || slices.ContainsFunc(rtn, func(other DeclaredRunner) bool { return strings.EqualFold(other.Label, machine.Label) }) {
			continue
		}
		rtn = append(rtn, DeclaredRunner{Label: machine.Label, From: RunnerFromManifest, File: ProjectSaaSFoundryFile, Key: fmt.Sprintf("ci.resources.machines[%d].label", i)})
	}
	return rtn
}

// DeclaredRunners are the machines the project names, its pipeline's ci.runner first, then its manifest's: the one label
// the pipeline file holds, and the machines SaaSFoundryAI lends. A label that is invalid or named twice (whatever its case,
// GitHub's labels have none) is read once.
func DeclaredRunners(dir string, p *Pipeline) []DeclaredRunner {
	var rtn []DeclaredRunner
	if p != nil && p.Ci != nil && ValidRunnerLabel(p.Ci.Runner) == nil {
		rtn = append(rtn, DeclaredRunner{Label: p.Ci.Runner, From: RunnerFromPipeline, File: ProjectPipelineFile, Key: "ci.runner"})
	}
	for _, machine := range SaaSFoundryMachines(dir) {
		if !slices.ContainsFunc(rtn, func(other DeclaredRunner) bool { return strings.EqualFold(other.Label, machine.Label) }) {
			rtn = append(rtn, machine)
		}
	}
	return rtn
}

var credentialWords = []string{"token", "password", "passwd", "passphrase", "secret", "credential", "sshkey", "privatekey", "publickey", "apikey", "keyfile", "identityfile"}

var addressWords = []string{"host", "hostname", "address", "addr", "ip", "url", "uri", "ssh", "user", "username", "login", "port", "key", "auth", "pat", "domain", "endpoint", "server"}

// RefusedField says whether an unknown field of the pipeline file's ci block is an address or a credential: a project file
// is committed and read by every agent, so it never holds where a machine is or how to reach it. field is the field's path as
// the validator names it ("ci.host", "ci.jobs[0].token"). Anything else unknown stays a warning.
func RefusedField(field string) bool {
	if !strings.HasPrefix(field, "ci.") {
		return false
	}
	_, name := splitFieldPath(field)
	name = strings.ToLower(strings.NewReplacer("_", "", "-", "").Replace(name))
	if slices.Contains(addressWords, name) {
		return true
	}
	return slices.ContainsFunc(credentialWords, func(word string) bool { return strings.Contains(name, word) })
}

// WorkflowJob is one job of a workflow file, as far as where it runs.
type WorkflowJob struct {
	// Key is the job's id in the file, Name its `name:` when it has one.
	Key  string
	Name string
	// RunsOn are the labels `runs-on` names outright; Exprs the `${{ }}` expressions it holds; Matrix every value of the
	// job's strategy.matrix, which an expression may pick from.
	RunsOn []string
	Exprs  []string
	Matrix []string
	// If is the job's own condition, as written.
	If string
	// Uses is the reusable workflow the job calls (`uses: ./.github/workflows/test.yml`), "" for a job that runs steps.
	Uses string
	// Line is where the job starts in the file.
	Line int
}

// Label is what GitHub calls the job: its name, or else its key.
func (j WorkflowJob) Label() string {
	if j.Name != "" {
		return j.Name
	}
	return j.Key
}

// WorkflowRuns is a workflow file read for where its jobs run and what starts it.
type WorkflowRuns struct {
	Events []string
	Jobs   []WorkflowJob
}

// ParseWorkflowRuns reads a workflow file's jobs and triggers. A file that is not a workflow is an error.
func ParseWorkflowRuns(data []byte) (WorkflowRuns, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return WorkflowRuns{}, err
	}
	if len(doc.Content) == 0 || doc.Content[0].Kind != yaml.MappingNode {
		return WorkflowRuns{}, fmt.Errorf("the file holds no mapping")
	}
	root := doc.Content[0]
	rtn := WorkflowRuns{Events: eventsOf(yamlMember(root, "on"))}
	jobs := yamlMember(root, "jobs")
	if jobs == nil || jobs.Kind != yaml.MappingNode {
		return rtn, nil
	}
	for i := 0; i+1 < len(jobs.Content); i += 2 {
		key, body := jobs.Content[i], jobs.Content[i+1]
		job := WorkflowJob{Key: key.Value, Line: key.Line}
		if name := yamlMember(body, "name"); name != nil && name.Kind == yaml.ScalarNode {
			job.Name = name.Value
		}
		if cond := yamlMember(body, "if"); cond != nil && cond.Kind == yaml.ScalarNode {
			job.If = strings.TrimSpace(cond.Value)
		}
		if uses := yamlMember(body, "uses"); uses != nil && uses.Kind == yaml.ScalarNode {
			job.Uses = strings.TrimSpace(uses.Value)
		}
		job.RunsOn, job.Exprs = runsOnOf(yamlMember(body, "runs-on"))
		if strategy := yamlMember(body, "strategy"); strategy != nil {
			job.Matrix = yamlScalars(yamlMember(strategy, "matrix"), nil)
		}
		rtn.Jobs = append(rtn.Jobs, job)
	}
	return rtn, nil
}

func yamlMember(node *yaml.Node, key string) *yaml.Node {
	if node == nil || node.Kind != yaml.MappingNode {
		return nil
	}
	for i := 0; i+1 < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			return node.Content[i+1]
		}
	}
	return nil
}

// yamlScalars are every scalar value under a node, in order.
func yamlScalars(node *yaml.Node, into []string) []string {
	if node == nil {
		return into
	}
	switch node.Kind {
	case yaml.ScalarNode:
		return append(into, node.Value)
	case yaml.SequenceNode:
		for _, item := range node.Content {
			into = yamlScalars(item, into)
		}
	case yaml.MappingNode:
		for i := 1; i < len(node.Content); i += 2 {
			into = yamlScalars(node.Content[i], into)
		}
	}
	return into
}

// eventsOf are the events a workflow's `on:` names: a word, a list of words, or a mapping keyed by them.
func eventsOf(node *yaml.Node) []string {
	if node == nil {
		return nil
	}
	switch node.Kind {
	case yaml.ScalarNode:
		return []string{node.Value}
	case yaml.SequenceNode:
		var rtn []string
		for _, item := range node.Content {
			if item.Kind == yaml.ScalarNode {
				rtn = append(rtn, item.Value)
			}
		}
		return rtn
	case yaml.MappingNode:
		var rtn []string
		for i := 0; i+1 < len(node.Content); i += 2 {
			rtn = append(rtn, node.Content[i].Value)
		}
		return rtn
	}
	return nil
}

// runsOnOf reads `runs-on`: a label, a list of them, or a mapping with `labels` (and `group`, which names no label).
func runsOnOf(node *yaml.Node) ([]string, []string) {
	var labels, exprs []string
	var add func(node *yaml.Node)
	add = func(node *yaml.Node) {
		if node == nil {
			return
		}
		switch node.Kind {
		case yaml.ScalarNode:
			if strings.Contains(node.Value, "${{") {
				exprs = append(exprs, node.Value)
				return
			}
			labels = append(labels, node.Value)
		case yaml.SequenceNode:
			for _, item := range node.Content {
				add(item)
			}
		case yaml.MappingNode:
			add(yamlMember(node, "labels"))
		}
	}
	add(node)
	return labels, exprs
}

// RunsOnLabel tells whether the job runs on a runner that carries the label (GitHub's labels have no case). A label named
// outright counts, and so does one an expression can pick: its text names the label, or it reads the job's matrix, whose
// values do. An expression that names it nowhere says nothing, so the job is read as not using it.
func (j WorkflowJob) RunsOnLabel(label string) bool {
	if slices.ContainsFunc(j.RunsOn, func(on string) bool { return strings.EqualFold(on, label) }) {
		return true
	}
	mention := regexp.MustCompile(`(?i)(^|[^A-Za-z0-9_.-])` + regexp.QuoteMeta(label) + `($|[^A-Za-z0-9_.-])`)
	for _, expr := range j.Exprs {
		if mention.MatchString(expr) {
			return true
		}
		if strings.Contains(expr, "matrix.") && slices.ContainsFunc(j.Matrix, func(value string) bool { return strings.EqualFold(value, label) }) {
			return true
		}
	}
	return false
}

// A job's own condition keeps your own workflows from sending a fork's pull request to the machine in two ways only: it
// compares the pull request's head repository with the repository the workflow runs in (a fork's head is another
// repository), or it lets pushes through and nothing else. Every other condition is read as not guarding, a look-alike
// included: `github.repository == 'acme/app'` is true on a fork's pull request too, since github.repository is the base
// repository there, and a `!=` on the head repository, or on the event name, lets exactly the runs it should keep out.
//
// That is a second line and never a security boundary: on a `pull_request` event GitHub runs the workflow file of the pull
// request's own merge commit, so a fork can delete the condition, or add `runs-on` to any workflow, and its code runs on the
// machine all the same. What keeps a fork out of a self-hosted runner is no such runner on a public repository, or GitHub's
// "Require approval for all outside collaborators" setting; the warnings that follow say so.
var (
	forkGuardAtoms = []*regexp.Regexp{
		regexp.MustCompile(`^github\.event\.pull_request\.head\.repo\.full_name\s*==\s*github\.repository$`),
		regexp.MustCompile(`^github\.repository\s*==\s*github\.event\.pull_request\.head\.repo\.full_name$`),
		regexp.MustCompile(`^github\.event_name\s*==\s*['"]push['"]$`),
		regexp.MustCompile(`^['"]push['"]\s*==\s*github\.event_name$`),
	}
	forkEvents = []string{"pull_request", "pull_request_target"}
)

// GuardsForks tells whether the job's condition keeps a pull request from a fork off it.
func (j WorkflowJob) GuardsForks() bool {
	expr := strings.TrimSpace(j.If)
	if strings.HasPrefix(expr, "${{") && strings.HasSuffix(expr, "}}") {
		expr = expr[3 : len(expr)-2]
	}
	return conditionGuardsForks(expr)
}

// conditionGuardsForks reads a condition as a boolean expression, cautiously: an `||` guards when each of its sides does, an
// `&&` when one of its sides does, and a lone comparison when it is one of forkGuardAtoms. Anything it does not read, `!`, a
// function, a context it does not know, does not guard.
func conditionGuardsForks(expr string) bool {
	expr = trimOuterParens(strings.TrimSpace(expr))
	if expr == "" || strings.Contains(expr, "${{") || strings.Contains(expr, "}}") {
		return false
	}
	if parts := splitOutsideParens(expr, "||"); len(parts) > 1 {
		return !slices.ContainsFunc(parts, func(part string) bool { return !conditionGuardsForks(part) })
	}
	if parts := splitOutsideParens(expr, "&&"); len(parts) > 1 {
		return slices.ContainsFunc(parts, conditionGuardsForks)
	}
	return slices.ContainsFunc(forkGuardAtoms, func(atom *regexp.Regexp) bool { return atom.MatchString(expr) })
}

// splitOutsideParens splits an expression at each op that is neither between parentheses nor inside a string.
func splitOutsideParens(expr string, op string) []string {
	var parts []string
	depth, start := 0, 0
	var quote byte
	for i := 0; i < len(expr); i++ {
		ch := expr[i]
		switch {
		case quote != 0:
			if ch == quote {
				quote = 0
			}
		case ch == '\'' || ch == '"':
			quote = ch
		case ch == '(':
			depth++
		case ch == ')':
			depth--
		case depth == 0 && strings.HasPrefix(expr[i:], op):
			parts = append(parts, expr[start:i])
			start = i + len(op)
			i += len(op) - 1
		}
	}
	return append(parts, expr[start:])
}

// trimOuterParens removes the parentheses that wrap a whole expression, "(a && b)" but not "(a) && (b)".
func trimOuterParens(expr string) string {
	for strings.HasPrefix(expr, "(") && strings.HasSuffix(expr, ")") && wrapsWhole(expr) {
		expr = strings.TrimSpace(expr[1 : len(expr)-1])
	}
	return expr
}

// wrapsWhole: the opening parenthesis of the expression closes at its last character.
func wrapsWhole(expr string) bool {
	depth := 0
	var quote byte
	for i := 0; i < len(expr); i++ {
		ch := expr[i]
		switch {
		case quote != 0:
			if ch == quote {
				quote = 0
			}
		case ch == '\'' || ch == '"':
			quote = ch
		case ch == '(':
			depth++
		case ch == ')':
			depth--
			if depth == 0 {
				return i == len(expr)-1
			}
		}
	}
	return false
}

// StartsOnPullRequest: the workflow can start on a pull request, whose head may be a fork's.
func (w WorkflowRuns) StartsOnPullRequest() bool {
	return slices.ContainsFunc(w.Events, func(event string) bool { return slices.Contains(forkEvents, event) })
}

// JobsNamed are the jobs GitHub shows under a name ("Backend", "Test (ubuntu)"): a job's label, with the values a matrix
// or a reusable workflow adds.
func (w WorkflowRuns) JobsNamed(name string) []WorkflowJob {
	var rtn []WorkflowJob
	for _, job := range w.Jobs {
		if workflowJobMatches(job.Label(), name) {
			rtn = append(rtn, job)
		}
	}
	return rtn
}

// forkProtection is what keeps a fork's pull request off a self-hosted runner: the validator's warning and the Remote CI block
// name it, since no condition in a workflow does.
const forkProtection = "use no self-hosted runner on a public repository (GitHub's own advice), or set \"Require approval for all outside collaborators\" " +
	"for fork pull request workflows (Settings > Actions > General) and read what a pull request changes in .github/workflows before you approve it"

// RunnerUse is a job of the repository's workflows that runs on a runner label.
type RunnerUse struct {
	// File is the workflow file, relative to the repository (".github/workflows/ci.yml").
	File string
	Key  string
	Name string
	Line int
	// OnPullRequest: the job can start on a pull request, by its own workflow's events or through a workflow that calls it.
	// Guarded: every way a pull request reaches it is kept off by a condition (the job's own, or the calling job's), which
	// keeps your own workflows from sending a fork there and is no security boundary: a fork's pull request runs its own
	// copy of the workflow file. Via is the calling job ("ci.yml › call-tests") when a reusable workflow's job is reached
	// by a pull request through it, an unguarded way first.
	OnPullRequest bool
	Guarded       bool
	Via           string
}

// maxCallerDepth is how many reusable workflows deep a pull request is followed to the job it reaches (GitHub allows four).
const maxCallerDepth = 5

// forkReach is how a pull request reaches a workflow: at all, and through a path no condition guards.
type forkReach struct {
	onPullRequest bool
	exposed       bool
	via           string
}

func (r *forkReach) add(other forkReach) {
	switch {
	case !r.exposed && other.exposed:
		r.exposed, r.via = true, other.via
	case !r.onPullRequest && other.onPullRequest:
		r.via = other.via
	}
	r.onPullRequest = r.onPullRequest || other.onPullRequest
}

// calledWorkflowFile is the workflow file of this repository that a job's `uses:` calls: `./.github/workflows/x.yml`, or
// `owner/repo/.github/workflows/x.yml@ref` when owner/repo is this repository (repo, "" when it is not known: then only the
// local form is read). A call to another repository's workflow is no file of this one, so it gives "".
func calledWorkflowFile(uses string, repo string) string {
	uses = strings.TrimSpace(uses)
	at := strings.LastIndex(uses, "@")
	if at < 0 {
		return strings.TrimPrefix(uses, "./")
	}
	parts := strings.SplitN(uses[:at], "/", 3)
	if repo == "" || len(parts) != 3 || !strings.EqualFold(parts[0]+"/"+parts[1], repo) {
		return ""
	}
	return parts[2]
}

// ownerRepoOf reads "owner/repo" from a repository named as gh and GitHub's URLs do, with or without a host in front of it.
func ownerRepoOf(repo string) string {
	parts := strings.Split(strings.Trim(strings.TrimSpace(repo), "/"), "/")
	if len(parts) < 2 {
		return ""
	}
	return parts[len(parts)-2] + "/" + strings.TrimSuffix(parts[len(parts)-1], ".git")
}

var originGithubRe = regexp.MustCompile(`^(?:https://|ssh://git@|git@)[^/:]*github[^/:]*[/:]([A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+?)(?:\.git)?/?$`)

// originRepository is "owner/repo" of the GitHub repository origin points to, "" when git cannot say or origin is not on GitHub.
func originRepository(root string) string {
	out, ok := ExecGitQuery(root)("config", "--get", "remote.origin.url")
	if !ok {
		return ""
	}
	match := originGithubRe.FindStringSubmatch(out)
	if match == nil {
		return ""
	}
	return match[1]
}

// reachedByPullRequest follows how a pull request reaches the jobs of a workflow file: by its own events, and, for a reusable
// workflow (`on: workflow_call`), through each job of the repository's workflows that calls it (`uses: ./<file>`, or the
// same file named with this repository's owner/repo and a ref), since the events that start the caller start it. guarded: a
// condition on the way (the job's own, a calling job's) keeps your own workflows from sending forks there.
func reachedByPullRequest(workflows map[string]WorkflowRuns, order []string, repo string, file string, guarded bool, via string, depth int, visiting map[string]bool) forkReach {
	var rtn forkReach
	workflow := workflows[file]
	if workflow.StartsOnPullRequest() {
		rtn.onPullRequest = true
		rtn.exposed = !guarded
		rtn.via = via
	}
	if depth >= maxCallerDepth || visiting[file] || !slices.Contains(workflow.Events, "workflow_call") {
		return rtn
	}
	visiting[file] = true
	defer delete(visiting, file)
	for _, callerFile := range order {
		for _, job := range workflows[callerFile].Jobs {
			if calledWorkflowFile(job.Uses, repo) != file {
				continue
			}
			caller := callerFile + " › " + job.Label()
			rtn.add(reachedByPullRequest(workflows, order, repo, callerFile, guarded || job.GuardsForks(), caller, depth+1, visiting))
		}
	}
	return rtn
}

// RunnerScan is where a label is used among the repository's workflow files.
type RunnerScan struct {
	Uses []RunnerUse
	// Files are the workflow files read, Unreadable the ones that were not (too large, not YAML, not a workflow).
	Files      []string
	Unreadable []string
}

// ScanRunnerUse reads the workflow files of the repository at root and lists the jobs that run on the label. A call to a
// reusable workflow written with this repository's own name is followed too, the name being read from origin.
func ScanRunnerUse(root string, label string) RunnerScan {
	return ScanRunnerUseIn(root, label, originRepository(root))
}

// ScanRunnerUseIn is ScanRunnerUse for a repository whose "owner/repo" is known ("" when it is not): a reusable workflow
// called as `owner/repo/.github/workflows/x.yml@ref` is one of its files when owner/repo is repo.
func ScanRunnerUseIn(root string, label string, repo string) RunnerScan {
	repo = ownerRepoOf(repo)
	var rtn RunnerScan
	entries, err := os.ReadDir(filepath.Join(root, filepath.FromSlash(workflowsFolder)))
	if err != nil {
		return rtn
	}
	workflows := map[string]WorkflowRuns{}
	for _, entry := range entries {
		ext := strings.ToLower(path.Ext(entry.Name()))
		if entry.IsDir() || (ext != ".yml" && ext != ".yaml") || len(rtn.Files) >= maxWorkflowFiles {
			continue
		}
		file := workflowsFolder + "/" + entry.Name()
		rtn.Files = append(rtn.Files, file)
		full := filepath.Join(root, filepath.FromSlash(file))
		info, err := os.Stat(full)
		if err != nil || info.Size() > maxWorkflowBytes {
			rtn.Unreadable = append(rtn.Unreadable, file)
			continue
		}
		data, err := os.ReadFile(full)
		if err != nil {
			rtn.Unreadable = append(rtn.Unreadable, file)
			continue
		}
		workflow, err := ParseWorkflowRuns(data)
		if err != nil {
			rtn.Unreadable = append(rtn.Unreadable, file)
			continue
		}
		workflows[file] = workflow
	}
	for _, file := range rtn.Files {
		for _, job := range workflows[file].Jobs {
			if !job.RunsOnLabel(label) {
				continue
			}
			reach := reachedByPullRequest(workflows, rtn.Files, repo, file, job.GuardsForks(), "", 0, map[string]bool{})
			rtn.Uses = append(rtn.Uses, RunnerUse{File: file, Key: job.Key, Name: job.Label(), Line: job.Line,
				OnPullRequest: reach.onPullRequest, Guarded: reach.onPullRequest && !reach.exposed, Via: reach.via})
		}
	}
	return rtn
}

// checkRunner is what `molten project validate` says of ci.runner: the label's shape is an error, since the file alone
// contradicts it; that the repository's workflows run on it is a warning, since it depends on the checkout and a workflow
// not merged yet must not stop the whole local CI.
func (c *pipelineChecker) checkRunner(label string) {
	if label == "" {
		return
	}
	if err := ValidRunnerLabel(label); err != nil {
		c.errorf("ci.runner: %v", err)
		return
	}
	root := FindGitRoot(c.dir)
	if root == "" {
		root = c.dir
	}
	scan := ScanRunnerUse(root, label)
	if len(scan.Uses) == 0 {
		c.warnf("ci.runner: no workflow of this repository runs on %q (runs-on): its remote jobs still run on GitHub's runners (see molten docs: ci-runner.md)", label)
		return
	}
	for _, use := range scan.Uses {
		if !use.OnPullRequest {
			continue
		}
		started := "starts on a pull request"
		if use.Via != "" {
			started = "is reached from " + use.Via + ", which starts on a pull request"
		}
		if use.Guarded {
			c.warnf("ci.runner: %s job %q runs on %q and %s, kept off forks by a condition that is only a second line: on a public repository "+
				"a pull request from a fork runs its own copy of the workflow file, which can drop the condition, so its code would run on that machine all the same; "+
				"%s (see molten docs: ci-runner.md)", use.File, use.Name, label, started, forkProtection)
			continue
		}
		c.warnf("ci.runner: %s job %q runs on %q and %s: on a public repository a pull request from a fork would run its code on that machine; "+
			"%s. A condition on the job (`if: github.event.pull_request.head.repo.full_name == github.repository`) only keeps your own workflows from sending a fork there by mistake: "+
			"the pull request carries its own copy of the workflow file, which can drop it (see molten docs: ci-runner.md)", use.File, use.Name, label, started, forkProtection)
	}
}
