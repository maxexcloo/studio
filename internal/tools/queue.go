package tools

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"github.com/maxexcloo/studio/internal/plugin"
	"math"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (s services) queueActions() []string {
	actions := []string{"pause", "resume", "cancel", "cancel_waiting", "retry", "retry_smaller"}
	if s.enabled("cloud") {
		actions = append(actions, "run_locally")
	}
	actions = append(actions, "retry_failed", "retry_held", "switch_held", "clear_failed", "move", "speed", "pause_all", "resume_all")
	if s.enabled("dream") {
		actions = append(actions, "pause_dream", "resume_dream")
	}
	return actions
}

func (s services) queueTools() map[string]plugin.Tool {
	localDesc, localIDs, dreamDesc := "", "", ""
	if s.enabled("cloud") {
		localDesc = ", run_locally a failed cloud video on a local model"
		localIDs = ", run_locally"
	}
	if s.enabled("dream") {
		dreamDesc = "; pause_dream and resume_dream pause or resume only Dream for every account, leaving each account's own pause of it (judge_dream) as it is, and are for administrators"
	}
	return map[string]plugin.Tool{
		"queue": {Title: "Show Activity", Call: s.queue, InputSchema: plugin.Schema(`
"id":{"type":"integer","description":"One job's ID, as generate or reuse returned it, to read its progress and result links."},
"status":{"type":"array","items":{`+plugin.Enum(store.JobStatuses...)+`},"description":"Only jobs in these states."},
"chat":{"type":"boolean","description":"Only the jobs this conversation asked for."}`, ""),
			Description: "List the user's recent jobs, newest first, with the queue's state, each service's state as the Status button shows it, each job's group and the waiting jobs in the order they will run, or read one job. Only when the user asks: never poll."},
		"control_queue": {Title: "Control Activity", Mutates: true, Call: s.queueControl, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(s.queueActions()...)+`,"description":"What to do; retry_smaller remakes a failed job at a smaller size`+localDesc+`; retry_held and switch_held run a group's models held for failing again, on the same or the closest working model; speed sets a group's waiting jobs' speed; pause_all and resume_all pause or resume every account's queue and are for administrators`+dreamDesc+`."},
"speed":{`+plugin.Enum(store.Speeds...)+`,"description":"speed: full-speed runs the group first and alone, side-by-side slower beside local text, in the background; automatic lets Studio choose."},
"ids":{"type":"array","items":{"type":"integer"},"maxItems":100,"description":"cancel, retry, retry_smaller`+localIDs+` and move: job IDs."},
"group":{"type":"integer","minimum":1,"description":"Act on one group of jobs submitted together instead of the whole queue; speed, retry_held and switch_held need one."},
"model":{"type":"string","description":"pause and resume: only this model's waiting jobs in the group."},
"position":{"type":"integer","minimum":0,"maximum":999,"description":"move: where the jobs go, together and in their order, among the other waiting jobs, counting from 0."},
"chat":{"type":"boolean","description":"cancel_waiting: only the jobs this conversation asked for."}`, `"action"`),
			Description: "Pause or resume the user's queue, one group or one model in it, stop jobs or waiting work, retry jobs or every failed one, clear failed jobs, move a waiting job, or set a group's speed."},
	}
}

func (s services) queue(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		ID     int64    `json:"id"`
		Status []string `json:"status"`
		Chat   bool     `json:"chat"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.ID != 0 {
		return s.job(ctx, a, args.ID)
	}
	// A conversation's jobs carry it as their origin: Chat's own, or an MCP client's, else its token.
	from := queue.From(ctx)
	var jobs []store.Job
	var err error
	if args.Chat {
		jobs, err = s.Store.JobsFrom(ctx, a.ID, from, 25, args.Status...)
	} else {
		jobs, err = s.Store.ListJobs(ctx, a.ID, 0, math.MaxInt64, 25, args.Status...)
	}
	if err != nil {
		return nil, err
	}
	s.Queue.Annotate(ctx, jobs)
	state, err := s.Store.QueueState(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	waiting, err := s.Store.Waiting(ctx, a.ID)
	if err != nil {
		return nil, err
	}
	type next struct {
		Position int    `json:"position"`
		ID       int64  `json:"id"`
		Kind     string `json:"kind"`
		Model    string `json:"model"`
		Prompt   string `json:"prompt,omitempty"`
	}
	order := make([]next, 0, len(waiting))
	for i, job := range waiting {
		if args.Chat && (job.Origin != from.Kind || job.OriginRef != from.Ref) {
			continue
		}
		order = append(order, next{i + 1, job.ID, job.Kind, job.Model, job.Prompt})
	}
	services, err := read(ctx, s.admin().Status, a, plugin.None{})
	return map[string]any{"queue": state, "services": services, "jobs": jobs, "waiting": order}, err
}

func (s services) queueControl(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string  `json:"action"`
		IDs      []int64 `json:"ids"`
		Group    int64   `json:"group"`
		Model    string  `json:"model"`
		Position int     `json:"position"`
		Chat     bool    `json:"chat"`
		Speed    string  `json:"speed"`
	}
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Group < 0 || len(args.IDs) > 100 {
		return nil, invalid("name up to 100 jobs and a positive group")
	}
	needIDs := func() error {
		if !store.ValidSelection(args.IDs) {
			return invalid("give " + args.Action + " job IDs")
		}
		return nil
	}
	switch args.Action {
	case "pause", "resume":
		if args.Group > 0 {
			return s.Queue.PauseGroup(ctx, a.ID, args.Group, args.Model, args.Action == "pause")
		}
		if args.Model != "" {
			return nil, invalid("give a group with a model to " + args.Action)
		}
		return s.Queue.Pause(ctx, a.ID, args.Action == "pause")
	case "cancel":
		if args.Group > 0 {
			return s.Queue.CancelGroup(ctx, a.ID, args.Group, false)
		}
		if err := needIDs(); err != nil {
			return nil, err
		}
		return s.Queue.CancelEach(ctx, a.ID, args.IDs)
	case "cancel_waiting":
		if args.Group > 0 {
			return s.Queue.CancelGroup(ctx, a.ID, args.Group, true)
		}
		if args.Chat {
			return s.Queue.CancelWaitingFrom(ctx, a.ID, queue.From(ctx))
		}
		return s.Queue.CancelWaiting(ctx, a.ID)
	case "retry":
		if err := needIDs(); err != nil {
			return nil, err
		}
		return s.Queue.RetryEach(ctx, a, args.IDs), nil
	case "retry_smaller", "run_locally":
		if args.Action == "run_locally" && !s.enabled("cloud") {
			return nil, plugin.Choose(s.queueActions())
		}
		if len(args.IDs) != 1 {
			return nil, invalid("give " + args.Action + " one job ID")
		}
		if args.Action == "run_locally" {
			return s.Queue.RunLocally(ctx, a, args.IDs[0])
		}
		return s.Queue.RetrySmaller(ctx, a, args.IDs[0])
	case "retry_failed":
		return s.Queue.RetryFailed(ctx, a, args.Group)
	case "retry_held", "switch_held":
		if args.Group == 0 {
			return nil, invalid("give " + args.Action + " a group")
		}
		return s.Queue.RetryHeld(ctx, a, args.Group, args.Action == "switch_held")
	case "clear_failed":
		n, err := s.Store.ArchiveFailed(ctx, a.ID, args.Group)
		if err == nil {
			store.QueueCleared.Publish(s.Publish, a.ID, store.Cleared{Cleared: n})
		}
		return map[string]int64{"cleared": n}, err
	case "move":
		if err := needIDs(); err != nil {
			return nil, err
		}
		return s.Queue.Move(ctx, a.ID, args.IDs, args.Position)
	case "speed":
		speed, ok := store.SpeedOf(args.Speed)
		if args.Group == 0 || !ok {
			return nil, invalid("give speed a group and automatic, full-speed or side-by-side")
		}
		return s.Queue.SetGroupSpeed(ctx, a.ID, args.Group, speed)
	case "pause_all", "resume_all":
		if a.Role != store.Administrator {
			return nil, store.ErrForbidden
		}
		if err := s.Queue.Hold(ctx, args.Action == "pause_all"); err != nil {
			return nil, err
		}
		return map[string]bool{"held": args.Action == "pause_all"}, nil
	case "pause_dream", "resume_dream":
		if !s.enabled("dream") {
			return nil, plugin.Choose(s.queueActions())
		}
		if a.Role != store.Administrator {
			return nil, store.ErrForbidden
		}
		if err := s.Queue.HoldDream(ctx, args.Action == "pause_dream"); err != nil {
			return nil, err
		}
		return map[string]bool{"dreamHeld": args.Action == "pause_dream"}, nil
	}
	return nil, plugin.Choose(s.queueActions())
}

// job reads one job, as its newest retry where it ran again, and once done its result links.
func (s services) job(ctx context.Context, a store.Account, id int64) (any, error) {
	job, err := s.Store.LatestJob(ctx, a.ID, id)
	if err != nil {
		return nil, err
	}
	shown := []store.Job{job}
	s.Queue.Annotate(ctx, shown)
	results := []any{}
	for _, mediaID := range job.ResultIDs {
		m, err := s.Store.Media(ctx, a.ID, mediaID)
		if errors.Is(err, sql.ErrNoRows) {
			continue
		}
		if err != nil {
			return nil, err
		}
		results = append(results, plugin.MediaLinks(m))
	}
	out := map[string]any{"job": shown[0], "results": results}
	steps, err := s.Store.JobPromptHistory(ctx, a.ID, job.ID)
	if taken := s.promptHistory(ctx, steps); len(taken) > 0 {
		out["promptHistory"] = taken
	}
	return out, err
}
