// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package agentaccounts

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wavetermdev/waveterm/pkg/molten"
	"github.com/wavetermdev/waveterm/pkg/molten/contexts"
	"github.com/wavetermdev/waveterm/pkg/molten/uimsg"
	"github.com/wavetermdev/waveterm/pkg/wavebase"
	"github.com/wavetermdev/waveterm/pkg/waveobj"
)

// Service is the accounts of this computer: the list in the settings, what binds to it, and the rules that change
// either. Production uses Default(); a test builds its own with a list in memory, maps for the objects and a temporary
// home, so none touches the developer's configuration, home or sign-ins, and all run in parallel.
type Service struct {
	Settings SettingsStore
	Source   Source
	Writer   Writer
	// Home is the developer's home folder, where the agents' default folders are.
	Home func() (string, error)
	// DataDir holds MoltenTerm's own sign-in records.
	DataDir func() string
	Now     func() time.Time
	NewId   func() (string, error)
	// SyncGuides puts the molten guides into a new account's folder, where the agent keeps them (nil: none).
	SyncGuides func(a Account)
	SignIn     SignInHooks
	Terminal   TerminalHooks

	// listLock serialises the writes of the list, bindLock those of the bindings: two windows changing at once each read
	// the other's change.
	listLock sync.Mutex
	bindLock sync.Mutex

	signLock sync.Mutex
	signing  map[string]string
}

// SignInHooks is what the sign-in of an account needs from the first run's code (pkg/molten/onboarding), which imports
// the packages that import this one: wcore hands them in.
type SignInHooks struct {
	// BlockMeta is the meta of the sign-in terminal of the account, built from the catalog.
	BlockMeta func(a Agent, account Account, note string) (waveobj.MetaMapType, error)
	// Procedure is how the agent signs in, from the catalog (nil: unknown, and the sheet shows the terminal alone).
	Procedure func(a Agent) SignInProcedure
	// Check reads the end of the sign-in terminal and asks the agent's own status command, with the account's folder
	// in its environment; the record is the service's to write.
	Check func(ctx context.Context, a Agent, account Account, blockId string) (SignInCheck, error)
}

// SignInCheck is what the end of a sign-in terminal says.
type SignInCheck struct {
	Ended     bool
	ExitCode  int
	SignedIn  bool
	CheckedBy string
}

// TerminalHooks is what reopening a terminal needs from the controllers of the blocks and the agent states.
type TerminalHooks struct {
	// Running tells which agent runs in a terminal, and its state.
	Running func(blockId string) (agent string, state string, running bool)
	// Restart replaces the terminal's shell with a new one in the same pane.
	Restart func(ctx context.Context, blockId string, notice string) error
}

var defaultLock sync.Mutex
var defaultService *Service

// Default is the service of wavesrv. It reads the configuration folder, the database and the clock.
func Default() *Service {
	defaultLock.Lock()
	defer defaultLock.Unlock()
	if defaultService == nil {
		defaultService = &Service{
			Settings: ConfigStore(),
			Source:   StoreSource(),
			Writer:   StoreWriter(),
			Home:     os.UserHomeDir,
			DataDir:  wavebase.GetWaveDataDir,
			Now:      time.Now,
			NewId:    MakeId,
		}
		defaultService.Terminal = TerminalHooks{Restart: restartHook()}
	}
	return defaultService
}

func (s *Service) home() string {
	if s.Home == nil {
		return ""
	}
	home, err := s.Home()
	if err != nil {
		return ""
	}
	return home
}

func (s *Service) env() Env {
	return Env{Home: s.home()}
}

func (s *Service) dataDir() string {
	if s.DataDir == nil {
		return ""
	}
	return s.DataDir()
}

func (s *Service) now() time.Time {
	if s.Now == nil {
		return time.Now()
	}
	return s.Now()
}

// entries is the list as the settings hold it, the entries that cannot be used included.
func (s *Service) entries() ([]Account, error) {
	if s.Settings.Read == nil {
		return nil, nil
	}
	return s.Settings.Read()
}

// effective is the accounts that can be used: Validate's.
func (s *Service) effective() ([]Account, error) {
	entries, err := s.entries()
	if err != nil {
		return nil, err
	}
	valid, _ := Validate(entries, s.env())
	return valid, nil
}

// Effective is the usable accounts (the setting's, validated); the error says the settings could not be read.
func (s *Service) Effective() ([]Account, error) {
	return s.effective()
}

// Folders lists the configuration folders of an agent's accounts, the default folder left out (it is the agent's own).
// Used by what installs files per folder (the guides) and by the companion's session roots: only a folder that is there,
// the developer's, and that others cannot write to is listed, since a guide is written into it and an agent runs what it
// holds.
func (s *Service) Folders(agent Agent) []string {
	accounts, err := s.effective()
	if err != nil {
		return nil
	}
	var rtn []string
	for _, a := range OfAgent(accounts, agent.Id) {
		if a.Folder == "" || slices.Contains(rtn, a.Folder) || !existingFolderUsable(a.Folder) {
			continue
		}
		rtn = append(rtn, a.Folder)
	}
	return rtn
}

// existingFolderUsable: the folder exists and passes the checks of an account's folder.
func existingFolderUsable(folder string) bool {
	info, err := InspectFolder(folder)
	return err == nil && info.Exists && CheckFolderUsable(info) == nil
}

func (s *Service) findAccount(id string) (Account, Agent, error) {
	accounts, err := s.effective()
	if err != nil {
		return Account{}, Agent{}, uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	account, ok := Find(accounts, id)
	if !ok {
		return Account{}, Agent{}, uimsg.Errorf(uimsg.Make("accounts.notFound", "id", id), "no account %q", id)
	}
	agent, _ := FindAgent(account.Agent)
	return account, agent, nil
}

// contextState is the contexts and the context of every workspace, as the contexts' own rules see them.
func (s *Service) contextState(ctx context.Context, workspaces []*waveobj.Workspace) (contexts.State, error) {
	if s.Source.ClientMeta == nil {
		return contexts.State{}, nil
	}
	clientMeta, err := s.Source.ClientMeta(ctx)
	if err != nil {
		return contexts.State{}, err
	}
	metas := make(map[string]waveobj.MetaMapType, len(workspaces))
	for _, ws := range workspaces {
		metas[ws.OID] = ws.Meta
	}
	return contexts.MakeState(clientMeta, metas), nil
}

func (s *Service) allWorkspaces(ctx context.Context) ([]*waveobj.Workspace, error) {
	if s.Source.Workspaces == nil {
		return nil, nil
	}
	return s.Source.Workspaces(ctx)
}

// usedBy lists the workspaces and the contexts that name an account for its agent.
func (s *Service) usedBy(ctx context.Context, agent string, accountId string) (UsedBy, error) {
	var rtn UsedBy
	workspaces, err := s.allWorkspaces(ctx)
	if err != nil {
		return rtn, err
	}
	for _, ws := range workspaces {
		if metaStrings(ws.Meta, WorkspaceMetaKey)[agent] == accountId {
			rtn.Workspaces = append(rtn.Workspaces, Ref{Id: ws.OID, Name: ws.Name})
		}
	}
	state, err := s.contextState(ctx, workspaces)
	if err != nil {
		return rtn, err
	}
	for _, c := range state.UsingAccount(agent, accountId) {
		rtn.Contexts = append(rtn.Contexts, Ref{Id: c.Id, Name: c.Name})
	}
	return rtn, nil
}

// protectedFolders are the folders an account's folder may not lie inside: a workspace's, a project's, a context's. A
// sign-in must never land in a repository. The error says the workspaces or the contexts could not be read: what a
// decision rests on is then unknown, and the caller that decides refuses (a listing may go on with what it has).
func (s *Service) protectedFolders(ctx context.Context) ([]string, error) {
	var rtn []string
	workspaces, err := s.allWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	add := func(folder string) {
		if folder != "" && !slices.Contains(rtn, folder) {
			rtn = append(rtn, folder)
		}
	}
	for _, ws := range workspaces {
		add(ws.Meta.GetString(molten.ProjectMetaKey, ""))
		add(molten.ChosenWorkspaceFolder(ws.Meta))
	}
	state, err := s.contextState(ctx, workspaces)
	if err != nil {
		return rtn, err
	}
	for _, c := range state.Contexts {
		add(c.Folder)
	}
	return rtn, nil
}

func insideAny(folder string, parents []string) bool {
	for _, parent := range parents {
		if molten.CheckPathInside(folder, parent) {
			return true
		}
	}
	return false
}

// accountState is what the sign-in record and the folder say of an account.
func (s *Service) accountState(a Account, agent Agent) (string, string) {
	problem := ""
	key := RecordKey(agent, a)
	if a.Folder == "" {
		if SignInRecorded(s.dataDir(), key) {
			return StateSignedIn, ""
		}
		return StateUnknown, ""
	}
	info, err := InspectFolder(a.Folder)
	switch {
	case err != nil:
		problem = ProblemNotOwned
	case !info.Exists:
		return StateMissingFolder, ""
	case !info.IsDir:
		problem = ProblemNotAFolder
	case !info.Owned:
		problem = ProblemNotOwned
	case info.OthersCanWrite:
		problem = ProblemOthersWrite
	case info.OthersCanRead:
		problem = ProblemOthersRead
	}
	if s.isSigningIn(a.Id) {
		return StateChecking, problem
	}
	if SignInRecorded(s.dataDir(), key) {
		return StateSignedIn, problem
	}
	return StateNotSignedIn, problem
}

func (s *Service) isSigningIn(id string) bool {
	s.signLock.Lock()
	defer s.signLock.Unlock()
	_, ok := s.signing[id]
	return ok
}

func (s *Service) startSigningIn(id string, blockId string) {
	s.signLock.Lock()
	defer s.signLock.Unlock()
	if s.signing == nil {
		s.signing = map[string]string{}
	}
	s.signing[id] = blockId
}

func (s *Service) stopSigningIn(id string) {
	s.signLock.Lock()
	defer s.signLock.Unlock()
	delete(s.signing, id)
}

func (s *Service) info(ctx context.Context, a Account, protected []string, users UsedBy) AccountInfo {
	agent, _ := FindAgent(a.Agent)
	state, problem := s.accountState(a, agent)
	if problem == "" && a.Folder != "" && insideAny(a.Folder, protected) {
		problem = ProblemInsideProject
	}
	return AccountInfo{
		Id: a.Id, Agent: a.Agent, AgentName: agent.Name, Name: a.Name, Folder: a.Folder, Var: agent.Var,
		DefaultFolder: a.Folder == "", CreatedAt: a.CreatedAt, State: state, Problem: problem, UsedBy: users,
		Color: a.Color, Label: a.Label, Icon: a.Icon,
	}
}

// List is every account with its state and what uses it (FR-ACCT-001), the entries of the setting that are not used,
// and what the Accounts block warns of.
func (s *Service) List(ctx context.Context) (ListResult, error) {
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	rtn := ListResult{Agents: []AgentInfo{}, Accounts: []AccountInfo{}, CredentialVars: CredentialVars(os.LookupEnv)}
	entries, err := s.entries()
	// No entry, as for every developer who set up no account: nothing uses one, so the projects, workspaces and contexts
	// are not read (#2702).
	if err != nil || len(entries) == 0 {
		rtn.Unreadable = err != nil
		for _, agent := range Agents() {
			rtn.Agents = append(rtn.Agents, AgentInfo{Id: agent.Id, Name: agent.Name, Var: agent.Var, DefaultFolder: agent.DefaultFolder(s.home())})
		}
		return rtn, nil
	}
	valid, ignored := Validate(entries, s.env())
	valid = ResolveIdentities(valid)
	rtn.Ignored = ignored
	protected, _ := s.protectedFolders(ctx)
	workspaces, wsErr := s.allWorkspaces(ctx)
	var state contexts.State
	if wsErr == nil {
		state, _ = s.contextState(ctx, workspaces)
	}
	for _, agent := range Agents() {
		count := len(OfAgent(valid, agent.Id))
		rtn.Agents = append(rtn.Agents, AgentInfo{
			Id: agent.Id, Name: agent.Name, Var: agent.Var, DefaultFolder: agent.DefaultFolder(s.home()),
			Accounts: count, Active: count >= MinAccounts,
		})
	}
	for _, a := range valid {
		var users UsedBy
		for _, ws := range workspaces {
			if metaStrings(ws.Meta, WorkspaceMetaKey)[a.Agent] == a.Id {
				users.Workspaces = append(users.Workspaces, Ref{Id: ws.OID, Name: ws.Name})
			}
		}
		for _, c := range state.UsingAccount(a.Agent, a.Id) {
			users.Contexts = append(users.Contexts, Ref{Id: c.Id, Name: c.Name})
		}
		rtn.Accounts = append(rtn.Accounts, s.info(ctx, a, protected, users))
	}
	return rtn, nil
}

var slugPattern = regexp.MustCompile(`[^a-z0-9]+`)

// proposedFolder is ~/<the agent's default folder>-<the name as a slug>: .claude-pro, .codex-pro.
func proposedFolder(agent Agent, name string, home string) (string, error) {
	slug := strings.Trim(slugPattern.ReplaceAllString(strings.ToLower(name), "-"), "-")
	if slug == "" {
		return "", uimsg.Errorf(uimsg.Make("accounts.noSlug", "name", name), "no folder name can be made from %q: choose a folder", name)
	}
	return agent.DefaultFolder(home) + "-" + slug, nil
}

// Add makes an account (FR-ACCT-001, FR-ACCT-002): the folder is created readable by the developer only, and the molten
// guides are put in it. The sign-in is a second step (SignInStart).
func (s *Service) Add(ctx context.Context, req AddRequest) (AddResult, error) {
	s.listLock.Lock()
	defer s.listLock.Unlock()
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	agent, ok := FindAgent(req.Agent)
	if !ok {
		return AddResult{}, uimsg.Errorf(uimsg.Make("accounts.unknownAgent", "agent", req.Agent), "%q has no accounts", req.Agent)
	}
	name, err := CleanName(req.Name)
	if err != nil {
		return AddResult{}, uimsg.Errorf(uimsg.Make("accounts.badName"), "%w", err)
	}
	identity, err := requestedIdentity(req.Color, req.Label, req.Icon)
	if err != nil {
		return AddResult{}, err
	}
	entries, err := s.entries()
	if err != nil {
		return AddResult{}, uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	var added []Account
	var defaultAccount *Account
	existing, _ := Validate(entries, s.env())
	if req.DefaultName != "" && !req.DefaultFolder && len(OfAgent(existing, agent.Id)) == 0 {
		defaultName, err := CleanName(req.DefaultName)
		if err != nil {
			return AddResult{}, uimsg.Errorf(uimsg.Make("accounts.badName"), "%w", err)
		}
		defaultIdentity, err := requestedIdentity(req.DefaultColor, req.DefaultLabel, req.DefaultIcon)
		if err != nil {
			return AddResult{}, err
		}
		acc, err := s.makeAccount(agent, defaultName, "", defaultIdentity)
		if err != nil {
			return AddResult{}, err
		}
		defaultAccount = &acc
		added = append(added, acc)
	}
	folder := ""
	if !req.DefaultFolder {
		folder, err = s.chooseFolder(ctx, agent, name, req.Folder)
		if err != nil {
			return AddResult{}, err
		}
	}
	account, err := s.makeAccount(agent, name, folder, identity)
	if err != nil {
		return AddResult{}, err
	}
	added = append(added, account)
	next := append(slices.Clone(entries), added...)
	_, ignored := Validate(next, s.env())
	for _, ig := range ignored {
		if ig.Index >= len(entries) {
			return AddResult{}, rejectionError(ig, agent)
		}
	}
	if folder != "" {
		if err := CreateFolder(folder, req.Restrict); err != nil {
			return AddResult{}, uimsg.Errorf(uimsg.Make("accounts.folderUnusable", "folder", folder), "the folder %s cannot be used: %w", folder, err)
		}
	}
	// The colours given by default are written now, so none changes when another account is added or removed.
	next = MaterializeIdentities(next, s.env(), agent.Id)
	if err := s.Settings.Write(next); err != nil {
		return AddResult{}, fmt.Errorf("the account could not be saved: %w", err)
	}
	account, _ = Find(next, account.Id)
	protected, _ := s.protectedFolders(ctx)
	rtn := AddResult{Account: s.info(ctx, account, protected, UsedBy{})}
	if defaultAccount != nil {
		*defaultAccount, _ = Find(next, defaultAccount.Id)
		info := s.info(ctx, *defaultAccount, protected, UsedBy{})
		rtn.Default = &info
	}
	for _, a := range added {
		if s.SyncGuides != nil {
			s.SyncGuides(a)
		}
	}
	return rtn, nil
}

func (s *Service) makeAccount(agent Agent, name string, folder string, identity Account) (Account, error) {
	newId := s.NewId
	if newId == nil {
		newId = MakeId
	}
	id, err := newId()
	if err != nil {
		return Account{}, err
	}
	return Account{
		Id: id, Agent: agent.Id, Name: name, Folder: folder, CreatedAt: s.now().UnixMilli(),
		Color: identity.Color, Label: identity.Label, Icon: identity.Icon,
	}, nil
}

// requestedIdentity checks the identity a request names: a part left empty is the default's, and a part that is no colour
// of the palette, no label of 1 to 3 characters and no icon of the list is refused (no free colour can be typed).
func requestedIdentity(color string, label string, icon string) (Account, error) {
	var rtn Account
	if color != "" {
		if !ValidColor(color) {
			return rtn, uimsg.Errorf(uimsg.Make("accounts.badColor"), "%q is no colour of the account palette", color)
		}
		rtn.Color = color
	}
	if strings.TrimSpace(label) != "" {
		clean, err := CleanLabel(label)
		if err != nil {
			return rtn, uimsg.Errorf(uimsg.Make("accounts.badLabel"), "%w", err)
		}
		rtn.Label = clean
	}
	if icon != "" {
		if !ValidIcon(icon) {
			return rtn, uimsg.Errorf(uimsg.Make("accounts.badIcon"), "%q is no icon of the list", icon)
		}
		rtn.Icon = icon
	}
	return rtn, nil
}

// chooseFolder is the folder of a new account: the one typed, or the proposed one, absolute and clean, not inside a
// project, workspace or context folder.
func (s *Service) chooseFolder(ctx context.Context, agent Agent, name string, typed string) (string, error) {
	home := s.home()
	if strings.TrimSpace(typed) == "" {
		proposed, err := proposedFolder(agent, name, home)
		if err != nil {
			return "", err
		}
		typed = proposed
	}
	folder, err := ExpandFolder(typed, home)
	if err != nil {
		return "", uimsg.Errorf(uimsg.Make("accounts.badFolder", "folder", typed), "%q cannot be the folder of an account: %w", typed, err)
	}
	protected, err := s.protectedFolders(ctx)
	if err != nil {
		return "", uimsg.Errorf(uimsg.Make("accounts.workspacesUnreadable"), "the workspaces could not be read, so MoltenTerm cannot tell whether %s is inside a project: %w", folder, err)
	}
	if insideAny(folder, protected) {
		return "", uimsg.Errorf(uimsg.Make("accounts.insideProject", "folder", folder), "%s is inside a workspace or project folder: a sign-in must not land in a repository", folder)
	}
	info, err := InspectFolder(folder)
	if err != nil {
		return "", uimsg.Errorf(uimsg.Make("accounts.folderUnusable", "folder", folder), "the folder %s cannot be read: %w", folder, err)
	}
	if err := CheckFolderUsable(info); err != nil {
		return "", uimsg.Errorf(uimsg.Make("accounts.folderUnusable", "folder", folder), "the folder %s cannot be used: %w", folder, err)
	}
	return folder, nil
}

// rejectionError words why Validate left the new entry out.
func rejectionError(ig Ignored, agent Agent) error {
	switch ig.Code {
	case IgnoredDuplicateName:
		return uimsg.Errorf(uimsg.Make("accounts.nameTaken", "name", ig.Name, "agent", agent.Name), "%s already has an account named %q", agent.Name, ig.Name)
	case IgnoredDuplicateFolder:
		if ig.Folder == "" {
			return uimsg.Errorf(uimsg.Make("accounts.defaultNamed", "agent", agent.Name), "the default folder of %s already has an account", agent.Name)
		}
		return uimsg.Errorf(uimsg.Make("accounts.folderTaken", "folder", ig.Folder), "another account already uses %s", ig.Folder)
	case IgnoredDefaultFolder:
		return uimsg.Errorf(uimsg.Make("accounts.defaultFolder", "agent", agent.Name), "the default folder of %s is its own account: name it instead", agent.Name)
	case IgnoredBadName:
		return uimsg.Errorf(uimsg.Make("accounts.badName"), "an account name has %d to %d characters and no slash", MinNameRunes, MaxNameRunes)
	case IgnoredBadFolder:
		return uimsg.Errorf(uimsg.Make("accounts.badFolder", "folder", ig.Folder), "%q cannot be the folder of an account", ig.Folder)
	case IgnoredTooMany:
		return uimsg.Errorf(uimsg.Make("accounts.tooMany"), "there are too many accounts")
	}
	return uimsg.Errorf(uimsg.Make("accounts.refused", "name", ig.Name), "the account %q cannot be added (%s)", ig.Name, ig.Code)
}

// Rename changes an account's name; its id, so the bindings, stays.
func (s *Service) Rename(ctx context.Context, req RenameRequest) (AccountInfo, error) {
	s.listLock.Lock()
	defer s.listLock.Unlock()
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	name, err := CleanName(req.Name)
	if err != nil {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.badName"), "%w", err)
	}
	entries, err := s.entries()
	if err != nil {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	at := slices.IndexFunc(entries, func(a Account) bool { return a.Id == req.Id })
	if at < 0 {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.notFound", "id", req.Id), "no account %q", req.Id)
	}
	next := slices.Clone(entries)
	next[at].Name = name
	_, ignored := Validate(next, s.env())
	agent, _ := FindAgent(next[at].Agent)
	for _, ig := range ignored {
		if ig.Index == at {
			return AccountInfo{}, rejectionError(ig, agent)
		}
	}
	if err := s.Settings.Write(next); err != nil {
		return AccountInfo{}, fmt.Errorf("the account could not be saved: %w", err)
	}
	return s.infoOf(ctx, next, next[at].Id), nil
}

// infoOf is an account of a list as the window shows it, with its effective identity and what uses it.
func (s *Service) infoOf(ctx context.Context, entries []Account, id string) AccountInfo {
	valid, _ := Validate(entries, s.env())
	account, _ := Find(ResolveIdentities(valid), id)
	users, _ := s.usedBy(ctx, account.Agent, account.Id)
	protected, _ := s.protectedFolders(ctx)
	return s.info(ctx, account, protected, users)
}

// SetIdentity changes an account's colour, label and icon (FR-ACCT-015); its id, so the bindings, stays. The colour is
// one of the palette, the label has 1 to 3 characters and is kept while an icon replaces it, the icon is one of the list.
func (s *Service) SetIdentity(ctx context.Context, req IdentityRequest) (AccountInfo, error) {
	s.listLock.Lock()
	defer s.listLock.Unlock()
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	if !ValidColor(req.Color) {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.badColor"), "%q is no colour of the account palette", req.Color)
	}
	label, err := CleanLabel(req.Label)
	if err != nil {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.badLabel"), "%w", err)
	}
	if req.Icon != "" && !ValidIcon(req.Icon) {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.badIcon"), "%q is no icon of the list", req.Icon)
	}
	entries, err := s.entries()
	if err != nil {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	at := slices.IndexFunc(entries, func(a Account) bool { return a.Id == req.Id })
	if at < 0 {
		return AccountInfo{}, uimsg.Errorf(uimsg.Make("accounts.notFound", "id", req.Id), "no account %q", req.Id)
	}
	// The other accounts of the agent keep the colour they show now, whichever one is picked here.
	next := MaterializeIdentities(entries, s.env(), entries[at].Agent)
	next[at].Color, next[at].Label, next[at].Icon = req.Color, label, req.Icon
	if err := s.Settings.Write(next); err != nil {
		return AccountInfo{}, fmt.Errorf("the account could not be saved: %w", err)
	}
	return s.infoOf(ctx, next, req.Id), nil
}

// Remove forgets an account. The folder stays on disk with what the agent keeps in it (FR-ACCT-001): MoltenTerm only
// stops listing it. While a workspace or a context uses the account, nothing changes until the request names what they
// use instead, so none falls back to another account by itself.
func (s *Service) Remove(ctx context.Context, req RemoveRequest) (RemoveResult, error) {
	s.listLock.Lock()
	defer s.listLock.Unlock()
	s.bindLock.Lock()
	defer s.bindLock.Unlock()
	ctx, cancel := withReadTimeout(ctx)
	defer cancel()
	entries, err := s.entries()
	if err != nil {
		return RemoveResult{}, uimsg.Errorf(uimsg.Make("accounts.unreadable"), "the accounts could not be read: %w", err)
	}
	at := slices.IndexFunc(entries, func(a Account) bool { return a.Id == req.Id })
	if at < 0 {
		return RemoveResult{}, uimsg.Errorf(uimsg.Make("accounts.notFound", "id", req.Id), "no account %q", req.Id)
	}
	account := entries[at]
	agent, _ := FindAgent(account.Agent)
	users, err := s.usedBy(ctx, account.Agent, account.Id)
	if err != nil {
		return RemoveResult{}, fmt.Errorf("what uses the account could not be read: %w", err)
	}
	if !users.Empty() {
		if req.Replacement == "" {
			return RemoveResult{InUse: users, Folder: account.Folder}, nil
		}
		replacement, err := s.checkReplacement(account, req.Replacement, entries)
		if err != nil {
			return RemoveResult{}, err
		}
		if err := s.replaceUses(ctx, account, users, replacement); err != nil {
			return RemoveResult{}, err
		}
	}
	// The accounts that stay keep the colour they show now: a colour that was theirs by default is written before the
	// account that came before them is gone.
	next := slices.Delete(MaterializeIdentities(entries, s.env(), account.Agent), at, at+1)
	if err := s.Settings.Write(next); err != nil {
		return RemoveResult{}, fmt.Errorf("the account could not be removed: %w", err)
	}
	if err := ClearSignIn(s.dataDir(), RecordKey(agent, account)); err != nil {
		return RemoveResult{}, fmt.Errorf("the account was removed, its record was not: %w", err)
	}
	return RemoveResult{Removed: true, Folder: account.Folder}, nil
}

// checkReplacement validates what takes the place of a removed account and returns it as a binding value: an account id
// of the same agent, AccountDefault, or "" for ReplaceInherit.
func (s *Service) checkReplacement(removed Account, replacement string, entries []Account) (string, error) {
	switch replacement {
	case ReplaceInherit:
		return "", nil
	case AccountDefault:
		return AccountDefault, nil
	}
	valid, _ := Validate(entries, s.env())
	other, ok := Find(valid, replacement)
	if !ok || other.Agent != removed.Agent || other.Id == removed.Id {
		return "", uimsg.Errorf(uimsg.Make("accounts.badReplacement", "value", replacement), "%q cannot take the place of the account: choose another account of the same agent, the default folder, or none", replacement)
	}
	return replacement, nil
}

// replaceUses moves the workspaces and the contexts that use an account to its replacement.
func (s *Service) replaceUses(ctx context.Context, account Account, users UsedBy, replacement string) error {
	for _, ref := range users.Workspaces {
		if err := s.setWorkspaceAccount(ctx, ref.Id, account.Agent, replacement); err != nil {
			return err
		}
	}
	if len(users.Contexts) > 0 {
		if s.Writer.ApplyContexts == nil {
			return fmt.Errorf("the contexts cannot be written")
		}
		_, err := s.Writer.ApplyContexts(ctx, func(state contexts.State) (contexts.State, []string, error) {
			next, _ := state.ReplaceAccount(account.Agent, account.Id, replacement)
			return next, nil, nil
		})
		if err != nil {
			return fmt.Errorf("the contexts could not be changed: %w", err)
		}
	}
	return nil
}

// setWorkspaceAccount sets or drops (value "") a workspace's account for an agent, keeping its other agents'.
func (s *Service) setWorkspaceAccount(ctx context.Context, workspaceId string, agent string, value string) error {
	if s.Source.Workspace == nil || s.Writer.UpdateWorkspaceMeta == nil {
		return fmt.Errorf("the workspaces cannot be written")
	}
	ws, err := s.Source.Workspace(ctx, workspaceId)
	if err != nil || ws == nil {
		return uimsg.Errorf(uimsg.Make("accounts.workspaceNotFound", "id", workspaceId), "no workspace %q", workspaceId)
	}
	current := metaStrings(ws.Meta, WorkspaceMetaKey)
	if value == "" {
		delete(current, agent)
	} else {
		if current == nil {
			current = map[string]string{}
		}
		current[agent] = value
	}
	var stored any
	if len(current) > 0 {
		m := make(map[string]any, len(current))
		for k, v := range current {
			m[k] = v
		}
		stored = m
	}
	return s.Writer.UpdateWorkspaceMeta(ctx, workspaceId, waveobj.MetaMapType{WorkspaceMetaKey: stored})
}
