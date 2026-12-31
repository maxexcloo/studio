package storyboard

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/settings"
	"github.com/maxexcloo/studio/internal/tools"
)

func (s *service) tools() map[string]plugin.Tool {
	actions := []string{"list", "get", "create", "edit", "add_shots", "edit_shot", "order", "make_stills", "approve", "make_video", "write"}
	count := fmt.Sprintf(`,"count":{"type":"integer","minimum":1,"maximum":%d,"description":"write: how many shots; %d when omitted."}`, maxWritten, defaultWritten)
	about := "list storyboards; get one; create one, with its shots or without; edit its title, brief, characters, aspect or models; add_shots after its last; edit_shot, which leaves the rest as they are; order its shots; make_stills queues one picture for each shot without a still that matches it; approve stills the person has seen and chosen; make_video, once every still is approved, makes a clip from each and joins them in order; or have Studio's text model write its shots from its brief while it has none"
	listed, _ := json.Marshal(actions)
	shapes, _ := json.Marshal(aspects)
	fields := fmt.Sprintf(`"prompt":{"type":"string","description":"What the shot shows and what happens in it, complete on its own, in American English."},
"camera":{"type":"string","description":"Its framing and camera movement."},
"seconds":{"type":"integer","minimum":1,"maximum":%d,"description":"The length asked for; %d for a new shot when omitted. A video model makes only some lengths, so the result's length says how long the shot comes out, and the storyboard's how long they all run."}`, settings.MaxVideoSeconds, defaultSeconds)
	people := `{"type":"array","items":{"type":"string"},"description":"%s"}`
	return map[string]plugin.Tool{
		"storyboard": {Title: "Storyboard", Mutates: true, Call: s.call(actions), InputSchema: plugin.Schema(`
"action":{"enum":`+string(listed)+`,"description":"`+about+`."},
"id":{"type":"integer","description":"The storyboard."},
"title":{"type":"string","description":"create and edit: its title."},
"brief":{"type":"string","description":"create and edit: the story or idea its shots tell."},
"characters":`+fmt.Sprintf(people, "Saved character names: create and edit, those the storyboard is about; edit_shot, those in the shot.")+`,
"shots":{"type":"array","maxItems":`+fmt.Sprint(maxShots)+`,"description":"create and add_shots: the shots, in playing order.","items":{"type":"object","additionalProperties":false,"required":["prompt"],"properties":{
`+fields+`,"characters":`+fmt.Sprintf(people, "Names of the saved characters in it.")+`}}},
"shot":{"type":"integer","description":"edit_shot: the shot's ID."},
`+fields+`,
"order":{"type":"array","items":{"type":"integer"},"description":"order: every shot's ID, in the new playing order."},
"aspect":{"enum":`+string(shapes)+`,"description":"create and edit: the shape its stills and clips share; 16:9 when omitted. Changing it puts every one out of date."},
"image_model":{"type":"string","description":"create and edit: the image model that makes its stills, or fast or quality, only when asked; empty for the account's default."},
"video_model":{"type":"string","description":"create and edit: the video model that makes its clips, likewise."},
"remake":{"type":"array","items":{"type":"integer"},"minItems":1,"description":"make_stills and make_video: make new stills or clips for only these shots, by ID, leaving the others."},
"stills":{"type":"array","items":{"type":"integer"},"minItems":1,"description":"approve: the IDs of the stills, never before the person has said they are right."},
"withdraw":{"type":"boolean","description":"approve: take the stills' approval back."}`+count, `"action"`),
			Description: "Plan a video as a storyboard: an ordered list of shots, each with a prompt, length, camera and characters, then a still of each to approve, then the video."},
		"delete_storyboard": {Title: "Delete Storyboard", Mutates: true, Destructive: true, Call: s.deleteTool, InputSchema: plugin.Schema(`
"id":{"type":"integer","description":"The storyboard."},
"shots":{"type":"array","items":{"type":"integer"},"minItems":1,"description":"Delete only these shots, by ID, and keep the storyboard."}`, `"id"`),
			Description: "Permanently delete a storyboard, or only some of its shots."},
	}
}

// opened is a storyboard with the address that shows it.
type opened struct {
	storyboard
	App string `json:"app"`
	// Jobs are the stills or clips being made, which Chat shows as they arrive.
	Jobs []openedJob `json:"jobs,omitempty"`
}

type openedJob struct {
	ID     int64  `json:"id"`
	Kind   string `json:"kind"`
	Status string `json:"status"`
}

func open(b storyboard, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	b.Lengths = nil
	return opened{storyboard: b, App: fmt.Sprintf("/storyboard/%d", b.ID)}, nil
}

// queued is a storyboard with the work under way on its shots.
func queued(b storyboard, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	b.Lengths = nil
	out := opened{storyboard: b, App: fmt.Sprintf("/storyboard/%d", b.ID)}
	for _, t := range b.Shots {
		if t.Job.open() {
			out.Jobs = append(out.Jobs, openedJob{t.Job.ID, "image", t.Job.Status})
		}
		if t.ClipJob.open() {
			out.Jobs = append(out.Jobs, openedJob{t.ClipJob.ID, "video", t.ClipJob.Status})
		}
	}
	return out, nil
}

type toolShot struct {
	Prompt     string   `json:"prompt"`
	Camera     string   `json:"camera"`
	Seconds    int      `json:"seconds"`
	Characters []string `json:"characters"`
}

func (s *service) call(actions []string) func(context.Context, accounts.Account, json.RawMessage) (any, error) {
	return func(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
		var args struct {
			Action     string     `json:"action"`
			ID         int64      `json:"id"`
			Title      *string    `json:"title"`
			Brief      *string    `json:"brief"`
			Characters *[]string  `json:"characters"`
			Shots      []toolShot `json:"shots"`
			Shot       int64      `json:"shot"`
			Prompt     *string    `json:"prompt"`
			Camera     *string    `json:"camera"`
			Seconds    *int       `json:"seconds"`
			Order      []int64    `json:"order"`
			Count      int        `json:"count"`
			Aspect     *string    `json:"aspect"`
			ImageModel *string    `json:"image_model"`
			VideoModel *string    `json:"video_model"`
			Remake     []int64    `json:"remake"`
			Stills     []int64    `json:"stills"`
			Withdraw   bool       `json:"withdraw"`
		}
		if err := plugin.Arguments(raw, &args); err != nil {
			return nil, err
		}
		if !slices.Contains(actions, args.Action) {
			return nil, plugin.Choose(actions)
		}
		var cast *[]int64
		if args.Characters != nil {
			ids, err := s.characters(ctx, a, *args.Characters)
			if err != nil {
				return nil, err
			}
			cast = &ids
		}
		var written []string
		if args.Prompt != nil {
			written = append(written, *args.Prompt)
		}
		if args.Camera != nil {
			written = append(written, *args.Camera)
		}
		shots := make([]shotInput, len(args.Shots))
		for i, t := range args.Shots {
			written = append(written, words(t.Prompt, t.Camera))
			ids, err := s.characters(ctx, a, t.Characters)
			if err != nil {
				return nil, err
			}
			shots[i] = shotInput{Prompt: t.Prompt, Camera: t.Camera, Seconds: t.Seconds, Characters: ids}
		}
		if err := tools.WantedWords(ctx, s.Services, a, written...); err != nil {
			return nil, err
		}
		for kind, model := range map[string]*string{"image": args.ImageModel, "video": args.VideoModel} {
			// A storyboard keeps a class (fast or quality) as chosen, to follow what it comes to.
			if model == nil || settings.IsSpeed(*model) {
				continue
			}
			id, err := tools.Model(ctx, s.Services, a, kind, *model)
			if err != nil {
				return nil, err
			}
			*model = id
		}
		board := named{args.ID}
		switch args.Action {
		case "list":
			list, err := s.list(ctx, a, plugin.None{})
			return map[string]any{"storyboards": list}, err
		case "get":
			return open(s.detail(ctx, a, board))
		case "create":
			form := createForm{Shots: shots}
			if args.Title != nil {
				form.Title = *args.Title
			}
			if args.Brief != nil {
				form.Brief = *args.Brief
			}
			if cast != nil {
				form.Characters = *cast
			}
			if args.Aspect != nil {
				form.Aspect = *args.Aspect
			}
			if args.ImageModel != nil {
				form.ImageModel = *args.ImageModel
			}
			if args.VideoModel != nil {
				form.VideoModel = *args.VideoModel
			}
			return open(s.create(ctx, a, form))
		case "edit":
			return open(s.edit(ctx, a, editForm{board, args.Title, args.Brief, cast, args.Aspect, args.ImageModel, args.VideoModel}))
		case "add_shots":
			return open(s.addShots(ctx, a, shotsForm{board, shots}))
		case "edit_shot":
			return open(s.editShot(ctx, a, shotForm{namedShot{board, args.Shot}, args.Prompt, args.Camera, args.Seconds, cast}))
		case "order":
			return open(s.order(ctx, a, orderForm{board, args.Order}))
		case "make_stills":
			return queued(s.makeStills(ctx, a, stillsForm{board, args.Remake}))
		case "make_video":
			return queued(s.makeVideo(ctx, a, videoForm{board, args.Remake}))
		case "approve":
			return open(s.approve(ctx, a, approvalForm{board, args.Stills, args.Withdraw}))
		}
		return open(s.write(ctx, a, writeForm{named: board, Count: args.Count}))
	}
}

func (s *service) deleteTool(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID    int64   `json:"id"`
		Shots []int64 `json:"shots"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Shots == nil {
		return s.remove(ctx, a, named{args.ID})
	}
	return open(s.removeShots(ctx, a, args.ID, args.Shots))
}

// characters are the IDs of the account's saved characters of these names.
func (s *service) characters(ctx context.Context, a accounts.Account, names []string) ([]int64, error) {
	var ids []int64
	for _, name := range names {
		c, err := s.Store.Characters.CharacterNamed(ctx, a.ID, name)
		if errors.Is(err, sql.ErrNoRows) {
			return nil, plugin.ToolError{Message: "No character is named " + strings.TrimSpace(name) + "; characters lists them"}
		}
		if err != nil {
			return nil, err
		}
		ids = append(ids, c.ID)
	}
	return ids, nil
}
