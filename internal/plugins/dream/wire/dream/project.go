package wire

import (
	"encoding/json"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/radiance"
)

// Cast is who a project's people are: saved characters, by ID. A deleted character's ID stays, naming no
// one, so the project's history reads as it was.
type Cast struct {
	Characters []int64 `json:"characters,omitempty"`
}

type Brief struct {
	Description string `json:"description"`
	Styles      string `json:"styles,omitempty"`
	Avoid       string `json:"avoid,omitempty"`
	// LoRAs are the project's favourite LoRAs, best first.
	LoRAs []string `json:"loras,omitempty"`
	// Cast is the project's people as a model reads them (CastLines), where one is told of them.
	Cast []string `json:"-"`
}

// Span bounds a number a project's requests keep to.
type Span struct {
	Min *float64 `json:"min,omitempty"`
	Max *float64 `json:"max,omitempty"`
}

// Constraints are the request settings a project's cards keep to: a list allows only its values
// and an empty one any; NoLoRAs runs without LoRAs. A clip's length is
// limited in seconds, as Radiance requests have no frames field. Recipes names the saved recipes
// the project's own ideas run on, within its other limits.
type Constraints struct {
	Recipes     []string        `json:"recipes,omitempty"`
	Models      []string        `json:"models,omitempty"`
	Aspects     []string        `json:"aspects,omitempty"`
	Resolutions Sizes           `json:"resolutions,omitzero"`
	LoRAs       []string        `json:"loras,omitempty"`
	NoLoRAs     bool            `json:"noLoras,omitempty"`
	Transparent *bool           `json:"transparent,omitempty"`
	Ranges      map[string]Span `json:"ranges,omitempty"`
}

// Allows reports whether a project's cards may load a LoRA.
func (c Constraints) Allows(lora string) bool {
	return !c.NoLoRAs && (len(c.LoRAs) == 0 || slices.Contains(c.LoRAs, lora))
}

// RunsOn reports whether a project's cards may run on any of models.
func (c Constraints) RunsOn(models []string) bool {
	return len(c.Models) == 0 || slices.ContainsFunc(models, func(m string) bool { return slices.Contains(c.Models, m) })
}

// Sizes are the sizes a project allows for each kind, as WIDTHxHEIGHT.
type Sizes struct {
	Image []string `json:"image,omitempty"`
	Video []string `json:"video,omitempty"`
}

func (s Sizes) Of(kind string) []string {
	if kind == "video" {
		return s.Video
	}
	return s.Image
}

// RangeParams maps a project range to its Radiance request field. Count applies to variations;
// a Dream card's job always makes one result.
var RangeParams = map[string]string{"steps": "num_inference_steps", "cfg": "guidance_scale", "seconds": "seconds", "count": "n"}

var resolution = regexp.MustCompile(`^[1-9][0-9]{1,4}x[1-9][0-9]{1,4}$`)

// Lines is the brief as a model reads it: its description, then its style, what to avoid and its
// people where set.
func (b Brief) Lines() []string {
	lines := []string{"Brief: " + b.Description}
	if b.Styles != "" {
		lines = append(lines, "Style: "+b.Styles)
	}
	if b.Avoid != "" {
		lines = append(lines, "Avoid: "+b.Avoid)
	}
	return append(lines, b.Cast...)
}

// Options are the project settings beyond its name and brief text.
type Options struct {
	LoRAs       []string    `json:"loras,omitempty"`
	Constraints Constraints `json:"constraints"`
	// AnimationTheme is the motion direction for the project's animated images.
	AnimationTheme string `json:"animationTheme,omitempty"`
	TryOff         bool   `json:"tryOff,omitempty"`
	Cast           Cast   `json:"cast,omitzero"`
}

type ProjectStats struct {
	Kept      int      `json:"kept"`
	Liked     int      `json:"liked"`
	Discarded int      `json:"discarded"`
	Missed    int      `json:"missed"`
	Review    *float64 `json:"review"`
	// Share is the project's part of Dream's project turns, from 0 to 1.
	Share float64 `json:"share"`
}

type Project struct {
	ID             int64       `json:"id"`
	Name           string      `json:"name"`
	Brief          Brief       `json:"brief"`
	Constraints    Constraints `json:"constraints"`
	AnimationTheme string      `json:"animationTheme,omitempty"`
	Cast           Cast        `json:"cast,omitzero"`
	// TryOff turns off Add & Try by Itself: what is added to the project is neither installed nor
	// tried by itself.
	TryOff bool `json:"tryOff"`
	// LocalTaste keeps the project's verdicts out of the account's taste.
	LocalTaste bool `json:"localTaste"`
	Favoured   bool `json:"favoured"`
	Enabled    bool `json:"enabled"`
	Archived   bool `json:"archived"`
	// NoModel says none of the models the project allows is left for Dream to use.
	NoModel bool  `json:"noModel"`
	Version int64 `json:"version"`
	Cards   int   `json:"cards"`
	// CoverIDs are the newest results to show on the project card, and Unseen how many ready cards
	// arrived since the visit before this one.
	CoverIDs []int64      `json:"coverIds"`
	Unseen   int          `json:"unseen"`
	Stats    ProjectStats `json:"stats"`
	// Close is, on making a project, the one already most like it, archived ones too.
	Close *CloseProject `json:"close,omitempty"`
}

type CloseProject struct {
	ID       int64  `json:"id"`
	Name     string `json:"name"`
	Archived bool   `json:"archived"`
}

type ProjectInput struct {
	Name           string      `json:"name"`
	Brief          Brief       `json:"brief"`
	Constraints    Constraints `json:"constraints"`
	AnimationTheme string      `json:"animationTheme,omitempty"`
	Cast           Cast        `json:"cast,omitzero"`
	TryOff         bool        `json:"tryOff,omitempty"`
	LocalTaste     bool        `json:"localTaste,omitempty"`
	// Favoured doubles the project's share of project turns.
	Favoured bool  `json:"favoured,omitempty"`
	Enabled  bool  `json:"enabled"`
	Version  int64 `json:"version,omitempty"`
}

// ProjectAction is what was done to a project: saved, archived, restored or its sources changed.
type ProjectAction struct {
	ID     int64  `json:"id"`
	Action string `json:"action"`
}

// MaxDescription is the longest a brief's description may be, in bytes.
const MaxDescription = 8192

func validNames(values []string, limit int) bool {
	return len(values) <= 20 && !slices.ContainsFunc(values, func(v string) bool { return strings.TrimSpace(v) == "" || len(v) > limit })
}

func (f *ProjectInput) Valid() bool {
	f.Name = strings.TrimSpace(f.Name)
	f.Brief.Description = strings.TrimSpace(f.Brief.Description)
	f.Brief.Styles = strings.TrimSpace(f.Brief.Styles)
	f.Brief.Avoid = strings.TrimSpace(f.Brief.Avoid)
	c := f.Constraints
	for name, r := range c.Ranges {
		if RangeParams[name] == "" || (r.Min == nil && r.Max == nil) || (r.Min != nil && (*r.Min < 0 || *r.Min > 10000)) ||
			(r.Max != nil && (*r.Max < 0 || *r.Max > 10000)) || (r.Min != nil && r.Max != nil && *r.Min > *r.Max) {
			return false
		}
	}
	return f.Name != "" && utf8.RuneCountInString(f.Name) <= 100 && f.Brief.Description != "" &&
		len(f.Brief.Description) <= MaxDescription && len(f.Brief.Styles) <= 2048 && len(f.Brief.Avoid) <= 2048 &&
		validNames(f.Brief.LoRAs, 256) && validNames(c.Recipes, 240) && validNames(c.Models, 256) && validNames(c.LoRAs, 256) &&
		!(c.NoLoRAs && len(c.LoRAs) > 0) && validSizes(c.Resolutions.Image) && validSizes(c.Resolutions.Video) &&
		!slices.ContainsFunc(c.Aspects, func(v string) bool { return !slices.Contains(taste.Orientations, v) }) &&
		len(f.AnimationTheme) <= 2048 && len(f.Cast.Characters) <= 20
}

func validSizes(values []string) bool {
	return validNames(values, 16) && !slices.ContainsFunc(values, func(v string) bool { return !resolution.MatchString(v) })
}

func (f ProjectInput) Options() string {
	raw, _ := json.Marshal(Options{LoRAs: f.Brief.LoRAs, Constraints: f.Constraints,
		AnimationTheme: f.AnimationTheme, TryOff: f.TryOff, Cast: f.Cast})
	return string(raw)
}

func (p Project) Input() ProjectInput {
	return ProjectInput{Name: p.Name, Brief: p.Brief, Constraints: p.Constraints,
		AnimationTheme: p.AnimationTheme, Cast: p.Cast, TryOff: p.TryOff, LocalTaste: p.LocalTaste, Favoured: p.Favoured, Enabled: p.Enabled}
}

type ProjectList struct {
	Projects []Project `json:"projects"`
}

type ProjectEdit struct {
	Named
	ProjectInput
}

// ProjectChange is one entry of a project's changes log: who changed it, why, and what it was before.
// Created is the entry for the project's making, and Undone a change since undone, whose Fields
// are what it had changed.
type ProjectChange struct {
	Version  int64        `json:"version"`
	By       string       `json:"by"`
	Why      string       `json:"why,omitempty"`
	At       int64        `json:"at"`
	Fields   []string     `json:"fields"`
	Before   ProjectInput `json:"before"`
	Created  bool         `json:"created,omitempty"`
	Undone   bool         `json:"undone,omitempty"`
	Undoable bool         `json:"undoable"`
}

type ProjectHistory struct {
	Changes []ProjectChange `json:"changes"`
}

// Source is something added to a project from Civitai, Reddit or the gallery: the items imported
// for it (a picture, a video or a post's), or the LoRA or model it brought, and what Studio made of
// it. Removing one keeps what it imported or brought.
type Source struct {
	ID int64 `json:"id"`
	// Kind is image, video, post, lora or model.
	Kind string `json:"kind"`
	// Site is where it came from: gallery, civitai or reddit.
	Site  string `json:"site"`
	Title string `json:"title"`
	Link  string `json:"link,omitempty"`
	// Media are the items imported for it, the first its picture.
	Media []int64 `json:"media"`
	// Name is the LoRA or model's ID here; none for one that isn't installed.
	Name string `json:"name,omitempty"`
	// Picture is the site's picture of a LoRA or model.
	Picture   string `json:"picture,omitempty"`
	Note      string `json:"note"`
	CreatedAt int64  `json:"createdAt"`
}

type SourceInput struct {
	ProjectNamed
	Kind    string  `json:"kind"`
	Site    string  `json:"site"`
	Title   string  `json:"title,omitempty"`
	Link    string  `json:"link,omitempty"`
	Media   []int64 `json:"media,omitempty"`
	Name    string  `json:"name,omitempty"`
	Picture string  `json:"picture,omitempty"`
}

func httpsLink(v string) bool {
	if v == "" {
		return true
	}
	u, err := url.Parse(v)
	return err == nil && u.Scheme == "https" && u.Host != "" && len(v) <= 2048
}

func (f *SourceInput) Valid() bool {
	f.Title, f.Name = strings.TrimSpace(f.Title), strings.TrimSpace(f.Name)
	items := f.Kind == "image" || f.Kind == "video" || f.Kind == "post"
	return slices.Contains([]string{"gallery", "civitai", "reddit"}, f.Site) && utf8.RuneCountInString(f.Title) <= 300 &&
		httpsLink(f.Link) && httpsLink(f.Picture) && len(f.Media) <= 100 && len(f.Name) <= 256 &&
		(items && len(f.Media) > 0 && f.Name == "" || (f.Kind == "lora" || f.Kind == "model") && len(f.Media) == 0)
}

// ProjectNamed is the project whose sources a route works on.
type ProjectNamed struct {
	ID int64 `json:"-" path:"id" label:"project"`
}

type SourceList struct {
	Sources []Source `json:"sources"`
}

// Context is the project's brief as a clip's motion writer reads it, or "" without a project.
func (p *Project) Context() string {
	if p == nil {
		return ""
	}
	return strings.Join(append([]string{"Dream project (" + p.Name + "):"}, p.Brief.Lines()...), "\n")
}

// Within holds a change to the project's brief, or is "" without a project.
func (p *Project) Within() string {
	if p == nil {
		return ""
	}
	return " Stay within its project's brief, keeping any place or activity it names instead: " + radiance.Line(strings.Join(p.Brief.Lines(), " "), 1000)
}

// AttachedChat is a chat attached to a project: Chat keeps its replies to the project's brief,
// and the project's ideas draw on the results liked in it.
type AttachedChat struct {
	ChatID    string `json:"chatId"`
	ProjectID int64  `json:"projectId"`
	Title     string `json:"title"`
}

type AttachedChats struct {
	Chats []AttachedChat `json:"chats"`
}

type ChatNamed struct {
	Chat string `json:"-" path:"chat"`
}

type ChatAttachment struct {
	ChatNamed
	ProjectID int64 `json:"projectId"`
}
