package storyboard

import (
	"context"
	"database/sql"
	"encoding/json"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store"
)

const notFound = "Storyboard or shot not found"

// named is a route's storyboard.
type named struct {
	ID int64 `json:"-" path:"id" label:"storyboard"`
}

type person struct {
	ID   int64  `json:"id"`
	Name string `json:"name"`
}

type shot struct {
	ID     int64  `json:"id"`
	Prompt string `json:"prompt"`
	// Camera is the framing and movement, empty for none given.
	Camera     string   `json:"camera"`
	Seconds    int      `json:"seconds"`
	Characters []person `json:"characters"`
	// Still is the shot's picture, absent until one is made.
	Still *picture `json:"still,omitempty"`
	// Stale says the still was made before the shot last changed, or that making it again failed.
	Stale    bool `json:"stale"`
	Approved bool `json:"approved"`
	// Job is making its next still, or failed or was cancelled before it did.
	Job *stillJob `json:"job,omitempty"`
	// history is the steps that led to its words.
	history store.PromptHistory
}

type storyboard struct {
	ID         int64    `json:"id"`
	Title      string   `json:"title"`
	Brief      string   `json:"brief"`
	Characters []person `json:"characters"`
	// Aspect is the shape its stills share.
	Aspect string `json:"aspect"`
	// ImageModel makes its stills, empty for the account's default.
	ImageModel string `json:"imageModel"`
	// Shots are in playing order.
	Shots     []shot `json:"shots"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	// Writing says the text model is writing its shots.
	Writing bool `json:"writing"`
}

// summary is a storyboard as the list shows it.
type summary struct {
	ID        int64  `json:"id"`
	Title     string `json:"title"`
	Brief     string `json:"brief"`
	Shots     int    `json:"shots"`
	Seconds   int    `json:"seconds"`
	UpdatedAt int64  `json:"updatedAt"`
	// Cover is its first shot's still, 0 for none.
	Cover int64 `json:"cover,omitempty"`
}

// list is the account's storyboards, the latest changed first.
func (s *service) list(ctx context.Context, a store.Account, _ plugin.None) ([]summary, error) {
	var out []summary
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT b.id,b.title,b.brief,b.updated_at,count(t.id),coalesce(sum(t.seconds),0),
			coalesce((SELECT coalesce(`+madeStill+`,`+keptStill+`) FROM storyboard_shots t WHERE t.storyboard_id=b.id ORDER BY t.position,t.id LIMIT 1),0)
			FROM storyboards b LEFT JOIN storyboard_shots t ON t.storyboard_id=b.id
			WHERE b.account_id=? GROUP BY b.id ORDER BY b.updated_at DESC,b.id DESC`, a.ID)
		if err != nil {
			return err
		}
		out, err = store.Collect(rows, func(rows *sql.Rows) (b summary, err error) {
			return b, rows.Scan(&b.ID, &b.Title, &b.Brief, &b.UpdatedAt, &b.Shots, &b.Seconds, &b.Cover)
		})
		return err
	})
	return out, err
}

func (s *service) detail(ctx context.Context, a store.Account, in named) (storyboard, error) {
	var out storyboard
	err := s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		out, err = read(ctx, tx, a.ID, in.ID)
		return err
	})
	s.mu.Lock()
	out.Writing = s.writing[in.ID]
	s.mu.Unlock()
	return out, plugin.Missing(err, notFound)
}

func read(ctx context.Context, tx *sql.Tx, account, id int64) (storyboard, error) {
	b := storyboard{Shots: []shot{}}
	var cast []byte
	if err := tx.QueryRowContext(ctx, `SELECT id,title,brief,aspect,image_model,created_at,updated_at,
		(SELECT json_group_array(json_object('id',c.id,'name',c.name) ORDER BY c.name)
		 FROM storyboard_characters l JOIN characters c ON c.id=l.character_id WHERE l.storyboard_id=storyboards.id)
		FROM storyboards WHERE account_id=? AND id=?`, account, id).
		Scan(&b.ID, &b.Title, &b.Brief, &b.Aspect, &b.ImageModel, &b.CreatedAt, &b.UpdatedAt, &cast); err != nil {
		return b, err
	}
	if err := json.Unmarshal(cast, &b.Characters); err != nil {
		return b, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT t.id,prompt,camera,seconds,
		(SELECT json_group_array(json_object('id',c.id,'name',c.name) ORDER BY c.name)
		 FROM storyboard_shot_characters l JOIN characters c ON c.id=l.character_id WHERE l.shot_id=t.id),
		(SELECT json_object('id',id,'width',width,'height',height) FROM media WHERE id=coalesce(`+madeStill+`,`+keptStill+`)),
		(SELECT json_object('id',id,'first',t.still_job,'status',iif(retry_at>0,'queued',status),'error',iif(retry_at>0,'',error))
		 FROM jobs WHERE id=t.still_job OR retry_of=t.still_job ORDER BY id DESC LIMIT 1),
		stale OR still_job IS NOT NULL AND `+madeStill+` IS NULL, coalesce(approved,0), history
		FROM storyboard_shots t WHERE storyboard_id=? ORDER BY position,t.id`, id)
	if err != nil {
		return b, err
	}
	shots, err := store.Collect(rows, func(rows *sql.Rows) (t shot, err error) {
		var people, still, job, history []byte
		var approved int64
		if err := rows.Scan(&t.ID, &t.Prompt, &t.Camera, &t.Seconds, &people, &still, &job, &t.Stale, &approved, &history); err != nil {
			return t, err
		}
		if err := json.Unmarshal(people, &t.Characters); err != nil {
			return t, err
		}
		if err := json.Unmarshal(history, &t.history); err != nil {
			return t, err
		}
		if still != nil {
			if err := json.Unmarshal(still, &t.Still); err != nil {
				return t, err
			}
		}
		if job != nil {
			if err := json.Unmarshal(job, &t.Job); err != nil {
				return t, err
			}
			if t.Job.Status == "done" {
				t.Job = nil
			}
		}
		t.Stale = t.Stale && t.Still != nil && !t.Job.open()
		t.Approved = t.Still != nil && t.Still.ID == approved && !t.Job.open()
		return t, nil
	})
	b.Shots = append(b.Shots, shots...)
	return b, err
}
