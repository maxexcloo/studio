package assistant

import (
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/guides"
	"github.com/maxexcloo/studio/internal/library/records"
	"github.com/maxexcloo/studio/internal/radiancefake"
)

// A model that has a guide gets no second one drafted, in a chat with Follow Guides off too.
func TestNoSecondGuideIsDraftedWhereAChatFollowsNone(t *testing.T) {
	t.Parallel()
	s, a := partsService(t)
	if err := records.Import(t.Context(), s.Store, []records.Entry{{Kind: "guides", ID: "sdxl", Name: "Pictures", Data: []byte(`{"instruction":"Write tags."}`)}}); err != nil {
		t.Fatal(err)
	}
	_, err := s.DraftGuideTool(guides.Following(t.Context(), false), a, []byte(`{"generation_model":"`+radiancefake.ImageModel+`"}`))
	if err == nil || !strings.Contains(err.Error(), "has a prompting guide") {
		t.Errorf("drafting a second guide: %v", err)
	}
}
