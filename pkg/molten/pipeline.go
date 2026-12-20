// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package molten

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"reflect"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"

	"github.com/wavetermdev/waveterm/pkg/molten/secfix"
	"github.com/wavetermdev/waveterm/pkg/molten/versions"
)

// A project's pipeline (FR-MC-008, DS-MC-002): `.molten/project.json`, written by the user's coding agent following
// the mt-pipeline guide. It declares the commands Mission Control may run; Moltenterm runs them only through the
// trust rule, and asks before every release step. Validating it runs nothing.

const PipelineSchema = 1

// must match pkg/molten/agentdocs/pipeline-format.md
var PipelineVariables = []string{"{version}", "{tag}", "{branch}"}

// The bounds of a job's remotejobs (#2980), and their form: the workflow file the job is declared in, then its name.
const (
	MaxRemoteJobs    = 20
	MaxRemoteJobName = 200
)

var remoteJobRe = regexp.MustCompile(`^(\.github/workflows/[A-Za-z0-9._-]+\.ya?ml) / (\S.*)$`)

// Where a job of the local CI runs (FR-MC-050, DS-MC-033): here only, on the remote CI whether or not this computer is
// loaded, or on the remote CI while this computer is loaded.
const (
	PipelinePlacementLocal  = "local"
	PipelinePlacementRemote = "remote"
	PipelinePlacementLoaded = "loaded"
)

var PipelinePlacements = []string{PipelinePlacementLocal, PipelinePlacementRemote, PipelinePlacementLoaded}

type PipelineBranches struct {
	Trunk   string `json:"trunk,omitempty"`
	Release string `json:"release,omitempty"`
}

type PipelineVersions struct {
	TagPrefix string `json:"tagprefix,omitempty"`
	Notes     string `json:"notes,omitempty"`
	// The first public release's number (X.Y.Z): proposed for it, and tags below its first candidate are not releases.
	FirstPublic string `json:"firstpublic,omitempty"`
	// How the next release candidates are numbered (#1155): "numeric" (X.Y.Z-N, the default) or "rcdot" (X.Y.Z-rc.N).
	// Both forms are always read as the project's releases.
	RcFormat string `json:"rcformat,omitempty"`
	// The files that carry the version; the first one holds the project's current version (FR-REL-001).
	Files []versions.VersionFile `json:"files,omitempty"`
	// The coding agent CLI that writes the public notes from the release's facts (FR-REL-003), as argv: the prompt goes
	// to its standard input and the notes come back on its standard output. Empty: the notes are the commit subjects.
	NotesAgent []string `json:"notesagent,omitempty"`
	// The languages of the public notes besides the reference one, English (#2834): each has its own file beside the
	// reference, named like it with the language before its extension (releases/v1.2.0.fr.md). The cut refuses a
	// release whose notes miss one of them or leave it as a draft.
	NoteLanguages []string `json:"notelanguages,omitempty"`
	// Files a release may change beside the version files and the notes, such as changelogs edited by hand before the cut
	// (FR-MC-037): the cut commits them with the release.
	Changelogs []string `json:"changelogs,omitempty"`
	// The project's formatter for the files a release writes (#1095), e.g. "npx prettier --write": the files are appended
	// as arguments. Empty: detected (prettier), else none.
	Format string `json:"format,omitempty"`
	// Lines the release setup found as version labels and the developer dismissed as not one (#1791): never offered
	// again, so a false positive does not keep the setup update offered.
	NotLabels []PipelineNotLabel `json:"notlabels,omitempty"`
}

// A dismissed version label: its file and its line as it reads (trimmed), not its number, which moves.
type PipelineNotLabel struct {
	Path string `json:"path"`
	Text string `json:"text"`
}

// A command Moltenterm may run in the project: in `cwd` (relative to the project, default its root), with `env` added.
type PipelineCommand struct {
	Run string            `json:"run,omitempty"`
	Cwd string            `json:"cwd,omitempty"`
	Env map[string]string `json:"env,omitempty"`
}

type PipelineJob struct {
	Name  string `json:"name"`
	Title string `json:"title,omitempty"`
	// Jobs of different lanes run side by side; jobs of one lane run in order.
	Lane string `json:"lane,omitempty"`
	// What the job checks, in one sentence: the CI/CD panel's Jobs tab shows it (#637).
	Description string `json:"description,omitempty"`
	// The jobs of the project's remote CI that run this job's commands (FR-MC-049, FR-MC-050), each pinned by its workflow
	// file and its name (".github/workflows/ci.yml / Backend"): when this computer is loaded and the project lets its local
	// CI overflow, their result on the same commit stands for this job. A job without them always runs here, since nothing
	// else runs its commands.
	RemoteJobs []string `json:"remotejobs,omitempty"`
	// Where the job runs (FR-MC-050): "local", "remote" (on its remote jobs, whether or not this computer is loaded) or
	// "loaded" (on them while this computer is loaded). Left out, the project's default applies: ci.overflow in a
	// SaaSFoundryAI project, the repository's visibility elsewhere. The default is resolved when a run starts and never
	// written in the file.
	Placement string `json:"placement,omitempty"`
	// The job needs this computer (the gold, a check the remote CI cannot run): it runs here whatever its placement or the
	// default says, and says so.
	NeedsComputer bool `json:"needscomputer,omitempty"`
	PipelineCommand
}

// MovesRemote: the job's own placement sends it to the remote CI.
func (j PipelineJob) MovesRemote() bool {
	return j.Placement == PipelinePlacementRemote || j.Placement == PipelinePlacementLoaded
}

type PipelineCi struct {
	Jobs []PipelineJob `json:"jobs"`
	// Run once in the CI worktree before the jobs (e.g. installing dependencies).
	Prepare *PipelineCommand `json:"prepare,omitempty"`
	// "github": each job's verdict is published as the commit status local-<job>.
	Statuses string `json:"statuses,omitempty"`
	// The project's dependency or security scan among its GitHub checks (FR-REV-036): what Moltenterm reads when it
	// fails on a pull request. Declaring it needs no local job.
	Security *secfix.Declaration `json:"security,omitempty"`
	// The label of a machine of the project's own that runs its remote CI (#2982, FR-MC-051): a self-hosted runner of the
	// repository, registered on that machine, that the workflows ask for with `runs-on`. The label only: never an address, a
	// user, a key or a token (RefusedField). In a SaaSFoundryAI project the machines are the manifest's.
	Runner string `json:"runner,omitempty"`
}

const PipelineCiStatusesGithub = "github"

// A phase a build announces with "▶ phase: <id>": the Project tab shows them all from the start, with their text.
type PipelinePhase struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	Text  string `json:"text,omitempty"`
}

const (
	PipelineBuildKindGold = "gold"
	PipelineBuildKindRc   = "rc"
	PipelineBuildVerifyCi = "ci"
	// The local CI always verifies, even when GitHub already verified the same commit in full (#2277).
	PipelineBuildVerifyCiLocal = "ci-local"
	PipelineVerifyPhase        = "verify"
)

// VerifiesWithCi tells whether a build waits for a green CI before it is built: "ci" reuses a green GitHub run of the
// same commit and runs the local CI otherwise, "ci-local" always runs the local CI (#2277).
func (b PipelineBuild) VerifiesWithCi() bool {
	return b.Verify == PipelineBuildVerifyCi || b.Verify == PipelineBuildVerifyCiLocal
}

// must match the release phases in frontend/moltenterm-shell/mission and pipeline-format.md
var PipelineReleasePhases = []string{"prepare", "cut", "build", "publish", "back"}

const PipelineReleasePhasePrepare = "prepare"

type PipelineBuild struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	// Where the build leaves its result (a file or a folder, `~` allowed).
	Artifact    string `json:"artifact,omitempty"`
	Kind        string `json:"kind,omitempty"`
	Description string `json:"description,omitempty"`
	// The delivered build's manifest (`~` allowed); by default manifest.json beside the artifact.
	Manifest string          `json:"manifest,omitempty"`
	Phases   []PipelinePhase `json:"phases,omitempty"`
	// "ci": the local CI runs on the build's commit first, and the build stops unless it is green.
	Verify string `json:"verify,omitempty"`
	// Run in the build's worktree before the command (e.g. installing dependencies).
	Prepare *PipelineCommand `json:"prepare,omitempty"`
	PipelineCommand
}

type PipelineStep struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	// A release step's phase (FR-MC-015): the steps of the "prepare" phase run as soon as a release starts; every
	// later one waits for the user's click in the Project tab. See ReleaseStepPhase for a step that declares none.
	Phase string `json:"phase,omitempty"`
	// Said before the step runs, and confirmed, when it cannot be taken back (e.g. the cut that pushes the tag).
	Confirm string `json:"confirm,omitempty"`
	// The step rewrites the public notes: offered beside them, not run in order.
	Notes bool `json:"notes,omitempty"`
	// A manual step (FR-MC-037): what the developer does by hand, shown in place of a command; the release waits until
	// they confirm it is done, and nothing runs. It has no `run`.
	Manual string `json:"manual,omitempty"`
	// What proves a manual step done (#1095), checked before it is recorded: a file of the project holding a text.
	Check *PipelineStepCheck `json:"check,omitempty"`
	PipelineCommand
}

// A manual step's proof (#1095): `path` (a file of the project, read in the release worktree) holds `contains`, both
// with {tag} and {version} expanded, e.g. {"path": "CHANGELOG.md", "contains": "## [{version}]"}.
type PipelineStepCheck struct {
	Path     string `json:"path"`
	Contains string `json:"contains"`
}

// IsManual tells whether the step is done by hand rather than run.
func (s PipelineStep) IsManual() bool {
	return strings.TrimSpace(s.Manual) != ""
}

// A check the release runs before it creates or pushes a tag (#2365), in the release worktree, on the tree that will be
// tagged. It is a command with an exit code: 0 passes, anything else, or a command that cannot run, refuses the release.
type PipelineCheck struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	Run   string `json:"run"`
	// Relative to the release worktree, default its root.
	Cwd string `json:"cwd,omitempty"`
	// What the developer does when the check fails, said with the failure.
	Fix string `json:"fix,omitempty"`
}

type PipelineRelease struct {
	// The checks `molten release finalize`, `tag` and `tag --rc-branch` run before they create a tag, so that a release
	// the later workflows would refuse never reaches origin.
	Preflight []PipelineCheck `json:"preflight,omitempty"`
	Rc        []PipelineStep  `json:"rc,omitempty"`
	Public    []PipelineStep  `json:"public,omitempty"`
}

// An adapter step (FR-MC-007): a project-specific action shown in a panel section.
type PipelineAdapterStep struct {
	Id      string `json:"id"`
	Title   string `json:"title"`
	Section string `json:"section"`
	// What the step does, in one sentence the panel shows under its title (#2756).
	Description string `json:"description,omitempty"`
	// The environment a cd step deploys to (#559): the Project header offers it as "Deploy to <environment>".
	Environment string `json:"environment,omitempty"`
	// The deploy asks first even when its environment is not named like production.
	Confirm bool `json:"confirm,omitempty"`
	PipelineCommand
}

// A set of files another member of the project's group writes and this project reads (FR-MC-029, DS-MC-016). It is
// declared by the dependent and resolves within its group only: whether `project` names a member is known at run
// time, from the workspace links, so validating the file never checks it.
type PipelineDependency struct {
	// The source's pipeline name.
	Project string `json:"project"`
	// Globs relative to the source's root: the files this project reads.
	Paths []string `json:"paths"`
	// The source's branch to watch; default the source's trunk.
	Branch string `json:"branch,omitempty"`
	// The command that brings this project up to date, run in its root like every declared command.
	Sync string `json:"sync,omitempty"`
	// Globs relative to this project's root: the files the sync writes, whose last commit tells when it last ran.
	Output []string `json:"output"`
}

type Pipeline struct {
	Schema int    `json:"schema"`
	Name   string `json:"name"`
	// The product the project belongs to (FR-MC-026): the linked projects declaring the same name form one group.
	Group     string               `json:"group,omitempty"`
	DependsOn []PipelineDependency `json:"dependson,omitempty"`
	// The project's own icon, relative to the project folder; offered before any guessed image (#189).
	Icon string `json:"icon,omitempty"`
	// Where the pipeline setup writes the technical documentation, relative to the project and outside any docs site
	// (#1226); empty: DefaultTechDocPath.
	TechDoc  string                `json:"techdoc,omitempty"`
	Branches *PipelineBranches     `json:"branches,omitempty"`
	Versions *PipelineVersions     `json:"versions,omitempty"`
	Ci       *PipelineCi           `json:"ci,omitempty"`
	Builds   []PipelineBuild       `json:"builds,omitempty"`
	Release  *PipelineRelease      `json:"release,omitempty"`
	Steps    []PipelineAdapterStep `json:"steps,omitempty"`
	// How the Reviews view serves a version of the project on this computer (FR-REV-031): proposed, never run, until
	// the developer confirms it in the launch recipe dialog.
	Launch *PipelineLaunch `json:"launch,omitempty"`
}

const (
	PipelineLaunchWhereMain     = "main"
	PipelineLaunchWhereWorktree = "worktree"

	// What a launched version is (#2631): a web page, opened in a MoltenTerm browser panel, or an app, started as a
	// temporary instance with a throw-away data folder.
	PipelineLaunchKindWeb = "web"
	PipelineLaunchKindApp = "app"
)

type PipelineLaunchStep struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	PipelineCommand
}

type PipelineLaunchServer struct {
	Id    string `json:"id"`
	Title string `json:"title,omitempty"`
	// Ready once a connection to this local port is accepted; 0: started is ready.
	Port int `json:"port,omitempty"`
	PipelineCommand
}

type PipelineLaunch struct {
	// "web" or "app" (PipelineLaunchKind…); declared alone, it tells what the version is and the servers are detected.
	Kind string `json:"kind,omitempty"`
	// "main" (default): the main checkout, detached at the version's head; "worktree": the branch's worktree when it has one.
	Where   string                 `json:"where,omitempty"`
	Prepare []PipelineLaunchStep   `json:"prepare,omitempty"`
	Servers []PipelineLaunchServer `json:"servers,omitempty"`
	// The page opened in a browser panel once every server is ready; a web launch only.
	Url string `json:"url,omitempty"`
}

// must match the sections in frontend/moltenterm-shell/mission and pipeline-format.md
var PipelineSections = []string{"timeline", "cilocal", "ciremote", "cd"}

const PipelineSectionCd = "cd"

type PipelineReport struct {
	Path     string   `json:"path"`
	Present  bool     `json:"present"`
	Valid    bool     `json:"valid"`
	Errors   []string `json:"errors"`
	Warnings []string `json:"warnings"`
	// The fields this build does not know, by their path (e.g. "release.preflight"): ignored, each with a warning, so a
	// file written for a newer MoltenTerm keeps working in an older one (#2370). Strict refuses them.
	Unknown  []string  `json:"unknown,omitempty"`
	Pipeline *Pipeline `json:"pipeline,omitempty"`
}

// Strict refuses the unknown fields instead of ignoring them: for the files MoltenTerm writes itself (the pipeline
// setup) and for `molten project validate --strict`, where a typo must not pass as a newer field.
func (r PipelineReport) Strict() PipelineReport {
	if len(r.Unknown) == 0 {
		return r
	}
	ignored := map[string]bool{}
	errors := slices.Clone(r.Errors)
	for _, field := range r.Unknown {
		ignored[unknownFieldWarning(field)] = true
		errors = append(errors, unknownFieldRefusal(field))
	}
	warnings := []string{}
	for _, w := range r.Warnings {
		if !ignored[w] {
			warnings = append(warnings, w)
		}
	}
	r.Errors = errors
	r.Warnings = warnings
	r.Valid = false
	return r
}

var pipelineIdRegex = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]*$`)
var tagPrefixRegex = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9._/-]*$`)

// A language of the public notes: its lowercase code, "fr" or "pt-br". It becomes part of a file name.
var NotesLanguageRegex = regexp.MustCompile(`^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$`)

// The language of the notes file versions.notes names, which the other languages translate (#2834).
const NotesReferenceLanguage = "en"

// NotesLanguagePath is the notes file of a language beside the reference file: the same name with the language before
// its extension (releases/v1.2.0.md, releases/v1.2.0.fr.md). The reference language keeps the file as it is.
func NotesLanguagePath(referencePath string, language string) string {
	if language == "" || language == NotesReferenceLanguage {
		return referencePath
	}
	ext := filepath.Ext(referencePath)
	return strings.TrimSuffix(referencePath, ext) + "." + language + ext
}

var pipelineVariableRegex = regexp.MustCompile(`\{[a-z]+\}`)

var dependencyBranchRegex = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/-]*$`)

type pipelineChecker struct {
	dir    string
	report *PipelineReport
	// The file holds a `group` key, even an empty one: `"group": ""` is refused, not read as no group.
	groupSet bool
	// The repository's workflows, read once when a job names remote jobs (FR-MC-050).
	workflows *workflowIndex
}

func (c *pipelineChecker) errorf(format string, args ...any) {
	c.report.Errors = append(c.report.Errors, fmt.Sprintf(format, args...))
}

func (c *pipelineChecker) warnf(format string, args ...any) {
	c.report.Warnings = append(c.report.Warnings, fmt.Sprintf(format, args...))
}

func (c *pipelineChecker) checkId(where string, id string, seen map[string]bool) {
	if !pipelineIdRegex.MatchString(id) {
		c.errorf("%s: id %q must be lowercase letters, digits, '.', '_' or '-'", where, id)
		return
	}
	if seen[id] {
		c.errorf("%s: id %q is used twice", where, id)
	}
	seen[id] = true
}

// insideProject tells whether a relative path stays in the project folder.
func insideProject(dir string, rel string) bool {
	if filepath.IsAbs(rel) {
		return false
	}
	full := filepath.Clean(filepath.Join(dir, rel))
	return full == filepath.Clean(dir) || strings.HasPrefix(full, filepath.Clean(dir)+string(filepath.Separator))
}

var scriptInterpreters = map[string]bool{
	"sh": true, "bash": true, "zsh": true, "node": true, "bun": true, "deno": true, "python": true, "python3": true,
	"ruby": true, "perl": true, "tsx": true,
}

// The script a command starts, when it names a file of the project: the program itself (`./scripts/x.sh`, after any
// VAR=value), or the script an interpreter runs (`bun scripts/x.mjs`). Arguments such as `./cmd/...` are not files.
func referencedScript(run string) string {
	fields := strings.Fields(run)
	i := 0
	for i < len(fields) && strings.Contains(fields[i], "=") && !strings.HasPrefix(fields[i], "-") {
		i++
	}
	if i >= len(fields) {
		return ""
	}
	candidate := fields[i]
	if scriptInterpreters[candidate] && i+1 < len(fields) {
		candidate = fields[i+1]
	}
	if strings.ContainsAny(candidate, "{}$`'\"|&;<>=*") || strings.HasPrefix(candidate, "-") {
		return ""
	}
	if strings.HasPrefix(candidate, "./") || strings.HasPrefix(candidate, "scripts/") {
		return candidate
	}
	return ""
}

// checkRemoteJobs: each name pins one remote job by its workflow file and its name ("<workflow path> / <job>", #2980), is
// said once, and stays short and printable: it is shown in the trust dialog and in the statuses.
func (c *pipelineChecker) checkRemoteJobs(where string, names []string) {
	if len(names) > MaxRemoteJobs {
		c.errorf("%s: remotejobs names %d jobs, at most %d", where, len(names), MaxRemoteJobs)
		return
	}
	seen := map[string]bool{}
	for _, name := range names {
		switch {
		case strings.TrimSpace(name) == "":
			c.errorf("%s: remotejobs holds an empty name", where)
		case len(name) > MaxRemoteJobName:
			c.errorf("%s: remotejobs holds a name longer than %d characters", where, MaxRemoteJobName)
		case strings.IndexFunc(name, unicode.IsControl) >= 0:
			c.errorf("%s: remotejobs holds a name with a control character", where)
		case strings.IndexFunc(name, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) >= 0:
			// A bidirectional override or an invisible joiner shows the trust dialog another job than the one matched.
			c.errorf("%s: remotejobs holds a name with an invisible format character", where)
		case !remoteJobRe.MatchString(name):
			c.errorf("%s: remotejobs %q is not \"<workflow file> / <job>\", for example \".github/workflows/ci.yml / Backend\"", where, name)
		case seen[name]:
			c.errorf("%s: remotejobs names %q twice", where, name)
		}
		seen[name] = true
	}
}

// SplitRemoteJob parts a remotejobs name into its workflow file and its job's name.
func SplitRemoteJob(name string) (string, string, bool) {
	m := remoteJobRe.FindStringSubmatch(name)
	if m == nil {
		return "", "", false
	}
	return m[1], m[2], true
}

func (c *pipelineChecker) checkCommand(where string, cmd PipelineCommand) {
	if strings.TrimSpace(cmd.Run) == "" {
		c.errorf("%s: run is empty", where)
		return
	}
	cwd := cmd.Cwd
	if cwd == "" {
		cwd = "."
	}
	if !insideProject(c.dir, cwd) {
		c.errorf("%s: cwd %q leaves the project", where, cmd.Cwd)
		return
	}
	if info, err := os.Stat(filepath.Join(c.dir, cwd)); err != nil || !info.IsDir() {
		c.errorf("%s: cwd %q is not a folder of the project", where, cmd.Cwd)
		return
	}
	for _, variable := range pipelineVariableRegex.FindAllString(cmd.Run, -1) {
		known := false
		for _, v := range PipelineVariables {
			known = known || v == variable
		}
		if !known {
			c.errorf("%s: unknown variable %s (known: %s)", where, variable, strings.Join(PipelineVariables, ", "))
		}
	}
	if script := referencedScript(cmd.Run); script != "" {
		if _, err := os.Stat(filepath.Join(c.dir, cwd, script)); err != nil {
			c.errorf("%s: %s does not exist", where, script)
		}
	}
	for name := range cmd.Env {
		if name == "" || strings.ContainsAny(name, "= ") {
			c.errorf("%s: env name %q is not valid", where, name)
		}
	}
}

func (c *pipelineChecker) checkPreflight(checks []PipelineCheck) {
	seen := map[string]bool{}
	for i, check := range checks {
		label := fmt.Sprintf("release.preflight[%d]", i)
		c.checkId(label, check.Id, seen)
		c.checkCommand(label+" ("+check.Id+")", PipelineCommand{Run: check.Run, Cwd: check.Cwd})
	}
}

func releasePhaseIndex(phase string) int {
	for i, known := range PipelineReleasePhases {
		if known == phase {
			return i
		}
	}
	return -1
}

// The release contract's traps (#230): each warning names what would otherwise be skipped, run out of the declared
// order, or run without the confirmation the user may expect.
func (c *pipelineChecker) checkSteps(where string, steps []PipelineStep) {
	seen := map[string]bool{}
	phased := false
	for _, step := range steps {
		phased = phased || (step.Phase != "" && !step.Notes)
	}
	phases := ReleaseStepPhase(steps)
	last, lastId := -1, ""
	confirmed := false
	for i, step := range steps {
		label := fmt.Sprintf("%s[%d]", where, i)
		c.checkId(label, step.Id, seen)
		if step.IsManual() {
			c.checkManual(label, step, phases[i])
		} else {
			c.checkCommand(label+" ("+step.Id+")", step.PipelineCommand)
			if step.Check != nil {
				c.errorf("%s (%s): only a manual step declares a check", label, step.Id)
			}
		}
		confirmed = confirmed || step.Confirm != ""
		if step.Phase != "" && releasePhaseIndex(step.Phase) < 0 {
			c.errorf("%s (%s): phase %q is not one of %s", label, step.Id, step.Phase, strings.Join(PipelineReleasePhases, ", "))
			continue
		}
		if step.Notes || !phased {
			continue
		}
		if step.Phase == "" {
			c.warnf("%s (%s): no phase while other steps declare one: it runs in the phase of the step before it (%s)", label, step.Id, phases[i])
			continue
		}
		index := releasePhaseIndex(step.Phase)
		if index < last {
			c.warnf("%s (%s): declared after %s, a step of a later phase: it runs in its phase %s, before that step", label, step.Id, lastId, step.Phase)
			continue
		}
		last, lastId = index, step.Id
	}
	if len(steps) == 0 {
		return
	}
	if !phased {
		c.warnf("%s: no step declares its phase: the first one runs when a release starts, the next ones in order, each on its click, and those not run yet once the tag is pushed come after it (back to the trunk)", where)
	}
	if !confirmed {
		c.warnf("%s: no step declares confirm: the step that pushes the tag runs on a plain click, unless it waits on notes drafted for the release", where)
	}
}

// checkManual: a manual step runs nothing, so it holds no command, and it cannot be one of the steps that run on their
// own as soon as a release starts.
func (c *pipelineChecker) checkManual(label string, step PipelineStep, phase string) {
	where := label + " (" + step.Id + ")"
	if strings.TrimSpace(step.Run) != "" || step.Cwd != "" || len(step.Env) > 0 {
		c.errorf("%s: a manual step has no run, cwd or env: the developer does it by hand", where)
	}
	if step.Notes {
		c.errorf("%s: a manual step cannot rewrite the notes (notes: true)", where)
	}
	if phase == PipelineReleasePhasePrepare {
		c.errorf("%s: a manual step cannot be in the prepare phase, which runs as soon as the release starts: give it the phase cut (or a later one)", where)
	}
	if check := step.Check; check != nil {
		expanded := filepath.FromSlash(strings.NewReplacer("{tag}", "v1.0.0", "{version}", "1.0.0").Replace(check.Path))
		if strings.TrimSpace(check.Path) == "" || strings.Contains(check.Path, "..") || !insideProject(c.dir, expanded) {
			c.errorf("%s: check.path must name a file of the project, without .. (got %q)", where, check.Path)
		}
		if strings.TrimSpace(check.Contains) == "" {
			c.errorf("%s: check.contains is empty: name the text that proves the step done (e.g. \"## [{version}]\")", where)
		}
	}
}

// ReleaseStepPhase gives each release step its phase: as declared, or, for a step without one in a list that declares
// phases, the phase of the step before it (the first step: prepare). Without any declared phase, the first step
// prepares and the others get "", their phase being known only as the release goes (cut, or back once tagged).
// Steps that rewrite the notes run beside them, in no phase.
func ReleaseStepPhase(steps []PipelineStep) []string {
	rtn := make([]string, len(steps))
	phased := false
	for _, step := range steps {
		phased = phased || (step.Phase != "" && !step.Notes)
	}
	current := PipelineReleasePhasePrepare
	first := true
	for i, step := range steps {
		if step.Notes {
			continue
		}
		switch {
		case !phased && first:
			rtn[i] = PipelineReleasePhasePrepare
		case !phased:
			rtn[i] = ""
		case step.Phase != "":
			current = step.Phase
			rtn[i] = current
		default:
			rtn[i] = current
		}
		first = false
	}
	return rtn
}

// ReleasePreparation returns the steps that run as soon as a release starts: those of the "prepare" phase, or the
// first step when none declares a phase.
func ReleasePreparation(steps []PipelineStep) []PipelineStep {
	var rtn []PipelineStep
	for i, phase := range ReleaseStepPhase(steps) {
		if phase == PipelineReleasePhasePrepare {
			rtn = append(rtn, steps[i])
		}
	}
	return rtn
}

func (c *pipelineChecker) checkTechDoc(path string) {
	if path == "" {
		return
	}
	if !strings.HasSuffix(strings.ToLower(path), ".md") || strings.Contains(path, "\\") || !insideProject(c.dir, path) || strings.HasPrefix(filepath.ToSlash(filepath.Clean(path)), ".git/") {
		c.errorf("techdoc: %q must be a relative path to a .md file inside the project", path)
	}
}

func (c *pipelineChecker) checkIcon(icon string) {
	if icon == "" {
		return
	}
	if !IsProjectLogoFile(icon) {
		c.errorf("icon: %s is not an image (svg, png, ico, jpg, webp or gif)", icon)
		return
	}
	full := filepath.Clean(filepath.Join(c.dir, filepath.FromSlash(icon)))
	if !strings.HasPrefix(full, filepath.Clean(c.dir)+string(filepath.Separator)) {
		c.errorf("icon: %s is outside the project", icon)
		return
	}
	if stat, err := os.Stat(full); err != nil || !stat.Mode().IsRegular() {
		c.errorf("icon: %s does not exist", icon)
	}
}

// dependencyGlobProblems checks globs that git reads as `:(glob)<pattern>` from a project's root: relative, inside it,
// and well formed.
func dependencyGlobProblems(where string, field string, globs []string) []string {
	if len(globs) == 0 {
		return []string{fmt.Sprintf("%s: %s is required (at least one glob)", where, field)}
	}
	var problems []string
	for _, glob := range globs {
		trimmed := strings.TrimSpace(glob)
		switch {
		case trimmed == "":
			problems = append(problems, fmt.Sprintf("%s: %s holds an empty glob", where, field))
		case strings.HasPrefix(trimmed, "/") || filepath.IsAbs(trimmed) || strings.HasPrefix(trimmed, "~"):
			problems = append(problems, fmt.Sprintf("%s: %s glob %q must be relative to the project's root", where, field, glob))
		case slices.Contains(strings.Split(filepath.ToSlash(trimmed), "/"), ".."):
			problems = append(problems, fmt.Sprintf("%s: %s glob %q must not use ..", where, field, glob))
		case strings.HasPrefix(trimmed, ":") || strings.HasPrefix(trimmed, "!"):
			problems = append(problems, fmt.Sprintf("%s: %s glob %q must be a plain path or glob (no git pathspec magic)", where, field, glob))
		default:
			if _, err := path.Match(trimmed, ""); err != nil {
				problems = append(problems, fmt.Sprintf("%s: %s glob %q is not a valid glob", where, field, glob))
			}
		}
	}
	return problems
}

// DependencyWhere names a declaration in messages: its index, and the project it names.
func DependencyWhere(index int, dep PipelineDependency) string {
	where := fmt.Sprintf("dependson[%d]", index)
	if project := strings.TrimSpace(dep.Project); project != "" {
		where = fmt.Sprintf("%s (%s)", where, project)
	}
	return where
}

// DependencyShapeProblems is what is wrong with a declaration's shape (DS-MC-016), its sync command aside: validate
// refuses the file for it, and Mission Control never evaluates such a declaration (FR-MC-029).
func DependencyShapeProblems(index int, dep PipelineDependency, selfName string) []string {
	where := DependencyWhere(index, dep)
	var problems []string
	project := strings.TrimSpace(dep.Project)
	switch {
	case project == "":
		problems = append(problems, fmt.Sprintf("%s: project is required (the source's pipeline name)", where))
	case SameProjectName(project, selfName):
		problems = append(problems, fmt.Sprintf("%s: project names this project itself", where))
	}
	problems = append(problems, dependencyGlobProblems(where, "paths", dep.Paths)...)
	problems = append(problems, dependencyGlobProblems(where, "output", dep.Output)...)
	if dep.Branch != "" && (!dependencyBranchRegex.MatchString(dep.Branch) || strings.Contains(dep.Branch, "..") || strings.HasSuffix(dep.Branch, "/") || strings.HasSuffix(dep.Branch, ".lock")) {
		problems = append(problems, fmt.Sprintf("%s: branch %q is not a branch name", where, dep.Branch))
	}
	return problems
}

// checkDependsOn checks the declarations' shape (DS-MC-016). Whether `project` names a member of the group depends on
// the workspace links, so it is a state shown at run time, never a validation error.
func (c *pipelineChecker) checkDependsOn(p *Pipeline) {
	for i, dep := range p.DependsOn {
		for _, problem := range DependencyShapeProblems(i, dep, p.Name) {
			c.errorf("%s", problem)
		}
		if dep.Sync != "" {
			c.checkCommand(DependencyWhere(i, dep)+" sync", PipelineCommand{Run: dep.Sync})
		}
	}
}

func (c *pipelineChecker) checkVersions(v *PipelineVersions) {
	if v.Notes != "" && !strings.Contains(v.Notes, "{tag}") {
		c.errorf("versions.notes must contain {tag} (e.g. releases/{tag}.md)")
	}
	// The notes are written and the tag passed to git: a path leaving the project, or a tag read as an option, is
	// refused before any release runs.
	if v.Notes != "" && (strings.Contains(v.Notes, "..") || !insideProject(c.dir, filepath.FromSlash(strings.ReplaceAll(v.Notes, "{tag}", "v1.0.0")))) {
		c.errorf("versions.notes must name a file of the project, without .. (got %q)", v.Notes)
	}
	if v.TagPrefix != "" && !tagPrefixRegex.MatchString(v.TagPrefix) {
		c.errorf("versions.tagprefix must start with a letter and hold only letters, digits, '.', '_', '/' or '-' (got %q)", v.TagPrefix)
	}
	for i, path := range v.Changelogs {
		if strings.TrimSpace(path) == "" || strings.Contains(path, "..") || !insideProject(c.dir, filepath.FromSlash(path)) {
			c.errorf("versions.changelogs[%d] must name a file of the project, without .. (got %q)", i, path)
		}
	}
	if v.Format != "" && strings.TrimSpace(v.Format) == "" {
		c.errorf("versions.format is blank: name the formatter's command (e.g. \"npx prettier --write\"), or leave it out")
	}
	for i, n := range v.NotLabels {
		if strings.TrimSpace(n.Path) == "" || strings.Contains(n.Path, "..") || strings.TrimSpace(n.Text) == "" {
			c.errorf("versions.notlabels[%d] must name a file of the project, without .., and the line's text (got %q, %q)", i, n.Path, n.Text)
		}
	}
	for i, arg := range v.NotesAgent {
		if strings.TrimSpace(arg) == "" {
			c.errorf("versions.notesagent[%d] is empty: name the program, then its arguments (e.g. [\"claude\", \"-p\"])", i)
		}
	}
	for i, language := range v.NoteLanguages {
		switch {
		case !NotesLanguageRegex.MatchString(language):
			c.errorf("versions.notelanguages[%d] must be a lowercase language code such as \"fr\" or \"pt-br\" (got %q)", i, language)
		case language == NotesReferenceLanguage:
			c.errorf("versions.notelanguages[%d]: %q is the language of the file versions.notes names; list only the others", i, language)
		case slices.Index(v.NoteLanguages, language) != i:
			c.errorf("versions.notelanguages lists %q twice", language)
		}
	}
	if v.FirstPublic != "" {
		if _, err := versions.ParseBase(v.FirstPublic); err != nil {
			c.errorf("versions.firstpublic must be a public version, X.Y.Z (got %q)", v.FirstPublic)
		}
	}
	if !versions.ValidRcFormat(v.RcFormat) {
		c.errorf("versions.rcformat must be %q (X.Y.Z-N) or %q (X.Y.Z-rc.N) (got %q)", versions.RcFormatNumeric, versions.RcFormatRcDot, v.RcFormat)
	}
	current := ""
	for i, f := range v.Files {
		label := fmt.Sprintf("versions.files[%d]", i)
		if f.Path == "" || !insideProject(c.dir, filepath.FromSlash(f.Path)) {
			c.errorf("%s: path %q must be a file of the project", label, f.Path)
			continue
		}
		values, err := versions.ReadFileVersions(c.dir, f)
		if err != nil {
			c.errorf("%s (%s): %v", label, f.Path, err)
			continue
		}
		for _, value := range values {
			if current == "" {
				current = value
			} else if value != current {
				c.warnf("%s (%s): says %s while the project's version is %s", label, f.Path, value, current)
			}
		}
	}
}

func (c *pipelineChecker) check(p *Pipeline) {
	if p.Schema != PipelineSchema {
		c.errorf("schema must be %d (got %d)", PipelineSchema, p.Schema)
	}
	if strings.TrimSpace(p.Name) == "" {
		c.errorf("name is required")
	}
	c.checkIcon(p.Icon)
	c.checkTechDoc(p.TechDoc)
	if c.groupSet {
		if _, err := GroupName(p.Group); err != nil {
			c.errorf("group: %v", err)
		}
	}
	c.checkDependsOn(p)
	if p.Branches != nil {
		var sf struct {
			Workflow *struct{} `json:"workflow"`
		}
		if readProjectJson(filepath.Join(c.dir, ProjectSaaSFoundryFile), &sf) && sf.Workflow != nil {
			c.warnf("branches: .saasfoundry.json already declares them; leave them out so they are not kept twice")
		}
	}
	if p.Versions != nil {
		c.checkVersions(p.Versions)
	}
	if p.Ci != nil {
		seen := map[string]bool{}
		if len(p.Ci.Jobs) == 0 && p.Ci.Security == nil {
			c.errorf("ci.jobs is empty: leave ci out, or declare at least one job")
		}
		for _, problem := range p.Ci.Security.Problems() {
			c.errorf("ci.security: %s", problem)
		}
		for i, job := range p.Ci.Jobs {
			label := fmt.Sprintf("ci.jobs[%d]", i)
			c.checkId(label, job.Name, seen)
			c.checkCommand(label+" ("+job.Name+")", job.PipelineCommand)
			c.checkRemoteJobs(label+" ("+job.Name+")", job.RemoteJobs)
			c.checkPlacement(label+" ("+job.Name+")", job)
		}
		c.checkRunner(p.Ci.Runner)
		if p.Ci.Prepare != nil {
			c.checkCommand("ci.prepare", *p.Ci.Prepare)
		}
		if p.Ci.Statuses != "" && p.Ci.Statuses != PipelineCiStatusesGithub {
			c.errorf("ci.statuses must be %q or left out (got %q)", PipelineCiStatusesGithub, p.Ci.Statuses)
		}
	}
	seen := map[string]bool{}
	for i, build := range p.Builds {
		label := fmt.Sprintf("builds[%d]", i)
		c.checkId(label, build.Id, seen)
		c.checkCommand(label+" ("+build.Id+")", build.PipelineCommand)
		if build.Artifact == "" {
			c.warnf("%s (%s): no artifact, so it cannot be shown or opened", label, build.Id)
		}
		if build.Kind != "" && build.Kind != PipelineBuildKindGold && build.Kind != PipelineBuildKindRc {
			c.errorf("%s (%s): kind must be %q or %q (got %q)", label, build.Id, PipelineBuildKindGold, PipelineBuildKindRc, build.Kind)
		}
		if build.Verify != "" && !build.VerifiesWithCi() {
			c.errorf("%s (%s): verify must be %q, %q or left out (got %q)", label, build.Id, PipelineBuildVerifyCi, PipelineBuildVerifyCiLocal, build.Verify)
		}
		if build.VerifiesWithCi() && (p.Ci == nil || len(p.Ci.Jobs) == 0) {
			c.errorf("%s (%s): verify is %q but the pipeline declares no ci.jobs", label, build.Id, build.Verify)
		}
		phases := map[string]bool{}
		for j, phase := range build.Phases {
			c.checkId(fmt.Sprintf("%s.phases[%d]", label, j), phase.Id, phases)
		}
		if build.Prepare != nil {
			c.checkCommand(label+" ("+build.Id+") prepare", *build.Prepare)
		}
	}
	if p.Release != nil {
		c.checkPreflight(p.Release.Preflight)
		c.checkSteps("release.rc", p.Release.Rc)
		c.checkSteps("release.public", p.Release.Public)
	}
	seen = map[string]bool{}
	environments := map[string]bool{}
	for i, step := range p.Steps {
		label := fmt.Sprintf("steps[%d]", i)
		c.checkId(label, step.Id, seen)
		if strings.TrimSpace(step.Title) == "" {
			c.errorf("%s (%s): title is required", label, step.Id)
		}
		known := false
		for _, section := range PipelineSections {
			known = known || section == step.Section
		}
		if !known {
			c.errorf("%s (%s): section %q is not one of %s", label, step.Id, step.Section, strings.Join(PipelineSections, ", "))
		}
		c.checkStepEnvironment(label, step, environments)
		c.checkCommand(label+" ("+step.Id+")", step.PipelineCommand)
	}
	if p.Launch != nil {
		c.checkLaunch(p.Launch)
	}
	if p.Ci == nil && len(p.Builds) == 0 && p.Release == nil && len(p.Steps) == 0 && p.Launch == nil {
		c.warnf("the pipeline declares nothing to run (ci, builds, release, steps, launch)")
	}
}

func (c *pipelineChecker) checkLaunch(l *PipelineLaunch) {
	if l.Where != "" && l.Where != PipelineLaunchWhereMain && l.Where != PipelineLaunchWhereWorktree {
		c.errorf("launch.where must be %q or %q (got %q)", PipelineLaunchWhereMain, PipelineLaunchWhereWorktree, l.Where)
	}
	if l.Kind != "" && l.Kind != PipelineLaunchKindWeb && l.Kind != PipelineLaunchKindApp {
		c.errorf("launch.kind must be %q or %q (got %q)", PipelineLaunchKindWeb, PipelineLaunchKindApp, l.Kind)
	}
	if l.Kind == PipelineLaunchKindApp && l.Url != "" {
		c.errorf("launch.url is for a web launch: an app opens no page")
	}
	seen := map[string]bool{}
	for i, step := range l.Prepare {
		label := fmt.Sprintf("launch.prepare[%d]", i)
		c.checkId(label, step.Id, seen)
		c.checkCommand(label+" ("+step.Id+")", step.PipelineCommand)
	}
	if len(l.Servers) == 0 && (l.Kind == "" || len(l.Prepare) > 0 || l.Url != "") {
		c.errorf("launch.servers is empty: declare at least one server")
	}
	ports := map[int]bool{}
	for i, server := range l.Servers {
		label := fmt.Sprintf("launch.servers[%d]", i)
		c.checkId(label, server.Id, seen)
		c.checkCommand(label+" ("+server.Id+")", server.PipelineCommand)
		if server.Port < 0 || server.Port > 65535 {
			c.errorf("%s (%s): port must be between 1 and 65535 (got %d)", label, server.Id, server.Port)
		}
		if server.Port > 0 && ports[server.Port] {
			c.errorf("%s (%s): port %d is declared twice", label, server.Id, server.Port)
		}
		ports[server.Port] = true
	}
	if l.Url != "" && !strings.HasPrefix(l.Url, "http://") && !strings.HasPrefix(l.Url, "https://") {
		c.errorf("launch.url must start with http:// or https:// (got %q)", l.Url)
	}
}

func (c *pipelineChecker) checkStepEnvironment(label string, step PipelineAdapterStep, seen map[string]bool) {
	if step.Environment == "" {
		if step.Confirm {
			c.errorf("%s (%s): confirm needs an environment", label, step.Id)
		}
		return
	}
	if step.Section != PipelineSectionCd {
		c.errorf("%s (%s): environment is only for a %q step", label, step.Id, PipelineSectionCd)
		return
	}
	if !pipelineIdRegex.MatchString(step.Environment) {
		c.errorf("%s (%s): environment %q must be lowercase letters, digits, '.', '_' or '-'", label, step.Id, step.Environment)
		return
	}
	if seen[step.Environment] {
		c.errorf("%s (%s): environment %q is deployed by two steps", label, step.Id, step.Environment)
	}
	seen[step.Environment] = true
}

func readProjectJson(path string, target any) bool {
	data, err := os.ReadFile(path)
	if err != nil {
		return false
	}
	return json.Unmarshal(data, target) == nil
}

// splitFieldPath splits "release.preflight" into where the field is ("release") and its name ("preflight").
func splitFieldPath(path string) (string, string) {
	i := strings.LastIndex(path, ".")
	if i < 0 {
		return "", path
	}
	return path[:i], path[i+1:]
}

func unknownFieldWarning(path string) string {
	where, name := splitFieldPath(path)
	text := fmt.Sprintf("unknown field %q ignored: it needs a newer MoltenTerm (see molten docs: pipeline-format.md)", name)
	if where == "" {
		return text
	}
	return where + ": " + text
}

// refusedFieldError is the refusal of a field that would hold an address or a credential (#2982): not an unknown field to
// wait for a newer MoltenTerm, but one no MoltenTerm reads, since a machine is named by its label and registered on itself.
func refusedFieldError(path string) string {
	return fmt.Sprintf("%s: refused: a project file never holds an address or a credential for a machine. Name the runner by its label in ci.runner "+
		"and register it on the machine itself (see molten docs: ci-runner.md)", path)
}

func unknownFieldRefusal(path string) string {
	where, name := splitFieldPath(path)
	text := fmt.Sprintf("unknown field %q (see molten docs: pipeline-format.md)", name)
	if where == "" {
		return text
	}
	return where + ": " + text
}

// jsonFieldNames lists the JSON names a struct type decodes, its embedded structs' included.
func jsonFieldNames(t reflect.Type, into map[string]reflect.Type) {
	for i := 0; i < t.NumField(); i++ {
		field := t.Field(i)
		tag := field.Tag.Get("json")
		name, _, _ := strings.Cut(tag, ",")
		if name == "-" && !strings.Contains(tag, ",") {
			continue
		}
		if field.Anonymous && name == "" && field.Type.Kind() == reflect.Struct {
			jsonFieldNames(field.Type, into)
			continue
		}
		if !field.IsExported() {
			continue
		}
		if name == "" {
			name = field.Name
		}
		into[name] = field.Type
	}
}

// unknownFields walks the raw JSON along the type it decodes into and returns the paths of the keys that type does not
// declare. Like encoding/json, a key matches a field case-insensitively. A value of the wrong shape is left to the
// decoder, which already refused it.
func unknownFields(path string, raw json.RawMessage, t reflect.Type) []string {
	for t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	join := func(name string) string {
		if path == "" {
			return name
		}
		return path + "." + name
	}
	var found []string
	switch t.Kind() {
	case reflect.Struct:
		var keys map[string]json.RawMessage
		if json.Unmarshal(raw, &keys) != nil {
			return nil
		}
		fields := map[string]reflect.Type{}
		jsonFieldNames(t, fields)
		names := make([]string, 0, len(keys))
		for key := range keys {
			names = append(names, key)
		}
		sort.Strings(names)
		for _, key := range names {
			var fieldType reflect.Type
			for name, ft := range fields {
				if name == key {
					fieldType = ft
					break
				}
				if fieldType == nil && strings.EqualFold(name, key) {
					fieldType = ft
				}
			}
			if fieldType == nil {
				found = append(found, join(key))
				continue
			}
			found = append(found, unknownFields(join(key), keys[key], fieldType)...)
		}
	case reflect.Slice, reflect.Array:
		var items []json.RawMessage
		if json.Unmarshal(raw, &items) != nil {
			return nil
		}
		for i, item := range items {
			found = append(found, unknownFields(fmt.Sprintf("%s[%d]", path, i), item, t.Elem())...)
		}
	case reflect.Map:
		var entries map[string]json.RawMessage
		if json.Unmarshal(raw, &entries) != nil {
			return nil
		}
		for key, entry := range entries {
			found = append(found, unknownFields(join(key), entry, t.Elem())...)
		}
		sort.Strings(found)
	}
	return found
}

// ValidatePipeline reads and checks a project's `.molten/project.json`. It never runs a declared command.
func ValidatePipeline(dir string) PipelineReport {
	report := PipelineReport{Path: filepath.Join(dir, ProjectPipelineFile), Errors: []string{}, Warnings: []string{}}
	data, err := os.ReadFile(report.Path)
	if os.IsNotExist(err) {
		return report
	}
	report.Present = true
	if err != nil {
		report.Errors = append(report.Errors, err.Error())
		return report
	}
	return validatePipelineData(dir, data, report)
}

// ValidatePipelineData checks a proposed `.molten/project.json` as if it were the project's file (FR-MC-036): the
// release setup validates its draft before anything is written. It never runs a declared command. It is strict: the
// setup writes only fields this build knows, so an unknown one is a mistake there (#2370).
func ValidatePipelineData(dir string, data []byte) PipelineReport {
	report := PipelineReport{Path: filepath.Join(dir, ProjectPipelineFile), Present: true, Errors: []string{}, Warnings: []string{}}
	return validatePipelineData(dir, data, report).Strict()
}

// ValidatePipelineBytes checks contents proposed for the project's `.molten/project.json` as ValidatePipeline checks the
// file itself: a field this build does not know is a warning, not a refusal (FR-MC-050: `molten ci placement` changes one
// member of a file another build may have written).
func ValidatePipelineBytes(dir string, data []byte) PipelineReport {
	report := PipelineReport{Path: filepath.Join(dir, ProjectPipelineFile), Present: true, Errors: []string{}, Warnings: []string{}}
	return validatePipelineData(dir, data, report)
}

// An unknown field is ignored with a warning rather than refused (#2370): a field added by a newer MoltenTerm must not
// lock an older build out of the whole pipeline, a release in flight included.
func validatePipelineData(dir string, data []byte, report PipelineReport) PipelineReport {
	decoder := json.NewDecoder(bytes.NewReader(data))
	var pipeline Pipeline
	if err := decoder.Decode(&pipeline); err != nil {
		report.Errors = append(report.Errors, err.Error())
		return report
	}
	report.Unknown = unknownFields("", data, reflect.TypeOf(pipeline))
	for _, field := range report.Unknown {
		if RefusedField(field) {
			report.Errors = append(report.Errors, refusedFieldError(field))
			continue
		}
		report.Warnings = append(report.Warnings, unknownFieldWarning(field))
	}
	checker := &pipelineChecker{dir: dir, report: &report}
	var keys map[string]json.RawMessage
	if json.Unmarshal(data, &keys) == nil {
		_, checker.groupSet = keys["group"]
	}
	checker.check(&pipeline)
	sort.Strings(report.Warnings)
	report.Pipeline = &pipeline
	report.Valid = len(report.Errors) == 0
	return report
}
