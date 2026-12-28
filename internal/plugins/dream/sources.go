package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

// source is something added to a project from Civitai, Reddit or the gallery: the items imported
// for it (a picture, a video or a post's), or the LoRA or model it brought, and what Studio made of
// it. Removing one keeps what it imported or brought.
type source struct {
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

type sourceInput struct {
	projectNamed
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

func (f *sourceInput) valid() bool {
	f.Title, f.Name = strings.TrimSpace(f.Title), strings.TrimSpace(f.Name)
	items := f.Kind == "image" || f.Kind == "video" || f.Kind == "post"
	return slices.Contains([]string{"gallery", "civitai", "reddit"}, f.Site) && utf8.RuneCountInString(f.Title) <= 300 &&
		httpsLink(f.Link) && httpsLink(f.Picture) && len(f.Media) <= 100 && len(f.Name) <= 256 &&
		(items && len(f.Media) > 0 && f.Name == "" || (f.Kind == "lora" || f.Kind == "model") && len(f.Media) == 0)
}

// projectNamed is the project whose sources a route works on.
type projectNamed struct {
	ID int64 `json:"-" path:"id" label:"project"`
}

type sourceList struct {
	Sources []source `json:"sources"`
}

func (s *service) projectSources(ctx context.Context, a store.Account, in projectNamed) (sourceList, error) {
	var list []source
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if _, err := getProject(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id,kind,site,title,link,media,name,picture,note,created_at
			FROM dream_project_sources WHERE account_id=? AND project_id=? ORDER BY id DESC`, a.ID, in.ID)
		if err != nil {
			return err
		}
		list, err = store.Collect(rows, func(rows *sql.Rows) (source, error) {
			var src source
			var media []byte
			err := rows.Scan(&src.ID, &src.Kind, &src.Site, &src.Title, &src.Link, &media, &src.Name, &src.Picture, &src.Note, &src.CreatedAt)
			if err == nil {
				err = json.Unmarshal(media, &src.Media)
			}
			return src, err
		})
		return err
	})
	return sourceList{list}, err
}

// addSource adds a source to a project: imported items are what its ideas start from, a LoRA joins
// its preferred LoRAs (and its allowed ones where it names some), and a model its allowed models
// where it names some.
func (s *service) addSource(ctx context.Context, a store.Account, in sourceInput) (source, error) {
	if !in.valid() || (in.Site != "gallery" && !s.Enabled(in.Site)) {
		return source{}, plugin.ToolError{Message: "Give a source's kind, where it came from, and its items or its LoRA or model"}
	}
	if len(in.Media) > 0 {
		items, err := s.Store.VisibleMedia(ctx, a.ID, in.Media)
		if err != nil {
			return source{}, plugin.Missing(err, "Item not found")
		}
		// An upscaled copy adds the item it belongs to.
		in.Media = in.Media[:0]
		for _, item := range items {
			in.Media = append(in.Media, item.ID)
		}
	}
	var saved source
	var changed *project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := getProject(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		if p.Archived {
			return errConflict
		}
		note, next := sourceNote(p, in)
		if next != nil {
			by := change{by: "you", why: "Added " + strings.TrimSpace(in.Title+" from "+siteName[in.Site])}
			updated, err := writeProject(ctx, tx, a.ID, in.ID, *next, by)
			if err != nil {
				return err
			}
			changed = &updated
		}
		if changed != nil {
			p = *changed
		}
		waiting := false
		if !p.TryOff {
			if waiting, err = tryAdded(ctx, tx, a.ID, p, in); err != nil {
				return err
			}
		}
		media, _ := json.Marshal(cmpMedia(in.Media))
		saved = source{Kind: in.Kind, Site: in.Site, Title: in.Title, Link: in.Link, Media: cmpMedia(in.Media),
			Name: in.Name, Picture: in.Picture, Note: note, CreatedAt: time.Now().UnixMilli()}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_project_sources(account_id,project_id,kind,site,title,link,media,name,picture,note,created_at,waiting)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, a.ID, in.ID, in.Kind, in.Site, in.Title, in.Link, string(media),
			in.Name, in.Picture, note, saved.CreatedAt, waiting).Scan(&saved.ID)
	})
	if err != nil {
		return source{}, err
	}
	if changed != nil {
		projectChanged.Publish(s.Publish, a.ID, projectAction{changed.ID, "saved"})
	}
	projectChanged.Publish(s.Publish, a.ID, projectAction{in.ID, "sources"})
	s.signal(a.ID)
	return saved, nil
}

var siteName = map[string]string{"gallery": "the gallery", "civitai": "Civitai", "reddit": "Reddit"}

func cmpMedia(ids []int64) []int64 {
	if ids == nil {
		return []int64{}
	}
	return ids
}

// sourceNote is what Studio makes of a source for a project, and the project's settings when the
// source changes them.
func sourceNote(p project, f sourceInput) (string, *projectInput) {
	next := p.input()
	next.Version = p.Version
	if (f.Kind == "lora" || f.Kind == "model") && f.Name == "" {
		return "Not installed here, so the project goes without it", nil
	}
	switch f.Kind {
	case "lora":
		if p.Constraints.NoLoRAs {
			return "The project runs without LoRAs", nil
		}
		if slices.Contains(p.Brief.LoRAs, f.Name) {
			return "Already one of the project's LoRAs", nil
		}
		if len(next.Brief.LoRAs) >= 20 {
			return "The project has as many preferred LoRAs as it can hold", nil
		}
		if len(next.Constraints.LoRAs) >= 20 && !slices.Contains(next.Constraints.LoRAs, f.Name) {
			return "The project allows as many LoRAs as it can hold", nil
		}
		next.Brief.LoRAs = append(slices.Clone(next.Brief.LoRAs), f.Name)
		if len(next.Constraints.LoRAs) > 0 && !slices.Contains(next.Constraints.LoRAs, f.Name) {
			next.Constraints.LoRAs = append(slices.Clone(next.Constraints.LoRAs), f.Name)
		}
		return "Joined the project's LoRAs", &next
	case "model":
		if len(p.Constraints.Models) == 0 || slices.Contains(p.Constraints.Models, f.Name) {
			return "The project may use it", nil
		}
		if len(p.Constraints.Models) >= 20 {
			return "The project allows as many models as it can hold", nil
		}
		next.Constraints.Models = append(slices.Clone(next.Constraints.Models), f.Name)
		return "Joined the project's models", &next
	case "post":
		return "Its pictures are what the project's ideas start from", nil
	}
	return "What the project's ideas start from", nil
}

// tryStrengths are the two strengths a LoRA added to a project is first tried at.
var tryStrengths = []float64{.6, 1}

// tryAdded queues the first cards that try what was added to a project, as its own: a picture
// made again from its recipe, and a LoRA at two strengths and against the project's first LoRA.
// The worker builds them as it does any pending card, so they wait for people's work and count
// within Dream's daily limits; verdicts on the comparisons teach the LoRA's strength as any do. A
// LoRA without its Library record yet is still downloading, so it waits to be tried.
func tryAdded(ctx context.Context, tx *sql.Tx, account int64, p project, f sourceInput) (waiting bool, err error) {
	var tries []card
	switch f.Kind {
	case "image", "post":
		for _, id := range f.Media {
			b, err := baseOf(ctx, tx, account, id, "image")
			if err != nil {
				return false, err
			}
			if strings.TrimSpace(b.prompt) == "" {
				continue
			}
			tries = append(tries, withInputs(card{Source: "revisit", SourceID: &b.id, Reason: "Trying what was added to the project",
				Prompt: trimPrompt(b.prompt)}, inputs{SourceID: b.id, Model: b.model, Likes: []string{b.prompt}, Params: carried(b.params)}))
			break
		}
	case "lora":
		if f.Name == "" || p.Constraints.NoLoRAs || !slices.Contains(p.Brief.LoRAs, f.Name) {
			return false, nil
		}
		recorded, err := library.ReadLoRAs(ctx, tx)
		if err != nil {
			return false, err
		}
		if _, ok := recorded[f.Name]; !ok {
			return true, nil
		}
		at := func(name string, w float64) side {
			return side{Label: name + " " + strconv.FormatFloat(w, 'f', -1, 64), Params: map[string]any{"loras": []lora{{Name: name, Weight: w}}}}
		}
		characters, err := store.CharactersByID(ctx, tx, account, p.Cast.Characters)
		if err != nil {
			return false, err
		}
		prompt := trimPrompt(p.Brief.Description)
		var shown []int64
		if len(characters) > 0 {
			prompt, shown = trimPrompt(characters[0].Prompt(prompt)), []int64{characters[0].ID}
		}
		tries = append(tries, withInputs(card{Format: "pair", Members: 2, Source: "comparison", Question: "Which LoRA strength?", Axis: "strength",
			Subject: "strength:" + f.Name, Reason: "Trying a LoRA added to the project", Prompt: prompt},
			inputs{Characters: shown, Sides: []side{at(f.Name, tryStrengths[0]), at(f.Name, tryStrengths[1])}}))
		// Without any LoRA the project's first one stands in, so the new one is tried against it.
		if first := p.Brief.LoRAs[0]; first != f.Name {
			with, other := at(f.Name, 1), at(first, 1)
			with.Label, other.Label = "With "+f.Name, "With "+first
			tries = append(tries, withInputs(card{Format: "pair", Members: 2, Source: "comparison", Question: "Which LoRA?", Axis: "lora",
				Subject: "lora:" + f.Name, Reason: "Trying a LoRA added to the project", Prompt: prompt}, inputs{Characters: shown, Sides: []side{with, other}}))
		}
	}
	now := time.Now().UnixMilli()
	for _, c := range tries {
		if c.Format == "" {
			c.Format, c.Members = "single", 1
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,axis,subject,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
			VALUES (?,?,?,?,?,?,?,'image','pending',?,?,?,?,?,?,?)`, account, c.Format, c.Members, c.Source, c.Question, c.Axis, c.Subject,
			c.Prompt, c.Reason, c.SourceID, now, p.ID, store.ProviderRadiance, string(c.Inputs)); err != nil {
			return false, err
		}
	}
	return false, nil
}

// tryLanded tries the LoRAs added to the account's projects while they were downloading, once
// their Library records land; a source whose project has gone, or turned trying off, stops waiting.
func (s *service) tryLanded(ctx context.Context, account int64) error {
	return s.Store.Write(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT id,project_id,name FROM dream_project_sources WHERE account_id=? AND waiting`, account)
		if err != nil {
			return err
		}
		type waiter struct {
			id, project int64
			name        string
		}
		var waiters []waiter
		for rows.Next() {
			var w waiter
			if err := rows.Scan(&w.id, &w.project, &w.name); err != nil {
				rows.Close()
				return err
			}
			waiters = append(waiters, w)
		}
		if err := errors.Join(rows.Err(), rows.Close()); err != nil || len(waiters) == 0 {
			return err
		}
		recorded, err := library.ReadLoRAs(ctx, tx)
		if err != nil {
			return err
		}
		for _, w := range waiters {
			if _, ok := recorded[w.name]; !ok {
				continue
			}
			p, err := getProject(ctx, tx, account, w.project)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && !p.Archived && !p.TryOff {
				if _, err := tryAdded(ctx, tx, account, p, sourceInput{Kind: "lora", Name: w.name}); err != nil {
					return err
				}
			}
			if _, err := tx.ExecContext(ctx, "UPDATE dream_project_sources SET waiting=0 WHERE id=?", w.id); err != nil {
				return err
			}
		}
		return nil
	})
}

type sourceNamed struct {
	projectNamed
	SourceID int64 `json:"-" path:"source" label:"source"`
}

func (s *service) removeSource(ctx context.Context, a store.Account, in sourceNamed) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "DELETE FROM dream_project_sources WHERE account_id=? AND project_id=? AND id=?", a.ID, in.ID, in.SourceID)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return sql.ErrNoRows
		}
		return nil
	})
	if err == nil {
		projectChanged.Publish(s.Publish, a.ID, projectAction{in.ID, "sources"})
	}
	return plugin.None{}, err
}

// sourceLines are what a project's newest sources show, for the writer: each title and the prompt
// of its first item where it has one.
func sourceLines(ctx context.Context, tx *sql.Tx, account, project int64) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT trim(s.title || ': ' || coalesce((SELECT m.prompt FROM media m
		WHERE m.id=s.media->>'$[0]' AND m.account_id=s.account_id AND m.deleted_at IS NULL),''), ': ')
		FROM dream_project_sources s WHERE s.account_id=? AND s.project_id=? AND s.kind IN ('image','video','post')
		ORDER BY s.id DESC LIMIT ?`, account, project, projectIdeas)
	if err != nil {
		return nil, err
	}
	lines, err := store.Collect(rows, func(rows *sql.Rows) (string, error) {
		var line string
		return line, rows.Scan(&line)
	})
	return slices.DeleteFunc(lines, func(l string) bool { return l == "" }), err
}
