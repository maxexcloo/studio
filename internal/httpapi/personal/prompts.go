package personal

import (
	"cmp"
	"context"
	"strconv"
	"strings"

	"github.com/maxexcloo/studio/internal/httpapi/core"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/recentprompts"
)

// recent names one of an account's lists of recent prompts.
type recent struct {
	// Field keeps the prompt's and the negative prompt's apart; the prompt's unless named.
	Field string `json:"-" query:"field"`
	// Kind is image, video or audio, which each keep their own; images' unless named.
	Kind string `json:"-" query:"kind"`
}

func (in recent) list() (field, kind string, err error) {
	field, kind = cmp.Or(in.Field, "prompt"), cmp.Or(in.Kind, "image")
	if field != "prompt" && field != "negative" {
		return "", "", plugin.ToolError{Message: "Choose the prompt or the negative prompt"}
	}
	if kind != "image" && kind != "video" && kind != "audio" {
		return "", "", plugin.ToolError{Message: "Choose images, videos or audio"}
	}
	return field, kind, nil
}

type promptSearch struct {
	recent
	Text string `json:"-" query:"q"`
}

func (a API) prompts(ctx context.Context, account accounts.Account, in promptSearch) ([]recentprompts.PromptRecord, error) {
	field, kind, err := in.list()
	if err != nil {
		return nil, err
	}
	if len(in.Text) > 512 {
		return nil, plugin.ToolError{Message: "Prompt search is too long"}
	}
	return a.DB.Prompts.Recent(ctx, account.ID, field, kind, in.Text)
}

type promptLike struct {
	recent
	Prompt string `json:"prompt"`
}

func (a API) likePrompt(ctx context.Context, account accounts.Account, in promptLike) (recentprompts.PromptRecord, error) {
	field, kind, err := in.list()
	if err != nil {
		return recentprompts.PromptRecord{}, err
	}
	if prompt := strings.TrimSpace(in.Prompt); prompt == "" || len(prompt) > 16384 {
		return recentprompts.PromptRecord{}, plugin.ToolError{Message: "Write a prompt to like"}
	}
	record, err := a.DB.Prompts.LikePrompt(ctx, account.ID, field, kind, in.Prompt)
	return a.promptSaved(account, record, err)
}

type promptID struct {
	ID int64 `json:"-" path:"id" label:"prompt"`
}

type promptPin struct {
	promptID
	Pinned bool `json:"pinned"`
}

func (a API) pinPrompt(ctx context.Context, account accounts.Account, in promptPin) (recentprompts.PromptRecord, error) {
	record, err := a.DB.Prompts.PinPrompt(ctx, account.ID, in.ID, in.Pinned)
	return a.promptSaved(account, record, err)
}

func (a API) promptSaved(account accounts.Account, record recentprompts.PromptRecord, err error) (recentprompts.PromptRecord, error) {
	if err != nil {
		return recentprompts.PromptRecord{}, core.ItemError(err)
	}
	recentprompts.PromptChanged.Publish(a.Events.Publish, account.ID, record)
	return record, nil
}

func (a API) forgetPrompt(ctx context.Context, account accounts.Account, in promptID) (plugin.None, error) {
	if err := a.DB.Prompts.ForgetPrompt(ctx, account.ID, in.ID); err != nil {
		return plugin.None{}, core.ItemError(err)
	}
	recentprompts.PromptsRemoved.Publish(a.Events.Publish, account.ID, recentprompts.PromptRemoved{ID: strconv.FormatInt(in.ID, 10)})
	return plugin.None{}, nil
}

func (a API) clearPrompts(ctx context.Context, account accounts.Account, in recent) (plugin.None, error) {
	field, kind, err := in.list()
	if err != nil {
		return plugin.None{}, err
	}
	if err := a.DB.Prompts.ClearPrompts(ctx, account.ID, field, kind); err != nil {
		return plugin.None{}, err
	}
	recentprompts.PromptsRemoved.Publish(a.Events.Publish, account.ID, recentprompts.PromptRemoved{})
	return plugin.None{}, nil
}
