package chat

import (
	"context"
	"database/sql"
	"errors"
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// held is what the model hears of an outside tool call that waits for the person to allow it.
const held = "Not run yet: this tool changes things, so it waits for the person to allow it. Their answer comes as their next message; once they allow it, call it again."

// heldResult is a held call's result as saved.
var heldResult = map[string]string{"held": held}

// mayRun reports whether the person allowed this outside tool for the chat's next call, using the
// allowance up; a failure to read it holds the call.
func (s *service) mayRun(ctx context.Context, account int64, id, name string) bool {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE chat_conversations SET allowed='' WHERE id=? AND account_id=? AND allowed=? RETURNING id`,
			id, account, name).Scan(&id)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Read a chat's allowed tool", "conversation", id, "error", err)
	}
	return err == nil
}

// allowCall answers a held outside call: Allow lets its next call run, Always Allow lets every call
// of that tool run without asking. The answer joins the thread as the person's message, and the
// reply carries on from there.
func (s *service) allowCall(w http.ResponseWriter, r *http.Request, a store.Account) {
	ctx := r.Context()
	var form struct {
		Always bool `json:"always"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	c, err := s.lookup(ctx, a.ID, r.PathValue("id"))
	if !respond(w, err) {
		return
	}
	records, err := s.records(ctx, a.ID, c.ID, 0, true)
	if !respond(w, err) {
		return
	}
	// Only the newest reply's held call waits for an answer.
	var name string
	for _, m := range slices.Backward(records) {
		if m.Role == "user" {
			break
		}
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == r.PathValue("callId") }); i >= 0 {
			name = m.Calls[i].Function.Name
		}
	}
	if name == "" || !strings.Contains(name, "__") || s.Servers == nil || s.Servers.Allow == nil {
		respond(w, errInput)
		return
	}
	if form.Always {
		if err = s.Servers.Allow(ctx, a, c.Servers, name); err != nil {
			plugin.Problem(w, http.StatusBadGateway, "Couldn't reach the server to remember this")
			return
		}
	}
	answer := "Allow"
	if form.Always {
		answer = "Always Allow"
	}
	c, err = s.begin(ctx, a, c.ID, "", nil, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET allowed=? WHERE id=? AND account_id=?`, name, c.ID, a.ID)
		return nil, []Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: answer}}}, err
	})
	if !respond(w, err) {
		return
	}
	plugin.JSON(w, http.StatusAccepted, c)
}
