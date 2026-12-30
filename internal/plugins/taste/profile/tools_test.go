package profile

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/store/accounts"
)

// A wrong field is answered with the arguments the tool takes, whichever struct holds them.
func TestAWrongFieldListsWhatEditTasteTakes(t *testing.T) {
	t.Parallel()
	_, err := (&Service{}).EditTasteTool(t.Context(), accounts.Account{ID: 1}, []byte(`{"preference":1}`))
	if err == nil {
		t.Fatal("an unknown field was taken")
	}
	_, takes, _ := strings.Cut(err.Error(), "the tool takes: ")
	for _, want := range []string{"note", "account", "likes", "dislikes", "areas"} {
		if !strings.Contains(", "+takes, ", "+want+" (") {
			t.Errorf("%s is missing from %q", want, err)
		}
	}
	if strings.Contains(err.Error(), "PreferenceEdit") {
		t.Errorf("a Go name shows in %q", err)
	}
}
