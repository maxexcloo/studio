package wire

// Estimate is about how many items Dream makes in a day's hours, for everyone it runs for.
type Estimate struct {
	Images int `json:"images"`
	Videos int `json:"videos"`
	// Accounts is how many accounts Dream runs for.
	Accounts int `json:"accounts"`
	// Known is false while Dream has made too little lately to tell.
	Known bool `json:"known"`
	// Upkeep is whether the hours meet Upkeep's, whose work goes first.
	Upkeep bool `json:"upkeep"`
}

// Morning is Morning Picks: Dream's best new results since the summary before, what it learnt and
// the models whose results earned no likes. It is empty when nothing is new, and its cards are those
// still to judge.
type Morning struct {
	BuiltAt int64          `json:"builtAt"`
	Cards   []Card         `json:"cards"`
	Learnt  []Lesson       `json:"learnt"`
	Unliked []UnlikedModel `json:"unliked"`
}

// Lesson is a model, LoRA or tag that won a comparison, or was liked more or less than the rest.
type Lesson struct {
	Kind      string `json:"kind"`
	Name      string `json:"name"`
	ModelName string `json:"modelName,omitempty"`
	// Strength is a LoRA's strength that won, 0 otherwise.
	Strength float64 `json:"strength,omitempty"`
	// Liked of Decided are its ratings, both 0 for one learnt from a comparison.
	Liked   int `json:"liked"`
	Decided int `json:"decided"`
}

type UnlikedModel struct {
	Model     string `json:"model"`
	ModelName string `json:"modelName,omitempty"`
	Results   int    `json:"results"`
	TookMS    int64  `json:"tookMs"`
}

// KindCount counts the Dream feed's cards and, apart, the comparisons ready to judge; Failed
// counts both, as Retry makes both again.
type KindCount struct {
	Ready       int `json:"ready"`
	Pending     int `json:"pending"`
	Failed      int `json:"failed"`
	Comparisons int `json:"comparisons"`
	// Error is why the newest failed card failed.
	Error string `json:"error,omitempty"`
}

type DeckCounts struct {
	Image KindCount `json:"image"`
	Video KindCount `json:"video"`
}

type Visited struct {
	Since *int64 `json:"since"`
}

// LikeRate is how many of a model's, LoRA's or caption tag's liked and passed results were liked.
// Accepted results count for neither.
type LikeRate struct {
	Name string `json:"name"`
	// ModelName is a model as people read it.
	ModelName string `json:"modelName,omitempty"`
	Liked     int    `json:"liked"`
	Decided   int    `json:"decided"`
	// Strength is the strength comparisons favour for a LoRA, 0 without one.
	Strength float64 `json:"strength,omitempty"`
}

// Sameness holds the most repeated of an account's latest liked and made images, where each has
// come to look more alike than those before.
type Sameness struct {
	Likes   []int64 `json:"likes"`
	Results []int64 `json:"results"`
}

// SourceRate is what became of the judged results of one kind's cards from one source (Card.Source).
type SourceRate struct {
	Kind   string `json:"kind"`
	Source string `json:"source"`
	Cards  int    `json:"cards"`
	// Liked, Accepted and Disliked are the person's own verdicts; SetAside is what Dream discarded itself.
	Liked    int `json:"liked"`
	Accepted int `json:"accepted"`
	Disliked int `json:"disliked"`
	SetAside int `json:"setAside"`
}

type SourceRates struct {
	Sources []SourceRate `json:"sources"`
}

type LikeRates struct {
	Profiles []LikeRate `json:"profiles"`
	LoRAs    []LikeRate `json:"loras"`
	Tags     []LikeRate `json:"tags"`
	// Learnt holds what comparisons taught, by model, LoRA, strength and guidance.
	Learnt map[string]float64 `json:"learnt"`
	Alike  Sameness           `json:"alike"`
}

type Withdrawn struct {
	Withdrawn int `json:"withdrawn"`
}
