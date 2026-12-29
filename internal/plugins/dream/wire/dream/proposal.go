package wire

// Proposal is a change Dream or a chat suggests in the Inbox: a new project (project), a brief
// edit (brief) or a project's pacing (pacing). Draft is the project as accepting would leave it.
type Proposal struct {
	ID        int64        `json:"id"`
	Kind      string       `json:"kind"`
	Title     string       `json:"title"`
	Why       string       `json:"why,omitempty"`
	ProjectID *int64       `json:"projectId,omitempty"`
	Draft     ProjectInput `json:"draft"`
	Evidence  []int64      `json:"evidence"`
	Status    string       `json:"status"`
	Reason    string       `json:"reason,omitempty"`
	CreatedAt int64        `json:"createdAt"`
	AppliedID *int64       `json:"appliedId,omitempty"`
	// GoesAt is when a waiting suggestion counts as declined, unanswered.
	GoesAt int64 `json:"goesAt,omitempty"`
	// Examples are pictures a new project's brief holds, and Scope says what it fixes and leaves open.
	Examples []string `json:"examples,omitempty"`
	Scope    string   `json:"scope,omitempty"`
	// MergeID is the project a merge folds into ProjectID's, archiving it.
	MergeID    *int64 `json:"mergeId,omitempty"`
	AppliedRev *int64 `json:"-"`
	Key        string `json:"-"`
	By         string `json:"-"`
}

// ProposalChange is a suggestion made or decided, or how many were cleared.
type ProposalChange struct {
	ID      int64  `json:"id,omitempty"`
	Status  string `json:"status,omitempty"`
	Cleared int64  `json:"cleared,omitempty"`
}

type ProposalList struct {
	Proposals []Proposal `json:"proposals"`
}

type ProposalForm struct {
	Named
	Action string        `json:"action"`
	Reason string        `json:"reason,omitempty"`
	Draft  *ProjectInput `json:"draft,omitempty"`
}

type InboxReason struct {
	Reason string `json:"reason,omitempty"`
}

type Dismissed struct {
	Dismissed int `json:"dismissed"`
	// IDs are the suggestions dismissed, each of which can be undone.
	IDs []int64 `json:"ids"`
}
