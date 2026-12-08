package plugin

import (
	"database/sql"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func TestRespondMapsSharedErrors(t *testing.T) {
	for _, c := range []struct {
		err    error
		status int
		body   string
	}{
		{sql.ErrNoRows, 404, "Card not found"},
		{store.ErrModelAccess, 403, store.ErrModelAccess.Error()},
		{store.FeatureError("dream"), 403, "Dream"},
		{fmt.Errorf("%w: too many", queue.ErrDailyLimit), 429, "too many"},
		{queue.FieldError{Field: "size", Err: queue.ErrInvalidJob}, 400, `"field":"size"`},
		{ToolError{"Name a model"}, 400, "Name a model"},
		{errors.New("disk full"), 500, "Studio could not complete the request"},
	} {
		w := httptest.NewRecorder()
		if Respond(w, c.err, "Card not found") || w.Code != c.status || !strings.Contains(w.Body.String(), c.body) {
			t.Errorf("%v: %d %s", c.err, w.Code, w.Body)
		}
	}
	if !Respond(httptest.NewRecorder(), nil, "") {
		t.Error("nil should report success")
	}
}
