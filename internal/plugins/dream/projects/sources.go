package projects

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/library"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/learn"
	wire "github.com/maxexcloo/studio/internal/plugins/dream/wire/dream"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
)

func (s *Service) ProjectSources(ctx context.Context, a accounts.Account, in wire.ProjectNamed) (wire.SourceList, error) {
	var list []wire.Source
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if _, err := GetProject(ctx, tx, a.ID, in.ID); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id,kind,site,title,link,media,name,picture,note,created_at
			FROM dream_project_sources WHERE account_id=? AND project_id=? ORDER BY id DESC`, a.ID, in.ID)
		if err != nil {
			return err
		}
		list, err = database.Collect(rows, func(rows *sql.Rows) (wire.Source, error) {
			var src wire.Source
			var media []byte
			err := rows.Scan(&src.ID, &src.Kind, &src.Site, &src.Title, &src.Link, &media, &src.Name, &src.Picture, &src.Note, &src.CreatedAt)
			if err == nil {
				err = json.Unmarshal(media, &src.Media)
			}
			return src, err
		})
		return err
	})
	return wire.SourceList{Sources: list}, err
}

// AddSource adds a source to a project: imported items are what its ideas start from, a LoRA joins
// its preferred LoRAs (and its allowed ones where it names some), and a model its allowed models
// where it names some.
func (s *Service) AddSource(ctx context.Context, a accounts.Account, in wire.SourceInput) (wire.Source, error) {
	if !in.Valid() || (in.Site != "gallery" && !s.Enabled(in.Site)) {
		return wire.Source{}, plugin.ToolError{Message: "Give a source's kind, where it came from, and its items or its LoRA or model"}
	}
	if len(in.Media) > 0 {
		items, err := s.Store.Items.VisibleMedia(ctx, a.ID, in.Media)
		if err != nil {
			return wire.Source{}, plugin.Missing(err, "Item not found")
		}
		// An upscaled copy adds the item it belongs to.
		in.Media = in.Media[:0]
		for _, item := range items {
			in.Media = append(in.Media, item.ID)
		}
	}
	var saved wire.Source
	var changed *wire.Project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := GetProject(ctx, tx, a.ID, in.ID)
		if err != nil {
			return err
		}
		if p.Archived {
			return core.ErrConflict
		}
		note, next := sourceNote(p, in)
		if next != nil {
			by := Change{By: "you", Why: "Added " + strings.TrimSpace(in.Title+" from "+SiteName[in.Site])}
			updated, err := WriteProject(ctx, tx, a.ID, in.ID, *next, by)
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
		saved = wire.Source{Kind: in.Kind, Site: in.Site, Title: in.Title, Link: in.Link, Media: cmpMedia(in.Media),
			Name: in.Name, Picture: in.Picture, Note: note, CreatedAt: time.Now().UnixMilli()}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_project_sources(account_id,project_id,kind,site,title,link,media,name,picture,note,created_at,waiting)
			VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, a.ID, in.ID, in.Kind, in.Site, in.Title, in.Link, string(media),
			in.Name, in.Picture, note, saved.CreatedAt, waiting).Scan(&saved.ID)
	})
	if err != nil {
		return wire.Source{}, err
	}
	if changed != nil {
		ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: changed.ID, Action: "saved"})
	}
	ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: in.ID, Action: "sources"})
	s.Signal(a.ID)
	return saved, nil
}

var SiteName = map[string]string{"gallery": "the gallery", "civitai": "Civitai", "reddit": "Reddit"}

func cmpMedia(ids []int64) []int64 {
	if ids == nil {
		return []int64{}
	}
	return ids
}

// sourceNote is what Studio makes of a source for a project, and the project's settings when the
// source changes them.
func sourceNote(p wire.Project, f wire.SourceInput) (string, *wire.ProjectInput) {
	next := p.Input()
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
func tryAdded(ctx context.Context, tx *sql.Tx, account int64, p wire.Project, f wire.SourceInput) (waiting bool, err error) {
	var tries []wire.Card
	switch f.Kind {
	case "image", "post":
		for _, id := range f.Media {
			b, err := learn.BaseOf(ctx, tx, account, id, "image")
			if err != nil {
				return false, err
			}
			if strings.TrimSpace(b.Prompt) == "" {
				continue
			}
			tries = append(tries, wire.WithInputs(wire.Card{Source: "revisit", SourceID: &b.ID, Reason: "Trying what was added to the project",
				Prompt: core.TrimPrompt(b.Prompt)}, wire.Inputs{SourceID: b.ID, Model: b.Model, Likes: []string{b.Prompt}, Params: learn.Carried(b.Params)}))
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
		at := func(name string, w float64) wire.Side {
			return wire.Side{Label: name + " " + strconv.FormatFloat(w, 'f', -1, 64), Params: map[string]any{"loras": []wire.LoRA{{Name: name, Weight: w}}}}
		}
		characters, err := characters.CharactersByID(ctx, tx, account, p.Cast.Characters)
		if err != nil {
			return false, err
		}
		prompt := core.TrimPrompt(p.Brief.Description)
		var shown []int64
		if len(characters) > 0 {
			prompt, shown = core.TrimPrompt(characters[0].Prompt(prompt)), []int64{characters[0].ID}
		}
		tries = append(tries, wire.WithInputs(wire.Card{Format: "pair", Members: 2, Source: "comparison", Question: "Which LoRA strength?", Axis: "strength",
			Subject: "strength:" + f.Name, Reason: "Trying a LoRA added to the project", Prompt: prompt},
			wire.Inputs{Characters: shown, Sides: []wire.Side{at(f.Name, tryStrengths[0]), at(f.Name, tryStrengths[1])}}))
		// Without any LoRA the project's first one stands in, so the new one is tried against it.
		if first := p.Brief.LoRAs[0]; first != f.Name {
			with, other := at(f.Name, 1), at(first, 1)
			with.Label, other.Label = "With "+f.Name, "With "+first
			tries = append(tries, wire.WithInputs(wire.Card{Format: "pair", Members: 2, Source: "comparison", Question: "Which LoRA?", Axis: "lora",
				Subject: "lora:" + f.Name, Reason: "Trying a LoRA added to the project", Prompt: prompt}, wire.Inputs{Characters: shown, Sides: []wire.Side{with, other}}))
		}
	}
	now := time.Now().UnixMilli()
	for _, c := range tries {
		if c.Format == "" {
			c.Format, c.Members = "single", 1
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO dream_cards(account_id,format,members,source,question,axis,subject,kind,status,prompt,reason,source_id,created_at,project_id,provider,inputs)
			VALUES (?,?,?,?,?,?,?,'image','pending',?,?,?,?,?,?,?)`, account, c.Format, c.Members, c.Source, c.Question, c.Axis, c.Subject,
			c.Prompt, c.Reason, c.SourceID, now, p.ID, provenance.ProviderRadiance, string(c.Inputs)); err != nil {
			return false, err
		}
	}
	return false, nil
}

// TryLanded tries the LoRAs added to the account's projects while they were downloading, once
// their Library records land; a source whose project has gone, or turned trying off, stops waiting.
func (s *Service) TryLanded(ctx context.Context, account int64) error {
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
			p, err := GetProject(ctx, tx, account, w.project)
			if err != nil && !errors.Is(err, sql.ErrNoRows) {
				return err
			}
			if err == nil && !p.Archived && !p.TryOff {
				if _, err := tryAdded(ctx, tx, account, p, wire.SourceInput{Kind: "lora", Name: w.name}); err != nil {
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

type SourceNamed struct {
	wire.ProjectNamed
	SourceID int64 `json:"-" path:"source" label:"source"`
}

func (s *Service) RemoveSource(ctx context.Context, a accounts.Account, in SourceNamed) (plugin.None, error) {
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
		ProjectChanged.Publish(s.Publish, a.ID, wire.ProjectAction{ID: in.ID, Action: "sources"})
	}
	return plugin.None{}, err
}

// SourceLines are what a project's newest sources show, for the writer: each title and the prompt
// of its first item where it has one.
func SourceLines(ctx context.Context, tx *sql.Tx, account, project int64) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT trim(s.title || ': ' || coalesce((SELECT m.prompt FROM media m
		WHERE m.id=s.media->>'$[0]' AND m.account_id=s.account_id AND m.deleted_at IS NULL),''), ': ')
		FROM dream_project_sources s WHERE s.account_id=? AND s.project_id=? AND s.kind IN ('image','video','post')
		ORDER BY s.id DESC LIMIT ?`, account, project, ProjectIdeas)
	if err != nil {
		return nil, err
	}
	lines, err := database.Collect(rows, func(rows *sql.Rows) (string, error) {
		var line string
		return line, rows.Scan(&line)
	})
	return slices.DeleteFunc(lines, func(l string) bool { return l == "" }), err
}

const ProjectIdeas = 8
