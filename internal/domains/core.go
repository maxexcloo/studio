package domains

import (
	"context"
	"database/sql"
	"errors"
	"net/http"

	"github.com/maxexcloo/studio/internal/agent"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// Offers are the domains one part of Studio keeps, those it doesn't left nil.
type Offers struct {
	Library Library
	Writer  Writer
	Taste   Taste
	Dream   Dream
	Chats   Chats
	Compare Compare
	Shares  Shares
}

// Core is one Studio's domains. The parts call each other both ways round, so each is given the same
// Core before any is built and asks it only once Studio runs. A nil Core has every domain off.
type Core struct{ offers Offers }

// New is a Core with those domains on.
func New(on Offers) *Core { return &Core{on} }

// Add turns on the domains a part keeps, before anything asks for them.
func (c *Core) Add(on Offers) {
	if on.Library != nil {
		c.offers.Library = on.Library
	}
	if on.Writer != nil {
		c.offers.Writer = on.Writer
	}
	if on.Taste != nil {
		c.offers.Taste = on.Taste
	}
	if on.Dream != nil {
		c.offers.Dream = on.Dream
	}
	if on.Chats != nil {
		c.offers.Chats = on.Chats
	}
	if on.Compare != nil {
		c.offers.Compare = on.Compare
	}
	if on.Shares != nil {
		c.offers.Shares = on.Shares
	}
}

func (c *Core) Library() Library {
	if c == nil || c.offers.Library == nil {
		return NoLibrary{}
	}
	return c.offers.Library
}

func (c *Core) Writer() Writer {
	if c == nil || c.offers.Writer == nil {
		return NoWriter{}
	}
	return c.offers.Writer
}

func (c *Core) Taste() Taste {
	if c == nil || c.offers.Taste == nil {
		return NoTaste{}
	}
	return c.offers.Taste
}

func (c *Core) Dream() Dream {
	if c == nil || c.offers.Dream == nil {
		return NoDream{}
	}
	return c.offers.Dream
}

func (c *Core) Chats() Chats {
	if c == nil || c.offers.Chats == nil {
		return NoChats{}
	}
	return c.offers.Chats
}

func (c *Core) Compare() Compare {
	if c == nil || c.offers.Compare == nil {
		return NoCompare{}
	}
	return c.offers.Compare
}

func (c *Core) Shares() Shares {
	if c == nil || c.offers.Shares == nil {
		return NoShares{}
	}
	return c.offers.Shares
}

var errOff = errors.New("This part of Studio is off")

// NoLibrary is Library where none is loaded, which only a test's Studio lacks.
type NoLibrary struct{}

func (NoLibrary) Download(context.Context, agent.Request) (agent.Download, error) {
	return agent.Download{}, errOff
}

func (NoLibrary) Export(w http.ResponseWriter, r *http.Request, _ accounts.Account) {
	http.NotFound(w, r)
}

// NoWriter is the assistant where none is loaded: a clip's prompt runs as it is.
type NoWriter struct{}

func (NoWriter) Shots(context.Context, accounts.Account, ShotBrief) (ShotList, error) {
	return ShotList{}, errOff
}

func (NoWriter) Clip(_ context.Context, _ accounts.Account, clip ClipBrief) (prompt, writer string, err error) {
	return clip.Prompt, "", nil
}

// NoTaste is Taste while it is off: nothing steers, nothing is refused and nothing is learnt.
type NoTaste struct{}

func (NoTaste) Broken(context.Context, int64, string) (never, missing []string, err error) {
	return nil, nil, nil
}

func (NoTaste) Steering(context.Context, int64, string) (taste.Steering, error) {
	return taste.Steering{}, nil
}

func (NoTaste) Applies(context.Context, *sql.Tx, int64, string) (bool, error) { return false, nil }

func (NoTaste) Facts(context.Context) (taste.Facts, error) { return taste.Facts{}, nil }

func (NoTaste) Inspiration(context.Context, taste.Facts, int64, string) ([]taste.Liked, error) {
	return nil, nil
}

func (NoTaste) Notes(context.Context, *sql.Tx, int64, int) ([]taste.Note, error) { return nil, nil }

func (NoTaste) Heard(context.Context, int64, string, string) (bool, error) { return false, nil }

func (NoTaste) Judged(context.Context, *sql.Tx, int64, string, string, bool) error { return nil }

func (NoTaste) Unjudged(context.Context, *sql.Tx, int64, string) error { return nil }

func (NoTaste) Browsed(context.Context, *sql.Tx, int64, []string, int) ([]taste.Browsed, error) {
	return nil, nil
}

func (NoTaste) Rate(context.Context, *sql.Tx, int64, map[int64]float64) (int64, error) { return 0, nil }

func (NoTaste) Unrate(context.Context, *sql.Tx, int64, []int64, ...int64) error { return nil }

func (NoTaste) Pass(context.Context, *sql.Tx, int64, int64, []int64) error { return nil }

func (NoTaste) Unpass(context.Context, *sql.Tx, int64, int64, ...int64) error { return nil }

// NoDream is Dream while it is off, which knows of no project or card.
type NoDream struct{}

func (NoDream) Brief(context.Context, int64, string) (string, error) { return "", nil }

func (NoDream) Origin(context.Context, int64, items.Media, items.Media) []string { return nil }

func (NoDream) Unreviewed(context.Context) (int, error) { return 0, nil }

func (NoDream) Discarded(context.Context, int64, *listing.GalleryFilter) error { return errOff }

// NoChats is Chat while it is off, which has no chats.
type NoChats struct{}

func (NoChats) Conversations(context.Context, *sql.Tx, int64, []string) ([]Conversation, error) {
	return nil, nil
}

func (NoChats) RecentConversations(context.Context, *sql.Tx, int64, int64, int) ([]Conversation, error) {
	return nil, nil
}

func (NoChats) Thread(context.Context, *sql.Tx, int64, string) (title string, messages []ThreadMessage, err error) {
	return "", nil, sql.ErrNoRows
}

func (NoChats) Said(context.Context, *sql.Tx, int64, string, []ThreadMessage) ([]Said, error) {
	return nil, nil
}

func (NoChats) Origin(context.Context, int64, items.Media, items.Media) []string { return nil }

// NoCompare is Compare while it is off, with nothing picked.
type NoCompare struct{}

func (NoCompare) Picks(context.Context, *sql.Tx, int64, int) ([]Pick, error) { return nil, nil }

// NoShares is Shares while it is off, which links nothing.
type NoShares struct{}

func (NoShares) Run(context.Context, int64, int64) (string, error) { return "", nil }
