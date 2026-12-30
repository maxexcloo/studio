package plugin

import (
	"database/sql"
	"errors"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/queue/failures"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

func TestRespondMapsSharedErrors(t *testing.T) {
	for _, c := range []struct {
		err    error
		status int
		body   string
	}{
		{sql.ErrNoRows, 404, "Card not found"},
		{accounts.ErrModelAccess, 403, accounts.ErrModelAccess.Error()},
		{accounts.FeatureError("dream"), 403, "Dream"},
		{failures.FieldError{Field: "size", Err: failures.ErrInvalidJob}, 400, `"field":"size"`},
		{ToolError{Message: "Name a model"}, 400, "Name a model"},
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
