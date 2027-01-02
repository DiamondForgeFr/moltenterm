// Copyright 2026, DiamondForge
// SPDX-License-Identifier: AGPL-3.0-only

package termupdate

// Why a message of the outbox has not left, and what ends the wait (#3212). Every reason for which a path of this package types
// nothing is here: a message never stands still with no word and no way out (TestEveryReasonHasItsWayOut). The words are the
// windows' (conversation.outbox.* in the locales), which know the agent's first name. Every one of them can be cancelled.

const (
	// OutWaits: it goes by itself. OutRepairs: MoltenTerm puts things right, and it goes by itself. OutAsks: the writer decides.
	OutWaits   = "waits"
	OutRepairs = "repairs"
	OutAsks    = "asks"

	// What the writer may answer, next to cancelling. OutSend: send it again. OutAnyway: send it, and lose what the words name.
	OutSend   = "send"
	OutAnyway = "anyway"

	// InputReasonAgentList: the keyboard is in the list of agents under the prompt, where Enter opens one of them.
	InputReasonAgentList = "agentlist"
	// InputReasonUnproven: Enter was pressed, or may have been, and nothing tells that the agent got the message.
	InputReasonUnproven = "unproven"
	// InputReasonHeld: the agent has it, in its own queue, and reads it between two steps.
	InputReasonHeld = "held"
	// InputReasonShared: the agent's queue holds a message written elsewhere too, and the key that takes one back takes them all.
	InputReasonShared = "queueshared"
	// InputReasonNotKept: the disk does not take what MoltenTerm writes, and a message that left could be sent twice after a stop.
	InputReasonNotKept = "notkept"
	// InputReasonImageTurn: pasted during a turn, an image of the message was not in the prompt when MoltenTerm read it again.
	InputReasonImageTurn = "imageturn"
	// InputReasonOtherSession: the agent shows another conversation than the one the message was written in.
	InputReasonOtherSession = "othersession"
	// InputReasonNoAnswer: the agent answered none of the keys that read its prompt.
	InputReasonNoAnswer = "noanswer"
	// InputReasonForeign: the message came in a file that MoltenTerm did not write.
	InputReasonForeign = "foreign"

	// outCancelled: the writer took the message back while it was being typed. It is never shown.
	outCancelled = "cancelled"
)

// outReason: Ends says what ends the wait, for OutWaits and OutRepairs. Act is OutSend or OutAnyway, "" where the message itself
// must change. Stuck: the words say that it has not left, and why, in two lines.
type outReason struct {
	Way   string
	Ends  string
	Act   string
	Stuck bool
}

var outReasons = map[string]outReason{
	// Another program, another hand, or the agent itself has the terminal for a moment.
	InputReasonWorking:        {Way: OutWaits, Ends: "the turn ends"},
	InputReasonWaiting:        {Way: OutWaits, Ends: "the developer answers"},
	InputReasonRequestPending: {Way: OutWaits, Ends: "the developer answers"},
	InputReasonMenuOpen:       {Way: OutWaits, Ends: "the menu is closed, in the conversation"},
	InputReasonHeld:           {Way: OutWaits, Ends: "the agent reads it between two steps"},
	InputReasonShared:         {Way: OutWaits, Ends: "the agent reads it between two steps"},
	InputReasonBusy:           {Way: OutWaits, Ends: "MoltenTerm's other keys are typed"},
	InputReasonUnsettled:      {Way: OutWaits, Ends: "the agent tells its state"},
	InputReasonNoAgent:        {Way: OutWaits, Ends: "the agent is started again"},
	InputReasonTerminalGone:   {Way: OutWaits, Ends: "the agent is started again"},
	InputReasonUnavailable:    {Way: OutWaits, Ends: "the terminal takes keys", Stuck: true},
	InputReasonNotForeground:  {Way: OutWaits, Ends: "the other program ends", Stuck: true},
	InputReasonTyping:         {Way: OutWaits, Ends: "nobody types for three seconds"},
	InputReasonEditorOpen:     {Way: OutWaits, Ends: "the editor is closed", Stuck: true},
	InputReasonAgentList:      {Way: OutRepairs, Ends: "the Up key brought the keyboard back to the prompt", Stuck: true},
	InputReasonImageReading:   {Way: OutWaits, Ends: "the session is read"},
	InputReasonImageTurn:      {Way: OutWaits, Ends: "the turn ends"},
	InputReasonNotKept:        {Way: OutWaits, Ends: "the disk takes what MoltenTerm writes", Stuck: true},

	// What is in the prompt is brought to the field, or is MoltenTerm's own: it empties the prompt itself.
	InputReasonLeftover:    {Way: OutRepairs, Ends: "the turn ends: the prompt is then emptied"},
	InputReasonPromptBusy:  {Way: OutRepairs, Ends: "the prompt is read at a next try", Stuck: true},
	InputReasonPromptStuck: {Way: OutRepairs, Ends: "the prompt is emptied at a next try", Stuck: true},
	// A space after the mention closes the agent's list of files.
	InputReasonMentionEnd: {Way: OutRepairs, Ends: "a space is added"},

	// Something the developer wrote would be lost: only they say so.
	InputReasonHumanDraft:    {Way: OutAsks, Act: OutAnyway},
	InputReasonRestored:      {Way: OutAsks, Act: OutAnyway},
	InputReasonUnknownPrompt: {Way: OutAsks, Act: OutAnyway},
	InputReasonShellMode:     {Way: OutAsks, Act: OutAnyway},
	InputReasonClearUnsafe:   {Way: OutAsks, Act: OutAnyway},
	InputReasonPromptImage:   {Way: OutAsks, Act: OutAnyway},
	InputReasonOtherRun:      {Way: OutAsks, Act: OutSend},
	InputReasonUnproven:      {Way: OutAsks, Act: OutSend},
	InputReasonImageMissing:  {Way: OutAsks, Act: OutSend},
	InputReasonOtherSession:  {Way: OutAsks, Act: OutSend},
	InputReasonNoAnswer:      {Way: OutAsks, Act: OutSend},
	InputReasonForeign:       {Way: OutAsks, Act: OutSend},

	// The message itself: told before it leaves the field, or here when only the agent's session could tell.
	InputReasonTooLong:       {Way: OutAsks},
	InputReasonSlashStart:    {Way: OutAsks},
	InputReasonModeStart:     {Way: OutAsks},
	InputReasonShellText:     {Way: OutAsks},
	InputReasonNotYet:        {Way: OutAsks},
	InputReasonImageGone:     {Way: OutAsks},
	InputReasonImageUnsafe:   {Way: OutAsks},
	InputReasonImageBase:     {Way: OutAsks},
	InputReasonImageCommand:  {Way: OutAsks},
	InputReasonImageTooMany:  {Way: OutAsks},
	InputReasonUnknownAction: {Way: OutAsks},
	// Of the field or of the command bar, which no message of the outbox meets.
	InputReasonOutboxFull:    {Way: OutAsks},
	InputReasonDraftChanged:  {Way: OutAsks},
	InputReasonDraft:         {Way: OutAsks},
	InputReasonEffortUnknown: {Way: OutAsks},
}

// outReasonOf: a reason nobody decided about is asked about, and never makes a message wait in silence.
func outReasonOf(reason string) outReason {
	if r, ok := outReasons[reason]; ok {
		return r
	}
	return outReason{Way: OutAsks, Act: OutSend}
}

// clearsPrompt: the writer agreed that the prompt is emptied.
func clearsPrompt(agreed string) bool {
	switch agreed {
	case InputReasonHumanDraft, InputReasonRestored, InputReasonUnknownPrompt, InputReasonShellMode, InputReasonClearUnsafe:
		return true
	}
	return false
}
