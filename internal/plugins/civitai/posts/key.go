package posts

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/civitai/site"
	"github.com/maxexcloo/studio/internal/remote"
)

// What a Civitai key may do, as the numbers Civitai gives its permissions. A full key may do everything, and
// is the only kind that sees the account's drafts.
const (
	mediaWrite  = 64
	mediaDelete = 128
	fullAccess  = 33554431
)

const (
	noWrite  = "This Civitai key can't add posts. On Civitai, make a key that may write Media & Posts, or one with Full Access, then connect it in Settings › Connections"
	noDelete = "This Civitai key can't delete posts. Delete the draft on Civitai, or connect a key that may delete Media & Posts in Settings › Connections"
	refused  = "Civitai refused the key. Connect another in Settings › Connections"
	silent   = "Civitai isn't answering"
)

// holder is whose a key is and what it may do.
type holder struct {
	key, username string
	// scope is what it may do, -1 when Civitai doesn't say.
	scope int64
}

func (h holder) may(permission int64) bool { return h.scope < 0 || h.scope&permission == permission }

// seesDrafts reports whether Civitai shows the key the account's drafts.
func (h holder) seesDrafts() bool { return h.scope >= 0 && h.may(fullAccess) }

// holder asks Civitai about the account's connected key, and refuses one that may not do what is needed.
func (s *Service) holder(ctx context.Context, account, permission int64, without string) (holder, error) {
	key, err := s.site.Connected(ctx, account)
	if err != nil {
		return holder{}, err
	}
	if key == "" {
		return holder{}, plugin.ConflictError("Connect your Civitai account in Settings › Connections first")
	}
	client, err := remote.New(s.site.Client.Base.String(), key, 20*time.Second)
	if err != nil {
		return holder{}, err
	}
	var me struct {
		Username   string `json:"username"`
		Status     string `json:"status"`
		TokenScope *int64 `json:"tokenScope"`
	}
	if err := client.JSON(ctx, "GET", "/me", nil, &me); err != nil {
		if denied(err) {
			return holder{}, plugin.ConflictError(refused)
		}
		return holder{}, plugin.Refuse(502, silent)
	}
	if me.Username == "" {
		return holder{}, plugin.Refuse(502, silent)
	}
	h := holder{key: key, username: me.Username, scope: -1}
	if me.TokenScope != nil {
		h.scope = *me.TokenScope
	}
	if !h.may(permission) {
		return h, plugin.ConflictError(without)
	}
	if permission == mediaWrite && (me.Status == "muted" || me.Status == "banned") {
		return h, plugin.ConflictError("Civitai has stopped this account from posting")
	}
	return h, nil
}

// owner is holder for a post made already, which another Civitai account's key can't reach.
func (s *Service) owner(ctx context.Context, account int64, p Post, permission int64, without string) (holder, error) {
	h, err := s.holder(ctx, account, permission, without)
	if err == nil && !strings.EqualFold(h.username, p.username) {
		return h, plugin.ConflictError("This post is on " + p.username + "'s Civitai account, which isn't the one connected")
	}
	return h, err
}

func denied(err error) bool {
	upstream, ok := errors.AsType[*remote.Error](err)
	return ok && (upstream.Status == 401 || upstream.Status == 403)
}

// problem is what a person is told of a request Civitai didn't do.
func problem(what string, err error) string {
	slog.Warn("Studio could not "+what+" on Civitai", "error", err)
	upstream, _ := errors.AsType[*remote.Error](err)
	switch {
	case denied(err):
		return "Civitai wouldn't let this key do that. Check what it may do on Civitai, and that the account may post"
	case upstream != nil && upstream.Status == 429:
		return "Civitai takes only so many posts an hour. Try again later"
	case site.Refused(err):
		return "Civitai wouldn't take that"
	}
	return silent
}
