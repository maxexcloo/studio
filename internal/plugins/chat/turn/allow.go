package turn

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/assistant"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/chat/calls"
	"github.com/maxexcloo/studio/internal/plugins/chat/conversations"
	wire "github.com/maxexcloo/studio/internal/plugins/chat/wire/chat"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Allow answers a held call: Allow lets its next call run, Always Allow lets every call of an
// outside tool run without asking, which Studio's own never do. The answer joins the thread as the person's message, and the
// reply carries on from there.
func (s *Service) Allow(ctx context.Context, a accounts.Account, in wire.AllowRequest) (wire.Conversation, error) {
	c, err := s.conversations.Lookup(ctx, a.ID, in.ID)
	if err != nil {
		return c, err
	}
	records, err := s.conversations.Records(ctx, a.ID, c.ID, 0, true)
	if err != nil {
		return c, err
	}
	// Only the newest reply's held call waits for an answer.
	var name, args string
	for _, m := range slices.Backward(records) {
		if m.Role == "user" {
			break
		}
		if i := slices.IndexFunc(m.Calls, func(k radiance.ChatCall) bool { return k.ID == in.CallID }); i >= 0 {
			name, args = m.Calls[i].Function.Name, m.Calls[i].Function.Arguments
		}
	}
	outside := strings.Contains(name, "__") && s.Servers != nil && s.Servers.Allow != nil
	if !outside && (in.Always || !calls.Asks(s.Tools[name], args)) {
		return c, assistant.ErrInput
	}
	if in.Always {
		if err = s.Servers.Allow(ctx, a, c.Servers, name); errors.Is(err, accounts.ErrForbidden) {
			return c, plugin.Refuse(http.StatusForbidden, "Only the server's owner can always allow its tools")
		} else if err != nil {
			return c, plugin.Refuse(http.StatusBadGateway, "Couldn't reach the server to remember this")
		}
	}
	answer := "Allow"
	if in.Always {
		answer = "Always Allow"
	}
	return s.begin(ctx, a, c.ID, "", nil, conversations.Allowing(a.ID, calls.Allowance(name, args), answer))
}
