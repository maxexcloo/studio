package dream

import (
	"context"
	"database/sql"
	"encoding/json"
	"net/http"
	"net/url"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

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

func (s *service) projectSources(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "project")
	if !ok {
		return
	}
	ctx := r.Context()
	var list []source
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		if _, err := getProject(ctx, tx, a.ID, id); err != nil {
			return err
		}
		rows, err := tx.QueryContext(ctx, `SELECT id,kind,site,title,link,media,name,picture,note,created_at
			FROM dream_project_sources WHERE account_id=? AND project_id=? ORDER BY id DESC`, a.ID, id)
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
	if replyError(w, err) {
		plugin.JSON(w, http.StatusOK, map[string]any{"sources": list})
	}
}

// addSource adds a source to a project: imported items are what its ideas start from, a LoRA joins
// its preferred LoRAs (and its allowed ones where it names some), and a model its allowed models
// where it names some.
func (s *service) addSource(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "project")
	if !ok {
		return
	}
	var input sourceInput
	if !plugin.Decode(w, r, &input) {
		return
	}
	if !input.valid() {
		plugin.Problem(w, http.StatusBadRequest, "Give a source's kind, where it came from, and its items or its LoRA or model")
		return
	}
	ctx := r.Context()
	if len(input.Media) > 0 {
		if _, err := s.Store.VisibleMedia(ctx, a.ID, input.Media); err != nil {
			plugin.Respond(w, err, "Item not found")
			return
		}
	}
	var saved source
	var changed *project
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		p, err := getProject(ctx, tx, a.ID, id)
		if err != nil {
			return err
		}
		if p.Archived {
			return errConflict
		}
		note, next := sourceNote(p, input)
		if next != nil {
			by := change{by: "you", why: "Added " + strings.TrimSpace(input.Title+" from "+siteName[input.Site])}
			updated, err := writeProject(ctx, tx, a.ID, id, *next, by)
			if err != nil {
				return err
			}
			changed = &updated
		}
		media, _ := json.Marshal(cmpMedia(input.Media))
		saved = source{Kind: input.Kind, Site: input.Site, Title: input.Title, Link: input.Link, Media: cmpMedia(input.Media),
			Name: input.Name, Picture: input.Picture, Note: note, CreatedAt: time.Now().UnixMilli()}
		return tx.QueryRowContext(ctx, `INSERT INTO dream_project_sources(account_id,project_id,kind,site,title,link,media,name,picture,note,created_at)
			VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id`, a.ID, id, input.Kind, input.Site, input.Title, input.Link, string(media),
			input.Name, input.Picture, note, saved.CreatedAt).Scan(&saved.ID)
	})
	if !replyError(w, err) {
		return
	}
	if changed != nil {
		s.Publish(a.ID, "project", map[string]any{"project": changed, "action": "saved"})
	}
	s.Publish(a.ID, "project", map[string]any{"id": id, "action": "sources"})
	s.signal(a.ID)
	plugin.JSON(w, http.StatusCreated, saved)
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

func (s *service) removeSource(w http.ResponseWriter, r *http.Request, a store.Account) {
	id, ok := plugin.PathID(w, r, "id", "project")
	if !ok {
		return
	}
	src, ok := plugin.PathID(w, r, "source", "source")
	if !ok {
		return
	}
	ctx := r.Context()
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		res, err := tx.ExecContext(ctx, "DELETE FROM dream_project_sources WHERE account_id=? AND project_id=? AND id=?", a.ID, id, src)
		if err != nil {
			return err
		}
		if n, _ := res.RowsAffected(); n == 0 {
			return sql.ErrNoRows
		}
		return nil
	})
	if replyError(w, err) {
		s.Publish(a.ID, "project", map[string]any{"id": id, "action": "sources"})
		w.WriteHeader(http.StatusNoContent)
	}
}

// sourceLines are what a project's newest sources show, for the writer: each title and the prompt
// of its first item where it has one.
func sourceLines(ctx context.Context, tx *sql.Tx, account, project int64) ([]string, error) {
	rows, err := tx.QueryContext(ctx, `SELECT trim(s.title || ': ' || coalesce((SELECT m.prompt FROM media m
		WHERE m.id=s.media->>'$[0]' AND m.account_id=s.account_id AND m.deleted_at IS NULL AND NOT refused(m.prompt)),''), ': ')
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
