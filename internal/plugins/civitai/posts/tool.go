package posts

import (
	"context"
	"encoding/json"
	"slices"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

var actions = []string{"list", "check", "draft", "refresh", "publish", "delete"}

type arguments struct {
	Action      string  `json:"action"`
	IDs         []int64 `json:"ids"`
	Post        int64   `json:"post"`
	Title       string  `json:"title"`
	Description string  `json:"description"`
	Prompts     *bool   `json:"send_prompts"`
	Accepted    bool    `json:"accepted"`
	Again       bool    `json:"again"`
}

// asks holds a call in Chat until the person allows it: one that publishes, deletes, or posts items they
// should be told of first.
func asks(raw json.RawMessage) bool {
	var args arguments
	return json.Unmarshal(raw, &args) == nil && (args.Action == "publish" || args.Action == "delete" || args.Action == "draft" && args.Accepted)
}

// Tool is the tool that posts to Civitai. Only its publish action publishes.
func (s *Service) Tool() plugin.Tool {
	return plugin.Tool{Title: "Post to Civitai", Mutates: true, Asks: asks, Call: s.call, InputSchema: plugin.Schema(`
"action":{`+plugin.Enum(actions...)+`,"description":"draft uploads gallery images and videos as one private draft and returns its link; check says what to tell the user before that; list lists the posts made from Studio; refresh brings one into line with Civitai, or looks again for one in state unsure; publish makes a draft public, only when the user asked for that in words; delete deletes a draft, or forgets a failed or unsure post."},
"ids":{"type":"array","items":{"type":"integer"},"minItems":1,"maxItems":20,"description":"check and draft: the gallery items, in the post's order."},
"post":{"type":"integer","description":"refresh, publish and delete: the post, by its id from list or draft."},
"title":{"type":"string","maxLength":255,"description":"draft: the post's title."},
"description":{"type":"string","description":"draft: the post's text."},
"send_prompts":{"type":"boolean","description":"draft: whether Civitai gets each item's prompt and settings, true unless the user doesn't want that."},
"accepted":{"type":"boolean","description":"draft: true only once the user was told which items are hidden, imported or made from references and still wants them posted."},
"again":{"type":"boolean","description":"draft: true to post items that are on Civitai already once more, when the user asks."}`, `"action"`),
		Description: "Post the user's gallery images and videos to their own Civitai account as a private draft, and publish or delete a draft. Only when the user asks; never publish unless they asked to publish. Needs the user's Civitai account connected in Settings."}
}

func (s *Service) call(ctx context.Context, a accounts.Account, raw json.RawMessage) (any, error) {
	var args arguments
	if err := plugin.Arguments(raw, &args); err != nil {
		return nil, err
	}
	if !slices.Contains(actions, args.Action) {
		return nil, plugin.Choose(actions)
	}
	switch args.Action {
	case "list":
		return s.List(ctx, a, plugin.None{})
	case "check":
		_, notices, err := s.choose(ctx, a.ID, args.IDs)
		return notices, err
	case "refresh":
		return s.Refresh(ctx, a, postRef{args.Post})
	case "publish":
		return s.PublishDraft(ctx, a, postRef{args.Post})
	case "delete":
		return s.Delete(ctx, a, postRef{args.Post})
	}
	p, done, err := s.start(ctx, a, draftForm{Media: args.IDs, Title: args.Title, Description: args.Description,
		Prompts: args.Prompts == nil || *args.Prompts, Accepted: args.Accepted, Again: args.Again})
	if err != nil {
		return nil, err
	}
	select {
	case <-done:
	case <-s.Context.Done():
		return p, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if p, err = s.post(ctx, a.ID, p.ID); err == nil && p.State == failed {
		return nil, plugin.ToolError{Message: p.Problem, Status: 502}
	}
	return p, err
}
