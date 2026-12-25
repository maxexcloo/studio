package chat

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// held is what the model hears of a tool call that waits for the person to allow it.
const held = "Not run yet: this tool changes things, so it waits for the person to allow it. Their answer comes as their next message; once they allow it, call it again."

// heldResult is a held call's result as saved.
var heldResult = map[string]string{"held": held}

// allowance is what allowing a call lets run: an outside tool's next call, or one of Studio's own only
// with the arguments the person saw.
func allowance(name, args string) string {
	if strings.Contains(name, "__") {
		return name
	}
	var same any
	_ = json.Unmarshal([]byte(args), &same)
	tidy, _ := json.Marshal(same)
	return name + " " + string(tidy)
}

// asks reports whether a call of one of Studio's own tools waits for the person.
func asks(tool plugin.Tool, args string) bool {
	return tool.Asks != nil && tool.Asks(json.RawMessage(args))
}

// unclear reports whether a call names one argument twice in different capitals, at any depth, which
// Go reads as the same, or isn't one JSON value: what is checked, shown and run could differ.
func unclear(args string) bool {
	if strings.TrimSpace(args) == "" {
		return false
	}
	var value any
	return json.Unmarshal([]byte(args), &value) != nil || clashes(value)
}

func clashes(value any) bool {
	switch value := value.(type) {
	case []any:
		return slices.ContainsFunc(value, clashes)
	case map[string]any:
		names := slices.Collect(maps.Keys(value))
		for i, name := range names {
			if clashes(value[name]) || slices.ContainsFunc(names[i+1:], func(other string) bool { return strings.EqualFold(name, other) }) {
				return true
			}
		}
	}
	return false
}

// mayRun reports whether the person allowed this call for the chat's next one, using the
// allowance up; a failure to read it holds the call.
func (s *service) mayRun(ctx context.Context, account int64, id, name, args string) bool {
	err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `UPDATE chat_conversations SET allowed='' WHERE id=? AND account_id=? AND allowed=? RETURNING id`,
			id, account, allowance(name, args)).Scan(&id)
	})
	if err != nil && !errors.Is(err, sql.ErrNoRows) {
		slog.Warn("Read a chat's allowed tool", "conversation", id, "error", err)
	}
	return err == nil
}

// allowCall answers a held call: Allow lets its next call run, Always Allow lets every call of an
// outside tool run without asking, which Studio's own never do. The answer joins the thread as the person's message, and the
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
	var name, args string
	for _, m := range slices.Backward(records) {
		if m.Role == "user" {
			break
		}
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == r.PathValue("callId") }); i >= 0 {
			name, args = m.Calls[i].Function.Name, m.Calls[i].Function.Arguments
		}
	}
	outside := strings.Contains(name, "__") && s.Servers != nil && s.Servers.Allow != nil
	if !outside && (form.Always || !asks(s.Tools[name], args)) {
		respond(w, errInput)
		return
	}
	if form.Always {
		if err = s.Servers.Allow(ctx, a, c.Servers, name); errors.Is(err, store.ErrForbidden) {
			plugin.Problem(w, http.StatusForbidden, "Only the server's owner can always allow its tools")
			return
		} else if err != nil {
			plugin.Problem(w, http.StatusBadGateway, "Couldn't reach the server to remember this")
			return
		}
	}
	answer := "Allow"
	if form.Always {
		answer = "Always Allow"
	}
	c, err = s.begin(ctx, a, c.ID, "", nil, func(ctx context.Context, tx *sql.Tx, c Conversation) (*int64, []Message, error) {
		_, err := tx.ExecContext(ctx, `UPDATE chat_conversations SET allowed=? WHERE id=? AND account_id=?`, allowance(name, args), c.ID, a.ID)
		return nil, []Message{{ChatMessage: radiance.ChatMessage{Role: "user", Content: answer}}}, err
	})
	if !respond(w, err) {
		return
	}
	plugin.JSON(w, http.StatusAccepted, c)
}
