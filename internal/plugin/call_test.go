package plugin

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// Requests to one route run at once, so none may change what the route answers the next with; the race
// detector fails this if one does.
func TestACallWithNothingToSayAnswers204(t *testing.T) {
	nothing := func(context.Context, accounts.Account, None) (None, error) { return None{}, nil }
	for status, want := range map[int]int{http.StatusOK: http.StatusNoContent, http.StatusAccepted: http.StatusAccepted} {
		handler := HandleStatus(status, nothing)
		var wg sync.WaitGroup
		for range 4 {
			wg.Go(func() {
				w := httptest.NewRecorder()
				handler.Serve(w, httptest.NewRequest(http.MethodPost, "/", nil), accounts.Account{})
				if w.Code != want || w.Body.Len() != 0 {
					t.Errorf("%d: answered %d %q", status, w.Code, w.Body)
				}
			})
		}
		wg.Wait()
	}
}
