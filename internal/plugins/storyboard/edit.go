package storyboard

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue/prompthistory"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/characters"
	"github.com/maxexcloo/studio/internal/store/database"
	"github.com/maxexcloo/studio/internal/store/provenance"
	"github.com/maxexcloo/studio/internal/store/settings"
)

const (
	maxTitle  = 200
	maxBrief  = 8000
	maxPrompt = 4000
	maxCamera = 500
	// maxShots is as many clips as Join Clips takes.
	maxShots       = 50
	defaultSeconds = 5
)

// save changes one of the account's storyboards and answers it as it then stands.
func (s *service) save(ctx context.Context, a accounts.Account, id int64, apply func(tx *sql.Tx) error) (storyboard, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		if err := tx.QueryRowContext(ctx, "UPDATE storyboards SET updated_at=max(?,updated_at+1) WHERE account_id=? AND id=? RETURNING id",
			time.Now().UnixMilli(), a.ID, id).Scan(&id); err != nil {
			return err
		}
		return apply(tx)
	})
	if err != nil {
		return storyboard{}, plugin.Missing(err, notFound)
	}
	// A shot moved or deleted may leave every clip made, with the video waiting only to be joined.
	s.wake()
	s.changed(a.ID, id)
	return s.detail(ctx, a, named{id})
}

type createForm struct {
	Title      string      `json:"title,omitempty"`
	Brief      string      `json:"brief,omitempty"`
	Characters []int64     `json:"characters,omitempty"`
	Shots      []shotInput `json:"shots,omitempty"`
	// Aspect is the shape its stills share, 16:9 when left out.
	Aspect string `json:"aspect,omitempty"`
	// ImageModel makes its stills, empty for the account's default.
	ImageModel string `json:"imageModel,omitempty"`
	// VideoModel makes its clips, empty for the account's default.
	VideoModel string `json:"videoModel,omitempty"`
}

func (s *service) create(ctx context.Context, a accounts.Account, in createForm) (storyboard, error) {
	title, brief := strings.TrimSpace(in.Title), strings.TrimSpace(in.Brief)
	if err := within("title", title, maxTitle); err != nil {
		return storyboard{}, err
	}
	if err := within("brief", brief, maxBrief); err != nil {
		return storyboard{}, err
	}
	aspect := cmp.Or(in.Aspect, aspects[0])
	if err := pictured(aspect, in.ImageModel, in.VideoModel); err != nil {
		return storyboard{}, err
	}
	var id int64
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		now := time.Now().UnixMilli()
		if err := tx.QueryRowContext(ctx, "INSERT INTO storyboards(account_id,title,brief,aspect,image_model,video_model,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?) RETURNING id",
			a.ID, title, brief, aspect, in.ImageModel, in.VideoModel, now, now).Scan(&id); err != nil {
			return err
		}
		if err := setCast(ctx, tx, a.ID, id, in.Characters); err != nil {
			return err
		}
		return s.insertShots(ctx, tx, a.ID, id, in.Shots)
	})
	if err != nil {
		return storyboard{}, err
	}
	s.changed(a.ID, id)
	return s.detail(ctx, a, named{id})
}

type editForm struct {
	named
	Title      *string  `json:"title,omitempty"`
	Brief      *string  `json:"brief,omitempty"`
	Characters *[]int64 `json:"characters,omitempty"`
	Aspect     *string  `json:"aspect,omitempty"`
	ImageModel *string  `json:"imageModel,omitempty"`
	VideoModel *string  `json:"videoModel,omitempty"`
}

func (s *service) edit(ctx context.Context, a accounts.Account, in editForm) (storyboard, error) {
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error {
		if in.Title != nil {
			title := strings.TrimSpace(*in.Title)
			if title == "" {
				return plugin.InputError("Give the storyboard a title")
			}
			if err := within("title", title, maxTitle); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE storyboards SET title=? WHERE id=?", title, in.ID); err != nil {
				return err
			}
		}
		if in.Brief != nil {
			brief := strings.TrimSpace(*in.Brief)
			if err := within("brief", brief, maxBrief); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE storyboards SET brief=? WHERE id=?", brief, in.ID); err != nil {
				return err
			}
		}
		if in.Aspect != nil || in.ImageModel != nil || in.VideoModel != nil {
			var aspect, image, video string
			if err := tx.QueryRowContext(ctx, "SELECT aspect,image_model,video_model FROM storyboards WHERE id=?", in.ID).Scan(&aspect, &image, &video); err != nil {
				return err
			}
			was := aspect
			if in.Aspect != nil {
				aspect = *in.Aspect
			}
			if in.ImageModel != nil {
				image = *in.ImageModel
			}
			if in.VideoModel != nil {
				video = *in.VideoModel
			}
			if err := pictured(aspect, image, video); err != nil {
				return err
			}
			if _, err := tx.ExecContext(ctx, "UPDATE storyboards SET aspect=?,image_model=?,video_model=? WHERE id=?", aspect, image, video, in.ID); err != nil {
				return err
			}
			// No still or clip is the new shape.
			if aspect != was {
				if _, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET stale=1,approved=NULL,clip_stale=1 WHERE storyboard_id=?", in.ID); err != nil {
					return err
				}
			}
		}
		if in.Characters != nil {
			return setCast(ctx, tx, a.ID, in.ID, *in.Characters)
		}
		return nil
	})
}

// pictured refuses a shape no video has, or a model name too long to be one.
func pictured(aspect string, models ...string) error {
	if !slices.Contains(aspects, aspect) {
		return plugin.InputError("Choose an aspect of " + strings.Join(aspects, ", "))
	}
	for _, model := range models {
		if err := within("model", model, 256); err != nil {
			return err
		}
	}
	return nil
}

func (s *service) remove(ctx context.Context, a accounts.Account, in named) (plugin.None, error) {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "DELETE FROM storyboards WHERE account_id=? AND id=? RETURNING id", a.ID, in.ID).Scan(&in.ID)
	})
	if err != nil {
		return plugin.None{}, plugin.Missing(err, notFound)
	}
	s.changed(a.ID, in.ID)
	return plugin.None{}, nil
}

// shotInput is a new shot; it takes the default length when it gives none.
type shotInput struct {
	Prompt     string  `json:"prompt"`
	Camera     string  `json:"camera,omitempty"`
	Seconds    int     `json:"seconds,omitempty"`
	Characters []int64 `json:"characters,omitempty"`
	// history is the steps that led to its words, where the text model wrote them.
	history provenance.PromptHistory
}

type shotsForm struct {
	named
	Shots []shotInput `json:"shots"`
}

// addShots adds shots after a storyboard's last.
func (s *service) addShots(ctx context.Context, a accounts.Account, in shotsForm) (storyboard, error) {
	if len(in.Shots) == 0 {
		return storyboard{}, plugin.InputError("Give the shots to add")
	}
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error { return s.insertShots(ctx, tx, a.ID, in.ID, in.Shots) })
}

type namedShot struct {
	named
	Shot int64 `json:"-" path:"shot" label:"shot"`
}

type shotForm struct {
	namedShot
	Prompt     *string  `json:"prompt,omitempty"`
	Camera     *string  `json:"camera,omitempty"`
	Seconds    *int     `json:"seconds,omitempty"`
	Characters *[]int64 `json:"characters,omitempty"`
}

// editShot changes what it is given of one shot, leaving the rest of it and every other shot. A
// change to what its still shows takes back the still's approval, and any but a move needs a new clip.
func (s *service) editShot(ctx context.Context, a accounts.Account, in shotForm) (storyboard, error) {
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error {
		var next shotInput
		var history []byte
		if err := tx.QueryRowContext(ctx, "SELECT prompt,camera,seconds,history FROM storyboard_shots WHERE storyboard_id=? AND id=?", in.ID, in.Shot).
			Scan(&next.Prompt, &next.Camera, &next.Seconds, &history); err != nil {
			return err
		}
		if err := json.Unmarshal(history, &next.history); err != nil {
			return err
		}
		was := next
		if in.Prompt != nil {
			next.Prompt = *in.Prompt
		}
		if in.Camera != nil {
			next.Camera = *in.Camera
		}
		if in.Seconds != nil {
			next.Seconds = *in.Seconds
		}
		if err := next.tidy(); err != nil {
			return err
		}
		redrawn := next.Prompt != was.Prompt || next.Camera != was.Camera
		if redrawn {
			next.history = s.reworded(ctx, was, next)
		}
		if history, err := json.Marshal(next.history); err != nil {
			return err
		} else if _, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET prompt=?,camera=?,seconds=?,history=? WHERE id=?",
			next.Prompt, next.Camera, next.Seconds, string(history), in.Shot); err != nil {
			return err
		}
		if in.Characters != nil {
			before, err := shotCast(ctx, tx, in.Shot)
			if err != nil {
				return err
			}
			if err := setShotCast(ctx, tx, a.ID, in.Shot, *in.Characters); err != nil {
				return err
			}
			after, err := shotCast(ctx, tx, in.Shot)
			if err != nil {
				return err
			}
			redrawn = redrawn || !slices.Equal(before, after)
		}
		var err error
		if redrawn {
			_, err = tx.ExecContext(ctx, "UPDATE storyboard_shots SET stale=1,approved=NULL,clip_stale=1 WHERE id=?", in.Shot)
		} else if next.Seconds != was.Seconds {
			_, err = tx.ExecContext(ctx, "UPDATE storyboard_shots SET clip_stale=1 WHERE id=?", in.Shot)
		}
		return err
	})
}

func (s *service) removeShot(ctx context.Context, a accounts.Account, in namedShot) (storyboard, error) {
	return s.removeShots(ctx, a, in.ID, []int64{in.Shot})
}

// removeShots deletes all of these shots, or none when one isn't the storyboard's.
func (s *service) removeShots(ctx context.Context, a accounts.Account, id int64, shots []int64) (storyboard, error) {
	return s.save(ctx, a, id, func(tx *sql.Tx) error {
		for _, shot := range shots {
			if err := tx.QueryRowContext(ctx, "DELETE FROM storyboard_shots WHERE storyboard_id=? AND id=? RETURNING id", id, shot).Scan(&shot); err != nil {
				return err
			}
		}
		return nil
	})
}

type orderForm struct {
	named
	// Shots are all the storyboard's shots in their new order.
	Shots []int64 `json:"shots"`
}

func (s *service) order(ctx context.Context, a accounts.Account, in orderForm) (storyboard, error) {
	return s.save(ctx, a, in.ID, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, "SELECT id FROM storyboard_shots WHERE storyboard_id=? ORDER BY id", in.ID)
		if err != nil {
			return err
		}
		have, err := database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
		if err != nil {
			return err
		}
		if !slices.Equal(have, slices.Sorted(slices.Values(in.Shots))) {
			return plugin.ConflictError("The storyboard's shots have changed: order every shot it has now")
		}
		for position, id := range in.Shots {
			if _, err := tx.ExecContext(ctx, "UPDATE storyboard_shots SET position=? WHERE id=?", position+1, id); err != nil {
				return err
			}
		}
		return nil
	})
}

// words are what a shot asks of a model, before its characters.
func words(prompt, camera string) string { return strings.TrimSpace(prompt + "\n\n" + camera) }

// reworded is the steps that led to a shot's words once next takes the place of was.
func (s *service) reworded(ctx context.Context, was, next shotInput) provenance.PromptHistory {
	to := words(next.Prompt, next.Camera)
	history := was.history
	if !history.Began() {
		// One from before steps were kept.
		history = provenance.PromptHistory{{Step: provenance.StepAsked, Prompt: words(was.Prompt, was.Camera)}}
	}
	for _, step := range prompthistory.Beginning(ctx, to, "") {
		if step.Step == provenance.StepTyped {
			step.Step = provenance.StepEdited
		}
		history = history.With(step)
	}
	return history
}

// tidy trims a shot and refuses one that can't be kept.
func (t *shotInput) tidy() error {
	t.Prompt, t.Camera = strings.TrimSpace(t.Prompt), strings.TrimSpace(t.Camera)
	if t.Prompt == "" {
		return plugin.InputError("Give each shot a prompt")
	}
	if err := within("prompt", t.Prompt, maxPrompt); err != nil {
		return err
	}
	if err := within("camera", t.Camera, maxCamera); err != nil {
		return err
	}
	if t.Seconds < 1 || t.Seconds > settings.MaxVideoSeconds {
		return plugin.InputError(fmt.Sprintf("Keep each shot between 1 and %d seconds", settings.MaxVideoSeconds))
	}
	return nil
}

func within(name, text string, most int) error {
	if utf8.RuneCountInString(text) > most {
		return plugin.InputError(fmt.Sprintf("Keep the %s within %d characters", name, most))
	}
	return nil
}

func (s *service) insertShots(ctx context.Context, tx *sql.Tx, account, id int64, shots []shotInput) error {
	var have, last int
	if err := tx.QueryRowContext(ctx, "SELECT count(*),coalesce(max(position),0) FROM storyboard_shots WHERE storyboard_id=?", id).Scan(&have, &last); err != nil {
		return err
	}
	if have+len(shots) > maxShots {
		return plugin.InputError(fmt.Sprintf("Keep a storyboard within %d shots", maxShots))
	}
	for i, t := range shots {
		if t.Seconds == 0 {
			t.Seconds = defaultSeconds
		}
		if err := t.tidy(); err != nil {
			return err
		}
		if !t.history.Began() {
			t.history = prompthistory.Beginning(ctx, words(t.Prompt, t.Camera), "")
		}
		history, err := json.Marshal(t.history)
		if err != nil {
			return err
		}
		var added int64
		if err := tx.QueryRowContext(ctx, "INSERT INTO storyboard_shots(storyboard_id,position,prompt,camera,seconds,history) VALUES (?,?,?,?,?,?) RETURNING id",
			id, last+i+1, t.Prompt, t.Camera, t.Seconds, string(history)).Scan(&added); err != nil {
			return err
		}
		if err := setShotCast(ctx, tx, account, added, t.Characters); err != nil {
			return err
		}
	}
	return nil
}

func setCast(ctx context.Context, tx *sql.Tx, account, id int64, characters []int64) error {
	if err := owned(ctx, tx, account, characters); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM storyboard_characters WHERE storyboard_id=?", id); err != nil {
		return err
	}
	for _, character := range characters {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO storyboard_characters(storyboard_id,character_id) VALUES (?,?)", id, character); err != nil {
			return err
		}
	}
	return nil
}

func shotCast(ctx context.Context, tx *sql.Tx, shot int64) ([]int64, error) {
	rows, err := tx.QueryContext(ctx, "SELECT character_id FROM storyboard_shot_characters WHERE shot_id=? ORDER BY character_id", shot)
	if err != nil {
		return nil, err
	}
	return database.Collect(rows, func(rows *sql.Rows) (id int64, err error) { return id, rows.Scan(&id) })
}

func setShotCast(ctx context.Context, tx *sql.Tx, account, shot int64, characters []int64) error {
	if err := owned(ctx, tx, account, characters); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, "DELETE FROM storyboard_shot_characters WHERE shot_id=?", shot); err != nil {
		return err
	}
	for _, character := range characters {
		if _, err := tx.ExecContext(ctx, "INSERT OR IGNORE INTO storyboard_shot_characters(shot_id,character_id) VALUES (?,?)", shot, character); err != nil {
			return err
		}
	}
	return nil
}

// owned refuses characters that aren't the account's.
func owned(ctx context.Context, tx *sql.Tx, account int64, ids []int64) error {
	found, err := characters.CharactersByID(ctx, tx, account, ids)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if !slices.ContainsFunc(found, func(c characters.Character) bool { return c.ID == id }) {
			return plugin.InputError("Choose your own saved characters")
		}
	}
	return nil
}
