package wire

import (
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/settings"
)

// Personal holds an account's own Dream choices.
type Personal plugin.DreamSettings

// Unseen is the number of waiting cards of kind Dream stops at; 0 never stops.
func (p Personal) Unseen(rules Settings, kind string) int {
	if kind == "video" {
		return min(p.PauseAfterUnseenVideos, rules.UnseenLimit)
	}
	return min(p.PauseAfterUnseenImages, rules.UnseenLimit)
}

// AccountState holds the account's saved settings and, read with the policy, the settings Dream
// follows: the administrator's override and unseen limit apply when read and are never saved.
type AccountState struct {
	// Paused is whether Dream is stopped for the account: by its pause, or by the administrator's
	// override turning Dream off for everyone.
	Paused bool `json:"paused"`
	// Held is an administrator's pause of Dream for every account, which leaves Paused as it is.
	Held   bool   `json:"held"`
	Status string `json:"status"`
	Error  string `json:"error"`
	// ResumesAt is when a waiting Dream resumes, in Unix milliseconds, or 0 when unknown.
	ResumesAt int64    `json:"resumesAt"`
	Settings  Personal `json:"settings"`
	// Defaults are the settings an account that never chose has, for Settings' Use Default.
	Defaults  Personal              `json:"defaults"`
	Effective Personal              `json:"effective"`
	Version   int64                 `json:"-"`
	Work      settings.WorkDefaults `json:"-"`
	// OwnPause is the account's saved pause; TurnedOff is whether the override turns Dream off.
	OwnPause, TurnedOff bool `json:"-"`
	// CloudAllowed is whether cloud generation is available to the account.
	CloudAllowed bool `json:"-"`
	// OwnLimits are the account's own daily limits.
	OwnLimits Allocation `json:"-"`
}

// Stopped reports whether Dream starts nothing for the account: paused for it or for everyone.
func (a AccountState) Stopped() bool { return a.Paused || a.Held }

// Makes reports whether the account has Dream make kind: a daily limit of 0 turns it off.
func (a AccountState) Makes(rules Settings, kind string) bool {
	return a.OwnLimits.Of(rules, kind) > 0
}

// Follow applies the policy to the account's own pause and settings.
func (a *AccountState) Follow(rules Settings) {
	a.Effective = a.Settings.within(rules)
	a.TurnedOff = rules.Override == "off"
	a.Paused = a.TurnedOff || a.OwnPause
}

// within is the settings as the policy lets Dream follow them.
func (p Personal) within(rules Settings) Personal {
	p.PauseAfterUnseenImages, p.PauseAfterUnseenVideos = p.Unseen(rules, "image"), p.Unseen(rules, "video")
	return p
}

// Limits are the administrator's limits a person's settings keep within.
type Limits struct {
	ImageLimit  int `json:"imageLimit"`
	VideoLimit  int `json:"videoLimit"`
	UnseenLimit int `json:"unseenLimit"`
}

// StateView is Dream's status as its screens and tools show it.
type StateView struct {
	AccountState
	Locked     []string         `json:"locked"`
	Limits     Limits           `json:"limits"`
	Ready      int              `json:"ready"`
	Pending    int              `json:"pending"`
	Counts     DeckCounts       `json:"counts"`
	Allocation Allocation       `json:"allocation"`
	LastVisit  *int64           `json:"lastVisit"`
	Image      Quota            `json:"image"`
	Video      Quota            `json:"video"`
	ResetsAt   time.Time        `json:"resetsAt"`
	Today      map[string]Split `json:"today"`
	Cloud      *CloudStatus     `json:"cloud"`
}

// CloudStatus is what Dream made in the cloud today and, while it keeps to local models, when the
// provider's quota resets, where known.
type CloudStatus struct {
	Today    int        `json:"today"`
	Held     bool       `json:"held"`
	ResetsAt *time.Time `json:"resetsAt,omitempty"`
}

// Split is how much of what Dream made was new, a comparison or asked for (core.Category).
type Split struct {
	New        int `json:"new"`
	Comparison int `json:"comparison"`
	Asked      int `json:"asked"`
}

type PausedState struct {
	Paused bool `json:"paused"`
}

// Idle is how long the queue stays idle before Dream makes anything.
func (p Settings) Idle() time.Duration { return time.Duration(p.IdleMinutes) * time.Minute }

type Allocation struct {
	ImageLimit *int `json:"imageLimit"`
	VideoLimit *int `json:"videoLimit"`
}

// Of is how many of kind the account may make in a day: its own limit within the administrator's.
func (a Allocation) Of(rules Settings, kind string) int {
	limit, own := rules.ImageLimit, a.ImageLimit
	if kind == "video" {
		limit, own = rules.VideoLimit, a.VideoLimit
	}
	if own != nil {
		return min(limit, *own)
	}
	return limit
}

type Quota struct {
	Limit   int `json:"limit"`
	Ceiling int `json:"ceiling"`
	// Lent is how much of today's video limit images have while many videos wait unseen.
	Lent     int `json:"lent"`
	Used     int `json:"used"`
	Admitted int `json:"admitted"`
}

func (q Quota) Available() int {
	return max(0, min(q.Limit-q.Used, q.Ceiling-q.Admitted))
}

type KindForm struct {
	Kind string `json:"kind"`
}

// QuotaChange is an account's new daily allocation, or a kind's count started afresh.
type QuotaChange struct {
	Allocation *Allocation `json:"allocation,omitempty"`
	Kind       string      `json:"kind,omitempty"`
	Quota      *Quota      `json:"quota,omitempty"`
}

type Settings struct {
	StopsCloud int    `yaml:"stops-cloud-at" min:"0" max:"100" needs:"cloud" doc:"Quota percent; then local only." default:"50" app:"true"`
	ImageLimit int    `yaml:"daily-limit-images" min:"0" max:"10000" doc:"Per account; 0 makes none." default:"200" app:"true"`
	VideoLimit int    `yaml:"daily-limit-videos" min:"0" max:"10000" doc:"Per account; 0 makes none." default:"100" app:"true"`
	Window     string `yaml:"window" options:"hours" doc:"When Dream may run." default:"00:00-00:00" app:"true"`
	// Override forces Dream on or off for every account; empty leaves each account's choice.
	Override        string `yaml:"override" options:"values:on,off" doc:"On or off for everyone; unset, each chooses." example:"off" app:"true"`
	UnseenLimit     int    `yaml:"unseen-limit" min:"0" max:"2000" doc:"Highest anyone can choose; 0 never." default:"1000" app:"true"`
	IdleMinutes     int    `yaml:"idle-minutes" min:"0" max:"120" doc:"Idle time before Dream starts." default:"10" app:"true"`
	QualitySteering bool   `yaml:"quality-steering" doc:"Uses Dream's checks to draw poor models less." default:"true" app:"true"`
}
