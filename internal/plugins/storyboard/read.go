package storyboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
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
	Camera string `json:"camera"`
	// Seconds is the length asked for, and Length what it comes out at (lengths.go).
	Seconds    int      `json:"seconds"`
	Length     float64  `json:"length"`
	Characters []person `json:"characters"`
	// Still is the shot's picture, absent until one is made.
	Still *picture `json:"still,omitempty"`
	// Stale says the still was made before the shot last changed, or that making it again failed.
	Stale    bool `json:"stale"`
	Approved bool `json:"approved"`
	// Job is making its next still, or failed or was cancelled before it did.
	Job *shotJob `json:"job,omitempty"`
	// Clip is the shot's video, and the rest say of it what Stale and Job do of the still. One made
	// from another still than the approved one is stale.
	Clip      *picture `json:"clip,omitempty"`
	ClipStale bool     `json:"clipStale"`
	ClipJob   *shotJob `json:"clipJob,omitempty"`
	// history is the steps that led to its words.
	history provenance.PromptHistory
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
	// VideoModel makes its clips, empty for the account's default.
	VideoModel string `json:"videoModel"`
	// Video is the clips joined in order, absent until they first are.
	Video *picture `json:"video,omitempty"`
	// VideoStale says the shots or their clips have changed since.
	VideoStale bool `json:"videoStale"`
	// VideoError is why the clips couldn't be joined.
	VideoError string `json:"videoError,omitempty"`
	// Joining says every clip is made and they are being joined.
	Joining bool `json:"joining"`
	// Length is how long its shots run together, as they come out.
	Length float64 `json:"length"`
	// Lengths are what a shot asked for at 1, 2, 3 seconds and so on comes out at on its video model,
	// up to the longest it makes; none while that isn't known.
	Lengths []float64 `json:"lengths,omitempty"`
	// Shots are in playing order.
	Shots     []shot `json:"shots"`
	CreatedAt int64  `json:"createdAt"`
	UpdatedAt int64  `json:"updatedAt"`
	// Writing says the text model is writing its shots.
	Writing bool `json:"writing"`
}

// summary is a storyboard as the list shows it.
type summary struct {
	ID    int64  `json:"id"`
	Title string `json:"title"`
	Brief string `json:"brief"`
	Shots int    `json:"shots"`
	// Length is how long its shots run together, as they come out.
	Length    float64 `json:"length"`
	UpdatedAt int64   `json:"updatedAt"`
	// Cover is its first shot's still, 0 for none.
	Cover int64 `json:"cover,omitempty"`
}

// list is the account's storyboards, the latest changed first.
func (s *service) list(ctx context.Context, a accounts.Account, _ plugin.None) ([]summary, error) {
	type timed struct {
		summary
		model string
		shots []timedShot
	}
	var all []timed
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT b.id,b.title,b.brief,b.updated_at,b.video_model,
			(SELECT json_group_array(json_object('seconds',t.seconds,'clip',iif(`+clipStale+`,0,
				coalesce((SELECT duration FROM media WHERE id=coalesce(`+lastMade("clip")+`,`+kept("clip")+`)),0)))) FROM storyboard_shots t WHERE t.storyboard_id=b.id),
			coalesce((SELECT coalesce(`+lastMade("still")+`,`+kept("still")+`) FROM storyboard_shots t WHERE t.storyboard_id=b.id ORDER BY t.position,t.id LIMIT 1),0)
			FROM storyboards b WHERE b.account_id=? ORDER BY b.updated_at DESC,b.id DESC`, a.ID)
		if err != nil {
			return err
		}
		all, err = database.Collect(rows, func(rows *sql.Rows) (b timed, err error) {
			var shots []byte
			if err := rows.Scan(&b.ID, &b.Title, &b.Brief, &b.UpdatedAt, &b.model, &shots, &b.Cover); err != nil {
				return b, err
			}
			return b, json.Unmarshal(shots, &b.shots)
		})
		return err
	})
	if err != nil {
		return nil, err
	}
	out := make([]summary, len(all))
	lengths := map[string][]float64{}
	for i, b := range all {
		if _, known := lengths[b.model]; !known && len(b.shots) > 0 {
			lengths[b.model] = s.lengths(ctx, a, b.model)
		}
		b.Shots, b.Length = len(b.shots), total(b.shots, lengths[b.model])
		out[i] = b.summary
	}
	return out, nil
}

func (s *service) detail(ctx context.Context, a accounts.Account, in named) (storyboard, error) {
	out, err := s.board(ctx, a.ID, in.ID)
	if err != nil {
		return out, plugin.Missing(err, notFound)
	}
	s.mu.Lock()
	out.Writing = s.writing[in.ID]
	s.mu.Unlock()
	out.measure(s.lengths(ctx, a, out.VideoModel))
	return out, nil
}

func (s *service) board(ctx context.Context, account, id int64) (out storyboard, err error) {
	err = s.Store.Read(ctx, func(tx *sql.Tx) (err error) {
		out, err = read(ctx, tx, account, id)
		return err
	})
	return out, err
}

func read(ctx context.Context, tx *sql.Tx, account, id int64) (storyboard, error) {
	b := storyboard{Shots: []shot{}}
	var cast, video, joined []byte
	if err := tx.QueryRowContext(ctx, `SELECT id,title,brief,aspect,image_model,video_model,video_error,joining,created_at,updated_at,
		(SELECT json_group_array(json_object('id',c.id,'name',c.name) ORDER BY c.name)
		 FROM storyboard_characters l JOIN characters c ON c.id=l.character_id WHERE l.storyboard_id=storyboards.id),
		(SELECT `+pictureJSON+` FROM media WHERE id=storyboards.video AND deleted_at IS NULL),
		(SELECT settings->'$.references' FROM media WHERE id=storyboards.video)
		FROM storyboards WHERE account_id=? AND id=?`, account, id).
		Scan(&b.ID, &b.Title, &b.Brief, &b.Aspect, &b.ImageModel, &b.VideoModel, &b.VideoError, &b.Joining, &b.CreatedAt, &b.UpdatedAt, &cast, &video, &joined); err != nil {
		return b, err
	}
	if err := json.Unmarshal(cast, &b.Characters); err != nil {
		return b, err
	}
	rows, err := tx.QueryContext(ctx, `SELECT t.id,prompt,camera,seconds,
		(SELECT json_group_array(json_object('id',c.id,'name',c.name) ORDER BY c.name)
		 FROM storyboard_shot_characters l JOIN characters c ON c.id=l.character_id WHERE l.shot_id=t.id),
		(SELECT `+pictureJSON+` FROM media WHERE id=coalesce(`+lastMade("still")+`,`+kept("still")+`)),
		`+lastJob("still")+`,
		stale OR still_job IS NOT NULL AND `+lastMade("still")+` IS NULL, coalesce(approved,0), history,
		(SELECT `+pictureJSON+` FROM media WHERE id=coalesce(`+lastMade("clip")+`,`+kept("clip")+`)),
		`+lastJob("clip")+`,
		`+clipStale+`
		FROM storyboard_shots t WHERE storyboard_id=? ORDER BY position,t.id`, id)
	if err != nil {
		return b, err
	}
	shots, err := database.Collect(rows, func(rows *sql.Rows) (t shot, err error) {
		var people, still, job, history, clip, clipJob []byte
		var approved int64
		if err := rows.Scan(&t.ID, &t.Prompt, &t.Camera, &t.Seconds, &people, &still, &job, &t.Stale, &approved, &history, &clip, &clipJob, &t.ClipStale); err != nil {
			return t, err
		}
		if err := errors.Join(json.Unmarshal(people, &t.Characters), json.Unmarshal(history, &t.history), optional(still, &t.Still), optional(job, &t.Job),
			optional(clip, &t.Clip), optional(clipJob, &t.ClipJob)); err != nil {
			return t, err
		}
		t.Job, t.ClipJob = t.Job.undone(), t.ClipJob.undone()
		t.Stale = t.Stale && t.Still != nil && !t.Job.open()
		t.Approved = t.Still != nil && t.Still.ID == approved && !t.Job.open()
		t.ClipStale = t.ClipStale && t.Clip != nil && !t.ClipJob.open()
		return t, nil
	})
	if err != nil {
		return b, err
	}
	b.Shots = append(b.Shots, shots...)
	clips, ready := b.clips()
	b.Joining = b.Joining && ready
	if err := optional(video, &b.Video); err != nil {
		return b, err
	}
	b.VideoStale = b.Video != nil && !(ready && plays(b.Video.ID, joined, clips))
	return b, nil
}

const pictureJSON = "json_object('id',id,'width',width,'height',height,'duration',duration)"

// clipStale selects from storyboard_shots t whether its clip is out of date or being made.
var clipStale = "(t.clip_stale OR t.clip_still IS NOT t.approved OR t.clip_job IS NOT NULL AND " + lastMade("clip") + " IS NULL)"

// optional reads JSON a query may find none of.
func optional(raw []byte, into any) error {
	if raw == nil {
		return nil
	}
	return json.Unmarshal(raw, into)
}
