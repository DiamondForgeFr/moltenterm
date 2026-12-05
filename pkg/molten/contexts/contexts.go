// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

// Package contexts groups workspaces by activity (FR-SHELL-158, DS-SHELL-157, #2476). A context has a name, a
// description and an emblem (a Lucide icon). The contexts are an ordered list in the client meta "molten:contexts";
// a workspace is in the context its own meta "molten:context" names. A workspace with no id, or one whose context is
// gone, is in the first context, so an installation that never used the feature holds one context with every
// workspace and nothing written: the migration is a read rule. A window has no context of its own: it is the context
// of the workspace it shows. This file holds the pure rules; pkg/wcore/moltenterm_contexts.go reads and writes them.
package contexts

import (
	"encoding/json"
	"fmt"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// must match frontend/moltenterm-shell/contexts/context-model.ts
const (
	ClientMetaKey    = "molten:contexts"
	WorkspaceMetaKey = "molten:context"
	RouteId          = "molten:contexts"

	CreateCommand = "contextcreate"
	UpdateCommand = "contextupdate"
	DeleteCommand = "contextdelete"
	AssignCommand = "contextassign"
	TouchCommand  = "contexttouch"
	ListCommand   = "contextlist"
	// Sets or clears a context's folder (#2518), and asks whether a workspace's folder lies outside its context's.
	FolderCommand      = "contextfolder"
	FolderCheckCommand = "contextfoldercheck"
	// The workspace a window lands on when the one it shows is deleted: one of the same context, made when none is free.
	LandingCommand = "contextlanding"
	// Gives a shape to the contexts that have none (the one-time migration of the ribbon's end shapes).
	ShapesCommand = "contextshapes"

	// The first context of an installation that stored none: its name is empty and the interface shows its own
	// language's ("My workshop", "Mon atelier").
	DefaultId      = "workshop"
	DefaultEmblem  = "hammer"
	FallbackEmblem = "folder"

	MaxNameRunes        = 60
	MaxDescriptionRunes = 280
	MaxEmblemLength     = 60
)

var emblemPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(-[a-z0-9]+)*$`)

// The end shapes of the ribbon (FR-SHELL-159, #2519): the context stores the id of the one it carries. The drawing of each
// is in frontend/moltenterm-shell/contexts/ribbon-shapes.ts, which holds the same ids in the same order.
var ShapeIds = []string{
	"v", "swallowtail", "arrow", "bevel", "bevel-reversed", "round", "step", "step-reversed",
	"saw", "split", "tenon", "mortise", "blade", "moon", "facet",
}

type Context struct {
	Id string `json:"id"`
	// Empty on the default context until the developer renames it: the interface shows its own default name.
	Name        string `json:"name,omitempty"`
	Description string `json:"description,omitempty"`
	// A Lucide icon's name, in kebab case ("briefcase").
	Emblem string `json:"emblem,omitempty"`
	// The end shape of the context's ribbon, one of ShapeIds. Empty until a window gives one (the migration of contexts
	// stored before shapes existed).
	Shape string `json:"shape,omitempty"`
	// The workspace this context last showed in a window: where choosing the context lands.
	Last string `json:"last,omitempty"`
	// The outer bound of its workspaces' folders (#2516): context ⊃ workspace ⊃ project (molten.BoundingFolder).
	Folder string `json:"folder,omitempty"`
	// The account its workspaces use per agent, unless a workspace names its own (FR-ACCT-014, #2687): an agent id
	// (claude, codex) to an account id of that agent, or AccountDefault. pkg/molten/agentaccounts resolves it.
	Accounts AccountMap `json:"accounts,omitempty"`
}

// State is what a write sees: the contexts in order, and the context each workspace is in once the first-context rule
// is applied (every workspace has an entry).
type State struct {
	Contexts []Context
	Of       map[string]string
}

type CreateRequest struct {
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Emblem      string   `json:"emblem,omitempty"`
	Shape       string   `json:"shape,omitempty"`
	Workspaces  []string `json:"workspaces,omitempty"`
}

// UpdateRequest changes the fields it sets, and moves only the workspaces it names: AddWorkspaces come in, and the ones
// of RemoveWorkspaces that are in the context go to the first other context. Every other workspace keeps its context,
// because the form that sends this knows only the workspaces its checklist showed (a blank workspace of another window,
// or one placed after the dialog opened, is not on it).
type UpdateRequest struct {
	Id          string  `json:"id"`
	Name        *string `json:"name,omitempty"`
	Description *string `json:"description,omitempty"`
	Emblem      *string `json:"emblem,omitempty"`
	Shape       *string `json:"shape,omitempty"`
	// An absolute folder, or "" to forget it.
	Folder           *string  `json:"folder,omitempty"`
	AddWorkspaces    []string `json:"addworkspaces,omitempty"`
	RemoveWorkspaces []string `json:"removeworkspaces,omitempty"`
}

// ShapesRequest gives shapes to contexts by id. A context that already has one keeps it: the windows that start together
// each draw their own, and the first write wins.
type ShapesRequest struct {
	Shapes map[string]string `json:"shapes"`
}

// FolderRequest sets one context's folder: an absolute folder, or "" to forget it.
type FolderRequest struct {
	Id     string `json:"id"`
	Folder string `json:"folder"`
}

// FolderCheckRequest asks whether Folder, a folder chosen for a workspace, lies outside its context's folder. The
// context is the one named, else the one WorkspaceId is in.
type FolderCheckRequest struct {
	ContextId   string `json:"contextid,omitempty"`
	WorkspaceId string `json:"workspaceid,omitempty"`
	Folder      string `json:"folder"`
}

// FolderCheckResult: Outside says the folder needs the confirmation (it is never refused); it is false when the context
// sets no folder or no folder was given. Folder and ContextFolder are the paths as compared, symbolic links resolved;
// Error says why one could not be resolved, which counts as outside.
type FolderCheckResult struct {
	Outside       bool   `json:"outside"`
	ContextFolder string `json:"contextfolder,omitempty"`
	Folder        string `json:"folder,omitempty"`
	Error         string `json:"error,omitempty"`
}

type DeleteRequest struct {
	Id string `json:"id"`
	// Where its workspaces go; empty: the first context left.
	MoveTo string `json:"moveto,omitempty"`
}

type AssignRequest struct {
	WorkspaceId string `json:"workspaceid"`
	ContextId   string `json:"contextid"`
}

type LandingRequest struct {
	WorkspaceId string `json:"workspaceid"`
}

type TouchRequest struct {
	ContextId   string `json:"contextid"`
	WorkspaceId string `json:"workspaceid"`
}

// Default is the context of an installation that stored none.
func Default() Context {
	return Context{Id: DefaultId, Emblem: DefaultEmblem}
}

// ReadContexts reads the stored list; a missing or unreadable value, or one with no usable entry, is the default
// context alone. An entry with no id, or an id seen before, is dropped.
func ReadContexts(meta waveobj.MetaMapType) []Context {
	raw, found := meta[ClientMetaKey]
	if !found || raw == nil {
		return []Context{Default()}
	}
	data, err := json.Marshal(raw)
	if err != nil {
		return []Context{Default()}
	}
	var stored []Context
	if err := json.Unmarshal(data, &stored); err != nil {
		return []Context{Default()}
	}
	rtn := make([]Context, 0, len(stored))
	seen := make(map[string]bool, len(stored))
	for _, c := range stored {
		if c.Id == "" || seen[c.Id] {
			continue
		}
		seen[c.Id] = true
		c.Accounts = cleanAccounts(c.Accounts)
		rtn = append(rtn, c)
	}
	if len(rtn) == 0 {
		return []Context{Default()}
	}
	return rtn
}

// Stored tells whether the client meta holds a list of its own, as opposed to the default one read in its place.
func Stored(meta waveobj.MetaMapType) bool {
	raw, found := meta[ClientMetaKey]
	return found && raw != nil
}

// ContextOf is the id of the context a workspace is in: the one its meta names, else the first context.
func ContextOf(list []Context, workspaceMeta waveobj.MetaMapType) string {
	if id, _ := workspaceMeta[WorkspaceMetaKey].(string); id != "" {
		for _, c := range list {
			if c.Id == id {
				return id
			}
		}
	}
	return list[0].Id
}

// MakeState reads the contexts from the client meta and puts every workspace in one; workspaces maps a workspace id
// to its meta.
func MakeState(clientMeta waveobj.MetaMapType, workspaces map[string]waveobj.MetaMapType) State {
	list := ReadContexts(clientMeta)
	of := make(map[string]string, len(workspaces))
	for id, meta := range workspaces {
		of[id] = ContextOf(list, meta)
	}
	return State{Contexts: list, Of: of}
}

func (s State) clone() State {
	of := make(map[string]string, len(s.Of))
	for id, ctx := range s.Of {
		of[id] = ctx
	}
	return State{Contexts: slices.Clone(s.Contexts), Of: of}
}

func (s State) indexOf(id string) int {
	return slices.IndexFunc(s.Contexts, func(c Context) bool { return c.Id == id })
}

// Members lists a context's workspaces, sorted by id.
func (s State) Members(contextId string) []string {
	rtn := []string{}
	for id, ctx := range s.Of {
		if ctx == contextId {
			rtn = append(rtn, id)
		}
	}
	slices.Sort(rtn)
	return rtn
}

func cleanLine(text string, max int) string {
	text = strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, text)
	text = strings.Join(strings.Fields(text), " ")
	if utf8.RuneCountInString(text) > max {
		text = string([]rune(text)[:max])
	}
	return strings.TrimSpace(text)
}

// cleanText is cleanLine for text on several lines (a description, #2518): its line breaks stay, each line is clean, a
// run of blank lines is one, and the whole is cut at max runes.
func cleanText(text string, max int) string {
	text = strings.ReplaceAll(text, "\r\n", "\n")
	text = strings.ReplaceAll(text, "\r", "\n")
	lines := []string{}
	blank := false
	for _, line := range strings.Split(text, "\n") {
		line = cleanLine(line, max)
		if line == "" {
			if blank || len(lines) == 0 {
				continue
			}
			blank = true
		} else {
			blank = false
		}
		lines = append(lines, line)
	}
	rtn := strings.TrimSpace(strings.Join(lines, "\n"))
	if utf8.RuneCountInString(rtn) > max {
		rtn = strings.TrimSpace(string([]rune(rtn)[:max]))
	}
	return rtn
}

func cleanName(name string) (string, error) {
	rtn := cleanLine(name, MaxNameRunes)
	if rtn == "" {
		return "", fmt.Errorf("a context needs a name")
	}
	return rtn, nil
}

func cleanEmblem(emblem string, allowEmpty bool) (string, error) {
	emblem = strings.TrimSpace(emblem)
	if emblem == "" && allowEmpty {
		return FallbackEmblem, nil
	}
	if len(emblem) > MaxEmblemLength || !emblemPattern.MatchString(emblem) {
		return "", fmt.Errorf("the emblem %q is not an icon name (lower case words joined by hyphens)", emblem)
	}
	return emblem, nil
}

func cleanFolder(folder string) (string, error) {
	folder = strings.TrimSpace(folder)
	if folder == "" {
		return "", nil
	}
	if !filepath.IsAbs(folder) {
		return "", fmt.Errorf("the folder %q of a context must be an absolute path", folder)
	}
	return filepath.Clean(folder), nil
}

// FolderOf is the folder of the context a workspace is in; "" when it has none.
func FolderOf(list []Context, workspaceMeta waveobj.MetaMapType) string {
	id := ContextOf(list, workspaceMeta)
	for _, c := range list {
		if c.Id == id {
			return c.Folder
		}
	}
	return ""
}

// cleanShape checks a ribbon shape's id. An empty one is allowed where the caller says so: a context made by a client that
// does not know shapes yet.
func cleanShape(shape string, allowEmpty bool) (string, error) {
	shape = strings.TrimSpace(shape)
	if shape == "" && allowEmpty {
		return "", nil
	}
	if !slices.Contains(ShapeIds, shape) {
		return "", fmt.Errorf("the ribbon shape %q is not one of the %d shapes", shape, len(ShapeIds))
	}
	return shape, nil
}

// moveTo puts a workspace in a context and says whether it moved.
func (s *State) moveTo(workspaceId string, contextId string) bool {
	if s.Of[workspaceId] == contextId {
		return false
	}
	if i := s.indexOf(s.Of[workspaceId]); i >= 0 && s.Contexts[i].Last == workspaceId {
		s.Contexts[i].Last = ""
	}
	s.Of[workspaceId] = contextId
	return true
}

func (s State) checkWorkspaces(ids []string) error {
	for _, id := range ids {
		if _, ok := s.Of[id]; !ok {
			return fmt.Errorf("workspace %q does not exist", id)
		}
	}
	return nil
}

// Create adds a context after the others and puts the listed workspaces in it. It returns the state, the workspaces
// that moved (their metas are to be written) and the new context's id.
func (s State) Create(req CreateRequest, id string) (State, []string, error) {
	name, err := cleanName(req.Name)
	if err != nil {
		return s, nil, err
	}
	emblem, err := cleanEmblem(req.Emblem, true)
	if err != nil {
		return s, nil, err
	}
	shape, err := cleanShape(req.Shape, true)
	if err != nil {
		return s, nil, err
	}
	if id == "" || s.indexOf(id) >= 0 {
		return s, nil, fmt.Errorf("context id %q is empty or taken", id)
	}
	if err := s.checkWorkspaces(req.Workspaces); err != nil {
		return s, nil, err
	}
	rtn := s.clone()
	rtn.Contexts = append(rtn.Contexts, Context{Id: id, Name: name, Description: cleanText(req.Description, MaxDescriptionRunes), Emblem: emblem, Shape: shape})
	moved := []string{}
	for _, ws := range req.Workspaces {
		if rtn.moveTo(ws, id) {
			moved = append(moved, ws)
		}
	}
	return rtn, moved, nil
}

// Update changes a context's fields and moves the workspaces the request names in or out of it.
func (s State) Update(req UpdateRequest) (State, []string, error) {
	at := s.indexOf(req.Id)
	if at < 0 {
		return s, nil, fmt.Errorf("context %q does not exist", req.Id)
	}
	rtn := s.clone()
	if req.Name != nil {
		name, err := cleanName(*req.Name)
		if err != nil {
			return s, nil, err
		}
		rtn.Contexts[at].Name = name
	}
	if req.Description != nil {
		rtn.Contexts[at].Description = cleanText(*req.Description, MaxDescriptionRunes)
	}
	if req.Emblem != nil {
		emblem, err := cleanEmblem(*req.Emblem, false)
		if err != nil {
			return s, nil, err
		}
		rtn.Contexts[at].Emblem = emblem
	}
	if req.Folder != nil {
		folder, err := cleanFolder(*req.Folder)
		if err != nil {
			return s, nil, err
		}
		rtn.Contexts[at].Folder = folder
	}
	if req.Shape != nil {
		shape, err := cleanShape(*req.Shape, false)
		if err != nil {
			return s, nil, err
		}
		rtn.Contexts[at].Shape = shape
	}
	moved := []string{}
	if err := s.checkWorkspaces(req.AddWorkspaces); err != nil {
		return s, nil, err
	}
	for _, ws := range req.RemoveWorkspaces {
		if slices.Contains(req.AddWorkspaces, ws) {
			return s, nil, fmt.Errorf("workspace %q is asked to come in and to leave", ws)
		}
	}
	fallback := ""
	for _, c := range s.Contexts {
		if c.Id != req.Id {
			fallback = c.Id
			break
		}
	}
	for _, ws := range req.RemoveWorkspaces {
		if s.Of[ws] != req.Id {
			continue
		}
		if fallback == "" {
			return s, nil, fmt.Errorf("the only context holds every workspace: make another context first")
		}
		if rtn.moveTo(ws, fallback) {
			moved = append(moved, ws)
		}
	}
	for _, ws := range req.AddWorkspaces {
		if rtn.moveTo(ws, req.Id) {
			moved = append(moved, ws)
		}
	}
	return rtn, moved, nil
}

// SetFolder sets a context's folder, or forgets it with an empty one: Update's rules for that one field (#2518).
func (s State) SetFolder(req FolderRequest) (State, error) {
	next, _, err := s.Update(UpdateRequest{Id: req.Id, Folder: &req.Folder})
	return next, err
}

// CheckFolder tells whether a folder chosen for a workspace lies outside its context's folder, so the developer is asked
// before it is kept (#2518). Both folders go through resolve first (symbolic links followed, nil compares them as
// written), so a link inside the context's folder that leads out counts as outside, and the same folder reached through
// a link from elsewhere counts as inside. A folder that cannot be resolved counts as outside: it asks, it never blocks.
func (s State) CheckFolder(req FolderCheckRequest, resolve func(string) (string, error)) (FolderCheckResult, error) {
	contextId := req.ContextId
	if contextId == "" {
		if req.WorkspaceId == "" {
			return FolderCheckResult{}, fmt.Errorf("a folder check needs a workspace or a context")
		}
		of, ok := s.Of[req.WorkspaceId]
		if !ok {
			return FolderCheckResult{}, fmt.Errorf("workspace %q does not exist", req.WorkspaceId)
		}
		contextId = of
	}
	at := s.indexOf(contextId)
	if at < 0 {
		return FolderCheckResult{}, fmt.Errorf("context %q does not exist", contextId)
	}
	folder, err := cleanFolder(req.Folder)
	if err != nil {
		return FolderCheckResult{}, err
	}
	rtn := FolderCheckResult{ContextFolder: s.Contexts[at].Folder, Folder: folder}
	if folder == "" || rtn.ContextFolder == "" {
		return rtn, nil
	}
	if resolve == nil {
		resolve = func(path string) (string, error) { return path, nil }
	}
	resolvedContext, err := resolve(rtn.ContextFolder)
	if err != nil {
		rtn.Outside, rtn.Error = true, err.Error()
		return rtn, nil
	}
	resolvedFolder, err := resolve(folder)
	if err != nil {
		rtn.Outside, rtn.Error = true, err.Error()
		return rtn, nil
	}
	rtn.ContextFolder, rtn.Folder = resolvedContext, resolvedFolder
	rtn.Outside = molten.OutsideContextFolder(resolvedFolder, resolvedContext)
	return rtn, nil
}

// Delete removes a context and moves its workspaces to another. The last context cannot go.
func (s State) Delete(req DeleteRequest) (State, []string, error) {
	at := s.indexOf(req.Id)
	if at < 0 {
		return s, nil, fmt.Errorf("context %q does not exist", req.Id)
	}
	if len(s.Contexts) < 2 {
		return s, nil, fmt.Errorf("the last context cannot be deleted")
	}
	target := req.MoveTo
	if target == "" {
		for _, c := range s.Contexts {
			if c.Id != req.Id {
				target = c.Id
				break
			}
		}
	}
	if target == req.Id || s.indexOf(target) < 0 {
		return s, nil, fmt.Errorf("context %q cannot take the workspaces of %q", target, req.Id)
	}
	rtn := s.clone()
	moved := []string{}
	for _, ws := range s.Members(req.Id) {
		rtn.Of[ws] = target
		moved = append(moved, ws)
	}
	rtn.Contexts = slices.Delete(rtn.Contexts, at, at+1)
	return rtn, moved, nil
}

// Assign puts one workspace in a context (a workspace just made).
func (s State) Assign(req AssignRequest) (State, []string, error) {
	if s.indexOf(req.ContextId) < 0 {
		return s, nil, fmt.Errorf("context %q does not exist", req.ContextId)
	}
	if err := s.checkWorkspaces([]string{req.WorkspaceId}); err != nil {
		return s, nil, err
	}
	rtn := s.clone()
	if !rtn.moveTo(req.WorkspaceId, req.ContextId) {
		return s, nil, nil
	}
	return rtn, []string{req.WorkspaceId}, nil
}

// Touch remembers the workspace a context showed last. A workspace of another context is ignored.
func (s State) Touch(req TouchRequest) (State, error) {
	at := s.indexOf(req.ContextId)
	if at < 0 {
		return s, fmt.Errorf("context %q does not exist", req.ContextId)
	}
	if s.Of[req.WorkspaceId] != req.ContextId || s.Contexts[at].Last == req.WorkspaceId {
		return s, nil
	}
	rtn := s.clone()
	rtn.Contexts[at].Last = req.WorkspaceId
	return rtn, nil
}

// AssignShapes gives each named context the shape asked for when it has none. A context that has one keeps it, and an id
// that names no context is skipped (the window that asked may hold an older list). A shape that is not one of ShapeIds
// refuses the whole request.
func (s State) AssignShapes(req ShapesRequest) (State, error) {
	for _, shape := range req.Shapes {
		if _, err := cleanShape(shape, false); err != nil {
			return s, err
		}
	}
	rtn := s.clone()
	for id, shape := range req.Shapes {
		at := rtn.indexOf(id)
		if at < 0 || rtn.Contexts[at].Shape != "" {
			continue
		}
		rtn.Contexts[at].Shape = strings.TrimSpace(shape)
	}
	return rtn, nil
}

// SameContexts tells whether two lists are the same, in the same order.
func SameContexts(a []Context, b []Context) bool {
	return slices.EqualFunc(a, b, sameContext)
}

// sameContext names every field: Context holds a map, so == does not compile, and the test of every field's weight
// (TestSameContextSeesEveryField) fails when a field is added without a line here.
func sameContext(a Context, b Context) bool {
	return a.Id == b.Id && a.Name == b.Name && a.Description == b.Description && a.Emblem == b.Emblem && a.Shape == b.Shape &&
		a.Last == b.Last && a.Folder == b.Folder && maps.Equal(a.Accounts, b.Accounts)
}

// SameIgnoringLast tells whether two lists are the same but for the workspace each context last showed: a window that
// switches workspace changes that and nothing a rail or a switcher draws.
func SameIgnoringLast(a []Context, b []Context) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		x, y := a[i], b[i]
		x.Last, y.Last = "", ""
		if !sameContext(x, y) {
			return false
		}
	}
	return true
}

// MetaValue is the list as the client meta stores it.
func MetaValue(list []Context) []any {
	rtn := make([]any, len(list))
	for i, c := range list {
		entry := map[string]any{"id": c.Id}
		if c.Name != "" {
			entry["name"] = c.Name
		}
		if c.Description != "" {
			entry["description"] = c.Description
		}
		if c.Emblem != "" {
			entry["emblem"] = c.Emblem
		}
		if c.Shape != "" {
			entry["shape"] = c.Shape
		}
		if c.Last != "" {
			entry["last"] = c.Last
		}
		if c.Folder != "" {
			entry["folder"] = c.Folder
		}
		if len(c.Accounts) > 0 {
			accounts := make(map[string]any, len(c.Accounts))
			for agent, value := range c.Accounts {
				accounts[agent] = value
			}
			entry["accounts"] = accounts
		}
		rtn[i] = entry
	}
	return rtn
}
