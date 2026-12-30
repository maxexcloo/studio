// Package domains is what Studio's own parts offer each other: Library, the assistant's writing,
// Taste, Dream, Chat, Compare and Shares. Each is an interface its part implements, so a part that
// lacks something another calls doesn't compile. Core holds them, and answers for one that is turned
// off with its No type, so callers never check for nil.
//
// What only an optional plugin adds (Cloud, Civitai, Reddit, MCP) stays a slot in plugin.Services.
package domains

import (
	"context"
	"database/sql"
	"net/http"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// Library is what Library, part of every Studio, offers.
type Library interface {
	// Download starts a file download and tells administrators how it goes.
	Download(ctx context.Context, request agent.Request) (agent.Download, error)
	// Export is Library's route that serves a collection's records (path value kind) as a file.
	Export(http.ResponseWriter, *http.Request, accounts.Account)
}

// Writer is what the assistant, part of every Studio, writes for the rest.
type Writer interface {
	// Shots has the account's text model write a storyboard's shots, and a title for them.
	Shots(ctx context.Context, a accounts.Account, brief ShotBrief) (ShotList, error)
	// Clip puts a shot's prompt in the format its video model takes, as Animate does, and names the
	// text model that wrote it, "" where the prompt runs as it is.
	Clip(ctx context.Context, a accounts.Account, clip ClipBrief) (prompt, writer string, err error)
}

// Taste is what Taste offers: an account's rules and steering, and what it learns from.
type Taste interface {
	// Broken is every word or tag the account never wants that text names, and every one it always
	// wants that text lacks.
	Broken(ctx context.Context, account int64, text string) (never, missing []string, err error)
	// Steering is an account's steering for an area: chats, dream, suggestions or writing.
	Steering(ctx context.Context, account int64, area string) (taste.Steering, error)
	// Applies reports whether an account's taste is on for an area.
	Applies(ctx context.Context, tx *sql.Tx, account int64, area string) (bool, error)
	// Facts are what Radiance's cards and the Library say of models and LoRAs.
	Facts(ctx context.Context) (taste.Facts, error)
	// Inspiration lists an account's best-liked prompts for an area, none while it is off there.
	Inspiration(ctx context.Context, f taste.Facts, account int64, area string) ([]taste.Liked, error)
	// Notes are an account's latest notes on its taste, newest first.
	Notes(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]taste.Note, error)
	// Heard learns from a request in the person's own words, which source names, reporting whether
	// what they keep asking for changed.
	Heard(ctx context.Context, account int64, source, text string) (bool, error)
	// Judged learns from an item outside Studio the account saved (liked) or hid, by its prompt,
	// which source names; Unjudged takes it back.
	Judged(ctx context.Context, tx *sql.Tx, account int64, source, prompt string, liked bool) error
	Unjudged(ctx context.Context, tx *sql.Tx, account int64, source string) error
	// Browsed are the latest outside items the account saved from sites that taught Taste, newest first, at most limit.
	Browsed(ctx context.Context, tx *sql.Tx, account int64, sites []string, limit int) ([]taste.Browsed, error)
	// Rate records weighed media as one rating, returning its ID; Unrate takes ratings back, or only
	// what they say of the media named.
	Rate(ctx context.Context, tx *sql.Tx, account int64, weights map[int64]float64) (int64, error)
	Unrate(ctx context.Context, tx *sql.Tx, account int64, ratings []int64, media ...int64) error
	// Pass learns from the media a Dream card passed as not their taste; Unpass takes it back,
	// but for what the media in except show.
	Pass(ctx context.Context, tx *sql.Tx, account, card int64, media []int64) error
	Unpass(ctx context.Context, tx *sql.Tx, account, card int64, except ...int64) error
}

// Dream is what Dream offers chats, writers and the gallery.
type Dream interface {
	// Brief is what a chat attached to a project keeps to, as lines for a system prompt; "" for a
	// chat attached to none.
	Brief(ctx context.Context, account int64, chat string) (string, error)
	// Origin is what Dream knows of an item it made, or of the project an item's origin belongs
	// to, as lines of context for a writer.
	Origin(ctx context.Context, account int64, item, origin items.Media) []string
	// Unreviewed counts the images Dream made lately that wait for a review, everyone's.
	Unreviewed(ctx context.Context) (int, error)
	// Discarded narrows a gallery filter to what the account's deck discarded, newest first, each with
	// why where Dream set it aside itself.
	Discarded(ctx context.Context, account int64, f *listing.GalleryFilter) error
}

// Chats is what Chat offers.
type Chats interface {
	// Conversations are those of the account's chats ids name, most recently updated first.
	Conversations(ctx context.Context, tx *sql.Tx, account int64, ids []string) ([]Conversation, error)
	// RecentConversations are up to limit of the account's chats updated since a time in Unix
	// milliseconds, most recently updated first, leaving out those the person has said nothing in.
	RecentConversations(ctx context.Context, tx *sql.Tx, account, since int64, limit int) ([]Conversation, error)
	// Thread is an account's chat as it shows now: its title and its messages, in order.
	Thread(ctx context.Context, tx *sql.Tx, account int64, chat string) (title string, messages []ThreadMessage, err error)
	// Said is what those of messages the chat still holds show the person, in order, with the items
	// messages name rather than any made since.
	Said(ctx context.Context, tx *sql.Tx, account int64, chat string, messages []ThreadMessage) ([]Said, error)
	// Origin is what Chat knows of an item whose origin is a chat or Iterate trail, as lines of
	// context for a writer.
	Origin(ctx context.Context, account int64, item, origin items.Media) []string
}

// Compare is what Compare offers.
type Compare interface {
	// Picks are the account's comparisons with a winner still in the gallery, latest first, at most limit.
	Picks(ctx context.Context, tx *sql.Tx, account int64, limit int) ([]Pick, error)
}

// Shares lets core tools link a run's results for people who aren't signed in.
type Shares interface {
	// Run is a public link to the page that shows what a group of jobs has made so far, "" while Shares is off.
	Run(ctx context.Context, account, group int64) (string, error)
}

// ClipBrief is a shot to film: its prompt, the still it opens on, and the model and length it is made with.
type ClipBrief struct {
	Prompt, Model string
	Still         int64
	Seconds       int
}

// ShotBrief is what a storyboard's shots are written from: its story or idea, how many to write and
// the saved characters they may show. ImageModel and VideoModel make its stills and clips, each empty
// for the account's default.
type ShotBrief struct {
	Brief                  string
	Count                  int
	Characters             []characters.Character
	ImageModel, VideoModel string
}

type ShotList struct {
	Title string `json:"title"`
	Shots []Shot `json:"shots"`
	// Idea is how the story was chosen to be told, as each shot's Prompt History says it.
	Idea provenance.PromptStep `json:"-"`
}

// Shot is one shot as the text model wrote it, naming the characters it shows.
type Shot struct {
	Prompt     string   `json:"prompt"`
	Camera     string   `json:"camera"`
	Seconds    float64  `json:"seconds"`
	Characters []string `json:"characters"`
}

// ThreadMessage is a message in a chat's thread and the items it attaches, or lists as made.
type ThreadMessage struct {
	ID    int64   `json:"id"`
	Media []int64 `json:"media,omitempty"`
}

type Conversation struct {
	ID, Title, Instructions string
}

// Said is a message, by "user" or "assistant", as its thread shows it: its text, and the items it
// attaches or made, which may since have been deleted.
type Said struct {
	Role, Text string
	Media      []int64
}

// Pick is a comparison's picked winner, when it was picked, and each side as the job that made it.
type Pick struct {
	At     int64
	Winner int64
	Sides  []PickSide
}

type PickSide struct {
	Model   string         `json:"model"`
	Request map[string]any `json:"request"`
	Media   []int64        `json:"media"`
}
