package posts

import (
	"context"
	"database/sql"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

// What Civitai takes.
const (
	maxItems       = 20
	maxTitle       = 255
	maxDescription = 10000
	maxPicture     = 50 << 20
	maxClip        = 2047 << 20
	maxClipSeconds = 900
	maxClipSide    = 3840
	// maxSources is how much of what an item was made from is read; past it, it counts as made from references.
	maxSources = 200
)

var takes = []string{"image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"}

type selection struct {
	Media []string `json:"-" query:"id"`
}

// PostNotices are what a person is told of their items before any is posted.
type PostNotices struct {
	// Hidden are the items kept out of the gallery.
	Hidden []int64 `json:"hidden"`
	// References are those made from pictures brought into Studio or a saved character, so they may show
	// someone; Studio also counts those it can't follow back, such as where a source was deleted.
	References []int64 `json:"references"`
	// Imported are those brought into Studio rather than made in it.
	Imported []int64 `json:"imported"`
	// Problem is why they can't be posted at all.
	Problem string `json:"problem,omitempty"`
}

func (n PostNotices) any() bool { return len(n.Hidden)+len(n.References)+len(n.Imported) > 0 }

// Check says what to know before posting items.
func (s *Service) Check(ctx context.Context, a accounts.Account, in selection) (PostNotices, error) {
	ids := make([]int64, len(in.Media))
	for i, text := range in.Media {
		ids[i], _ = strconv.ParseInt(text, 10, 64)
	}
	_, notices, err := s.choose(ctx, a.ID, ids)
	if refusal, ok := err.(plugin.InputError); ok {
		return PostNotices{Hidden: []int64{}, References: []int64{}, Imported: []int64{}, Problem: string(refusal)}, nil
	}
	return notices, err
}

// chosen is an item to post: what it is, and the copy shown in its place, whose file goes.
type chosen struct{ item, shown items.Media }

// choose reads the items to post, refusing any Civitai wouldn't take, and what to say of them.
func (s *Service) choose(ctx context.Context, account int64, ids []int64) ([]chosen, PostNotices, error) {
	notices := PostNotices{Hidden: []int64{}, References: []int64{}, Imported: []int64{}}
	if !items.ValidSelection(ids) {
		return nil, notices, plugin.InputError("Choose the pictures or clips to post")
	}
	if len(ids) > maxItems {
		return nil, notices, plugin.InputError("Civitai takes up to " + strconv.Itoa(maxItems) + " items in a post")
	}
	known := sources{s: s, account: account, read: map[int64]items.Media{}}
	if err := known.load(ctx, ids); err != nil {
		return nil, notices, err
	}
	var upscales []int64
	for _, id := range ids {
		item, ok := known.read[id]
		if !ok {
			return nil, notices, plugin.Refuse(404, "Some of those items aren't in Studio any more")
		}
		if item.UpscaleID != nil {
			upscales = append(upscales, *item.UpscaleID)
		}
	}
	if err := known.load(ctx, upscales); err != nil {
		return nil, notices, err
	}
	var all []chosen
	for _, id := range ids {
		item := known.read[id]
		each := chosen{item, item}
		if item.UpscaleID != nil {
			if copied, ok := known.read[*item.UpscaleID]; ok {
				each.shown = copied
			}
		}
		if err := taken(each.shown); err != nil {
			return nil, notices, err
		}
		// An upscaled copy is kept hidden in its item's place, which says nothing of the picture.
		if item.Hidden && item.Action != "upscale" {
			notices.Hidden = append(notices.Hidden, id)
		}
		if slices.Contains(provenance.ImportedOrigins, item.Origin) {
			notices.Imported = append(notices.Imported, id)
		} else if showing, err := known.someone(ctx, item); err != nil {
			return nil, notices, err
		} else if showing {
			notices.References = append(notices.References, id)
		}
		all = append(all, each)
	}
	return all, notices, nil
}

// taken refuses an item Civitai has no place for.
func taken(m items.Media) error {
	switch {
	case m.Kind == "audio":
		return plugin.InputError("Civitai takes pictures and clips, not audio")
	case m.Kind == "video" && !slices.Contains(takes, m.MIME):
		return plugin.InputError("Civitai takes MP4 and WebM clips only")
	case m.Kind == "video" && (m.Duration > maxClipSeconds || max(m.Width, m.Height) > maxClipSide):
		return plugin.InputError("Civitai takes clips of up to 15 minutes and 3840 pixels a side")
	}
	return nil
}

// sources follow what items were made from, reading each once.
type sources struct {
	s       *Service
	account int64
	read    map[int64]items.Media
}

func (k sources) load(ctx context.Context, ids []int64) error {
	var unread []int64
	for _, id := range ids {
		if _, ok := k.read[id]; !ok && !slices.Contains(unread, id) {
			unread = append(unread, id)
		}
	}
	found, err := k.s.Store.Items.MediaByID(ctx, k.account, unread)
	for id, m := range found {
		k.read[id] = m
	}
	return err
}

// someone reports whether an item may show a person someone brought in: whether a saved character, or
// anything brought into Studio, went into it at any step.
func (k sources) someone(ctx context.Context, item items.Media) (bool, error) {
	seen := map[int64]bool{item.ID: true}
	for at := []int64{item.ID}; len(at) > 0; {
		var next []int64
		for _, id := range at {
			m, ok := k.read[id]
			if !ok || len(m.Characters) > 0 || slices.Contains(provenance.ImportedOrigins, m.Origin) {
				return true, nil
			}
			from := make([]int64, 0, len(m.Settings.References)+1)
			if m.ParentID != nil {
				from = append(from, *m.ParentID)
			}
			for _, reference := range m.Settings.References {
				from = append(from, reference.ID)
			}
			for _, id := range from {
				if !seen[id] {
					seen[id], next = true, append(next, id)
				}
			}
		}
		if len(seen) > maxSources {
			return true, nil
		}
		if err := k.load(ctx, next); err != nil {
			return false, err
		}
		at = next
	}
	return false, nil
}

// draftForm is a draft to make.
type draftForm struct {
	Media       []int64 `json:"media"`
	Title       string  `json:"title,omitempty"`
	Description string  `json:"description,omitempty"`
	// Prompts sends each item's prompt, settings, model and LoRAs, which Civitai shows with it.
	Prompts bool `json:"prompts"`
	// Accepted says the person was told of the items' notices and posts them anyway.
	Accepted bool `json:"accepted,omitempty"`
	// Again posts the same items once more.
	Again bool `json:"again,omitempty"`
}

// Draft makes a draft of items on the account's Civitai, which goes on after it answers.
func (s *Service) Draft(ctx context.Context, a accounts.Account, in draftForm) (Post, error) {
	p, _, err := s.start(ctx, a, in)
	return p, err
}

// start begins a draft, and gives what closes once it is settled.
func (s *Service) start(ctx context.Context, a accounts.Account, in draftForm) (Post, <-chan struct{}, error) {
	in.Title, in.Description = strings.TrimSpace(in.Title), strings.TrimSpace(in.Description)
	if utf8.RuneCountInString(in.Title) > maxTitle || utf8.RuneCountInString(in.Description) > maxDescription {
		return Post{}, nil, plugin.InputError("Shorten the title or description")
	}
	files, notices, err := s.choose(ctx, a.ID, in.Media)
	if err != nil {
		return Post{}, nil, err
	}
	if notices.any() && !in.Accepted {
		return Post{}, nil, plugin.ConflictError(notices.words())
	}
	h, err := s.holder(ctx, a.ID, mediaWrite, noWrite)
	if err != nil {
		return Post{}, nil, err
	}
	var p Post
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		kept, err := all(ctx, tx, a.ID)
		if err != nil {
			return err
		}
		for _, other := range kept {
			same := sameItems(other.Media, in.Media)
			switch {
			case other.State == sending:
				return plugin.ConflictError("Another post is still on its way to Civitai")
			case same && other.State == unsure:
				return plugin.ConflictError("Studio can't tell whether these were posted already. Check that post again first")
			case same && !in.Again && (other.State == draft || other.State == published):
				return plugin.ConflictError("These are on Civitai already: " + other.URL)
			}
		}
		// One that failed left nothing behind, and this one takes its place.
		if _, err := tx.ExecContext(ctx, "DELETE FROM civitai_posts WHERE account_id=? AND state='failed'", a.ID); err != nil {
			return err
		}
		p, err = scan(tx.QueryRowContext(ctx, `INSERT INTO civitai_posts(account_id,username,media,title,state,created_at) VALUES (?,?,?,?,'sending',?)
			RETURNING id,civitai_id,username,media,uploads,title,state,problem,created_at`,
			a.ID, h.username, database.JSONIDs(in.Media), in.Title, time.Now().UnixMilli()))
		return err
	}); err != nil {
		return Post{}, nil, err
	}
	postsChanged.Publish(s.Publish, a.ID, struct{}{})
	done := make(chan struct{})
	s.goTask(func() {
		defer close(done)
		s.send(s.Context, a.ID, h, p, files, in)
	})
	return p, done, nil
}

func sameItems(a, b []int64) bool {
	return slices.Equal(slices.Sorted(slices.Values(a)), slices.Sorted(slices.Values(b)))
}

// words say the notices to whoever asked without having been told.
func (n PostNotices) words() string {
	var said []string
	for _, each := range []struct {
		ids  []int64
		what string
	}{{n.Hidden, "hidden from the gallery"}, {n.References, "made from references or characters that may show someone"}, {n.Imported, "brought into Studio rather than made here"}} {
		if len(each.ids) > 0 {
			said = append(said, strconv.Itoa(len(each.ids))+" "+each.what)
		}
	}
	return "Check these before posting: " + strings.Join(said, ", ")
}
