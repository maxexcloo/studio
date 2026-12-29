package wire

// Feedback is a card verdict: keep (Accept), like or dislike, or a comparison's tie, neither,
// winner or rate. Members decides each result on its own: keep, like, dislike or pass (discard);
// Reason says why a dislike or discard happened.
type Feedback struct {
	Named
	Action   string            `json:"action"`
	WinnerID int64             `json:"winnerId,omitempty"`
	Ratings  map[int64]float64 `json:"ratings,omitempty"`
	Members  map[int64]string  `json:"members,omitempty"`
	Reasons  map[int64]string  `json:"reasons,omitempty"`
	Reason   string            `json:"reason,omitempty"`
	// CharacterID is the character the person saved from a character card themselves, by Edit First.
	CharacterID int64 `json:"characterId,omitempty"`
}

type MemberForm struct {
	Named
	MediaID int64 `json:"mediaId,omitempty"`
}

type VariationsForm struct {
	MemberForm
	Count int `json:"count"`
}

type Deleted struct {
	Deleted int `json:"deleted"`
}
