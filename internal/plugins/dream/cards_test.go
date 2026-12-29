package dream

import (
	"encoding/json"
	"testing"

	"github.com/maxexcloo/studio/internal/plugins/dream/core"
	"github.com/maxexcloo/studio/internal/plugins/dream/dreamtest"
)

func TestProjectResultsRequiresID(t *testing.T) {
	t.Parallel()
	db, a := dreamtest.DreamStore(t)
	s := newService(&core.Service{Store: db, Core: dreamtest.Tasted(db, nil)})
	if _, err := s.projectAction(t.Context(), a, json.RawMessage(`{"action":"results"}`), []string{"results"}); err == nil {
		t.Fatal("project results without an id succeeded")
	}
}
