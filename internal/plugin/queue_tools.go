package plugin

import (
	"context"
	"encoding/json"
	"math"

	"github.com/maxexcloo/studio/internal/store"
)

func (s Services) queueTools() map[string]Tool {
	return map[string]Tool{
		"queue": {Title: "Manage Queue", Mutates: true, Destructive: true, Call: s.queue, InputSchema: schemaFor(`
"action":{"enum":["list","pause","resume","cancel","cancel_waiting","retry","retry_failed","clear_failed","move","pause_all","resume_all"]},
"ids":{"type":"array","items":{"type":"integer"},"maxItems":100,"description":"cancel, retry and move: job ids."},
"group":{"type":"integer","description":"Act on one group of jobs submitted together instead of the whole queue."},
"status":{"type":"array","items":{"enum":["queued","running","cancelling","done","failed","cancelled"]},"description":"list: only these states."},
"position":{"type":"integer","minimum":0,"maximum":999,"description":"move: the job's new place among waiting jobs."}`, `"action"`),
			Description: "List the user's jobs, pause or resume the queue or one group, cancel jobs or waiting work, retry jobs or every failed one, clear failed jobs, or move a waiting job. Administrators can pause and resume every account's queue."},
	}
}

func (s Services) queue(ctx context.Context, a store.Account, raw json.RawMessage) (any, error) {
	var args struct {
		Action   string   `json:"action"`
		IDs      []int64  `json:"ids"`
		Group    int64    `json:"group"`
		Status   []string `json:"status"`
		Position int      `json:"position"`
	}
	if err := Arguments(raw, &args); err != nil {
		return nil, err
	}
	if args.Group < 0 || len(args.IDs) > 100 {
		return nil, invalid("name up to 100 jobs and a positive group")
	}
	needIDs := func() error {
		if !store.ValidSelection(args.IDs) {
			return invalid(args.Action + " needs job ids")
		}
		return nil
	}
	switch args.Action {
	case "list":
		jobs, err := s.Store.ListJobs(ctx, a.ID, math.MaxInt64, 25, args.Status...)
		if err != nil {
			return nil, err
		}
		state, err := s.Store.QueueState(ctx, a.ID)
		return map[string]any{"queue": state, "jobs": jobs}, err
	case "pause", "resume":
		if args.Group > 0 {
			return s.Queue.PauseGroup(ctx, a.ID, args.Group, args.Action == "pause")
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
		return s.Queue.CancelWaiting(ctx, a.ID)
	case "retry":
		if err := needIDs(); err != nil {
			return nil, err
		}
		return s.Queue.RetryEach(ctx, a, args.IDs)
	case "retry_failed":
		return s.Queue.RetryFailed(ctx, a, args.Group)
	case "clear_failed":
		n, err := s.Store.ArchiveFailed(ctx, a.ID, args.Group)
		if err == nil {
			s.PublishCore(a.ID, "queue.cleared", map[string]int64{"cleared": n})
		}
		return map[string]int64{"cleared": n}, err
	case "move":
		if len(args.IDs) != 1 {
			return nil, invalid("move takes one job id")
		}
		return s.Queue.Move(ctx, a.ID, args.IDs[0], args.Position)
	case "pause_all", "resume_all":
		if a.Role != store.Administrator {
			return nil, store.ErrForbidden
		}
		if err := s.Queue.Hold(ctx, args.Action == "pause_all"); err != nil {
			return nil, err
		}
		return map[string]bool{"held": args.Action == "pause_all"}, nil
	}
	return nil, invalid("unknown queue action")
}
