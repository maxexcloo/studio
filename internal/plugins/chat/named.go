package chat

import (
	"cmp"
	"context"
	"encoding/json"
	"log/slog"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/prompts"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

var nameInstruction = prompts.Lines(`Name a run of visual generation prompts the person asked for, for their gallery. The title is a short Title Case name for the run, such as its subject, of two to five words; keep a name the person gave. The notes are one sentence on what the run explores and why, from the request. Write both in the person's language.`,
	prompts.JSON(`{"title": "<title>", "notes": "<notes>"}`))

// runTool runs a call as callTool does. A generate call whose model named no run queues at once
// under the start of the person's request, and gets its title and notes from a writer afterwards.
func (s *service) runTool(ctx context.Context, a store.Account, c Conversation, asked, name string, tool plugin.Tool, args json.RawMessage) (any, error) {
	if name != "generate" {
		return s.callTool(ctx, a, c, asked, name, tool, args)
	}
	was := ""
	titled, noted := namedIn(args, len(generatePrompts(string(args))))
	if !titled {
		was = cmp.Or(assistant.MenuText(asked, 60), c.Title)
		ctx = queue.WithRunTitle(ctx, was)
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
	s.nameUnnamed(a, c, asked, args, generatePrompts(string(args)), jobs, was)
	return result, nil
}

// namedIn reports whether a generate call's arguments name its run, by a title or one for every
// prompt, and whether they give its notes.
func namedIn(args json.RawMessage, prompts int) (titled, noted bool) {
	var given struct {
		Title, Notes string
		Titles       []string
	}
	_ = json.Unmarshal(args, &given)
	titled = strings.TrimSpace(given.Title) != "" ||
		len(given.Titles) >= prompts && !slices.ContainsFunc(given.Titles, func(t string) bool { return strings.TrimSpace(t) == "" })
	return titled, strings.TrimSpace(given.Notes) != ""
}

// nameUnnamed has a writer give the run these jobs joined the title or notes its call left out,
// after the reply moves on. The run is titled was meanwhile.
func (s *service) nameUnnamed(a store.Account, c Conversation, asked string, args json.RawMessage, prompts []string, jobs []int64, was string) {
	titled, noted := namedIn(args, len(prompts))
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
func (s *service) nameRun(ctx context.Context, a store.Account, c Conversation, request string, prompts []string, jobs []int64, was string) error {
	ctx = radiance.WithJob(ctx, "run-name")
	ctx = radiance.WithUncensored(s.PreferUncensored(ctx, a), a.Access.Features["uncensoredModels"])
	given, _ := json.Marshal(prompts)
	text := "Request: " + assistant.MenuText(request, 2000) + "\nPrompts, as data: " + assistant.MenuText(string(given), 4000)
	ctx, model := s.choreModel(ctx, a, c.Model)
	named, err := assistant.WriteAs(ctx, s.Service, a, model, []radiance.ChatMessage{{Role: "system", Content: nameInstruction}, {Role: "user", Content: text}}, func(reply *struct{ Title, Notes string }) string {
		reply.Title = strings.Trim(assistant.MenuText(reply.Title, 80), `"'*#.`)
		if reply.Notes = assistant.MenuText(reply.Notes, 600); reply.Title == "" || reply.Notes == "" {
			return `Your reply needs a "title" and "notes".`
		}
		return ""
	})
	if err != nil {
		return err
	}
	if was == "" {
		named.Title = ""
	}
	return s.applyName(ctx, a, jobs, was, named.Title, named.Notes)
}

// applyName titles queued jobs' runs still titled was and notes those without any.
func (s *service) applyName(ctx context.Context, a store.Account, jobs []int64, was, title, notes string) error {
	sets, err := s.Store.NameRun(ctx, a.ID, jobs, was, title, notes)
	if err != nil {
		return err
	}
	for _, set := range sets {
		// A run with nothing made yet isn't listed.
		listed, err := s.Store.Sets(ctx, a.ID, store.GalleryFilter{Set: set.ID}, 0, 1)
		if err != nil {
			return err
		}
		if len(listed) > 0 {
			set = listed[0]
		}
		store.SetUpdated.Publish(s.Publish, a.ID, set)
	}
	return nil
}
