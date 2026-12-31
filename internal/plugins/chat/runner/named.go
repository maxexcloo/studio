package runner

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/promptlist"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/queue/jobrequest"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/listing"
)

// runTool runs a call as callTool does. A generate call whose model named no run queues at once
// under the start of the person's request, and gets its title and notes from a writer afterwards.
func (s *Service) runTool(ctx context.Context, a accounts.Account, c wire.Conversation, asked, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	if name != "generate" {
		return s.callTool(ctx, a, c, asked, name, tool, args)
	}
	was := ""
	titled, noted := namedIn(args)
	if !titled {
		was = cmp.Or(prompts.MenuText(asked, 60), c.Title)
		ctx = jobrequest.WithRunTitle(ctx, was)
	}
	result, err := s.callTool(ctx, a, c, asked, name, tool, args)
	if err != nil || titled && noted {
		return result, err
	}
	raw, err := json.Marshal(result)
	if err != nil {
		return nil, err
	}
	var queued struct{ Jobs []struct{ ID int64 } }
	if json.Unmarshal(raw, &queued) != nil || len(queued.Jobs) == 0 {
		return result, nil
	}
	jobs := make([]int64, len(queued.Jobs))
	for i, job := range queued.Jobs {
		jobs[i] = job.ID
	}
	s.nameUnnamed(a, c, asked, args, promptlist.Of(string(args)), jobs, was)
	return result, nil
}

// namedIn reports whether a generate call's arguments name its run, by its title rather than
// its prompts' own, and whether they give its notes.
func namedIn(args json.RawMessage) (titled, noted bool) {
	var given struct{ Title, Notes string }
	_ = json.Unmarshal(args, &given)
	return strings.TrimSpace(given.Title) != "", strings.TrimSpace(given.Notes) != ""
}

// nameUnnamed has a writer give the run these jobs joined the title or notes its call left out,
// after the reply moves on. The run is titled was meanwhile.
func (s *Service) nameUnnamed(a accounts.Account, c wire.Conversation, asked string, args json.RawMessage, prompts []string, jobs []int64, was string) {
	titled, noted := namedIn(args)
	if titled && noted {
		return
	}
	if titled {
		was = ""
	}
	s.wg.Go(func() {
		if err := s.nameRun(s.Context, a, c, asked, prompts, jobs, was); err != nil && s.Context.Err() == nil {
			slog.Warn("Chat could not name a run", "conversation", c.ID, "error", err)
		}
	})
}

// nameRun gives queued jobs' runs the title and notes their call left out, written from the
// person's request and the call's prompts. Only a run still titled was takes the title, so one the
// person has named keeps theirs.
func (s *Service) nameRun(ctx context.Context, a accounts.Account, c wire.Conversation, request string, prompts []string, jobs []int64, was string) error {
	title, notes, err := s.writer.RunName(ctx, a, c, request, prompts)
	if err != nil {
		return err
	}
	if was == "" {
		title = ""
	}
	return s.applyName(ctx, a, jobs, was, title, notes)
}

// applyName titles queued jobs' runs still titled was and notes those without any.
func (s *Service) applyName(ctx context.Context, a accounts.Account, jobs []int64, was, title, notes string) error {
	sets, err := s.Store.Items.NameRun(ctx, a.ID, jobs, was, title, notes)
	if err != nil {
		return err
	}
	for _, set := range sets {
		// A run with nothing made yet isn't listed.
		listed, err := s.Store.Listing.Sets(ctx, a.ID, listing.GalleryFilter{Set: set.ID}, 0, 1)
		if err != nil {
			return err
		}
		if len(listed) > 0 {
			set = listed[0]
		}
		items.SetUpdated.Publish(s.Publish, a.ID, set)
	}
	return nil
}
