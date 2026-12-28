package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store"
)

// A named fault is found and its area repaired as a version of the picture, on the model that takes
// a mask though the picture's own doesn't, and the picture stays as it was.
func TestAFaultIsFoundThenRepairedAsAVersion(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	item := generated(t, f, "a gum tree")
	type area struct{ Left, Top, Right, Bottom float64 }
	type found struct {
		Status, Reason, Repair string
		Area                   *area
	}
	inspect := func(fault string) found {
		t.Helper()
		return apitest.ReadJSON[found](t, apitest.Request(t, f, "POST", "/api/plugins/chat/assistant/inspect",
			fmt.Sprintf(`{"mediaId":%d,"fault":%q}`, item.ID, fault), nil, 200))
	}
	if none := inspect("nothing"); none.Status != "not-found" || none.Area != nil || none.Reason == "" {
		t.Fatalf("a fault that isn't there: %+v", none)
	}
	got := inspect("the branch is cut short")
	if got.Status != "found" || got.Area == nil || got.Repair == "" {
		t.Fatalf("a fault that is: %+v", got)
	}
	edit := func(extra string, status int) (out struct{ Jobs []store.Job }) {
		t.Helper()
		response := apitest.Request(t, f, "POST", "/api/plugins/chat/edit", fmt.Sprintf(`{"id":%d,"change":%q%s}`, item.ID, got.Repair, extra), nil, status)
		if status != 202 {
			response.Body.Close()
			return out
		}
		return apitest.ReadJSON[struct{ Jobs []store.Job }](t, response)
	}
	place := fmt.Sprintf(`,"area":{"left":%g,"top":%g,"right":%g,"bottom":%g}`, got.Area.Left, got.Area.Top, got.Area.Right, got.Area.Bottom)
	made := edit(place, 202)
	if len(made.Jobs) != 1 || made.Jobs[0].Model != radiancefake.InpaintModel || made.Jobs[0].Action != "edit" ||
		made.Jobs[0].ParentID == nil || *made.Jobs[0].ParentID != item.ID {
		t.Fatalf("the repair: %+v", made.Jobs)
	}
	request := apitest.RequestOf(t, f, made.Jobs[0].ID)
	if mask := string(request["mask"]); !strings.HasPrefix(mask, `"data:image/png;base64,`) || string(request["prompt"]) != fmt.Sprintf("%q", got.Repair) {
		t.Fatalf("the repair asked for %s under %.40s", request["prompt"], mask)
	}
	if kept, err := f.DB.Media(t.Context(), 1, item.ID); err != nil || kept.Hidden || kept.Verdict != item.Verdict {
		t.Fatalf("the picture changed: %+v %v", kept, err)
	}
	edit(place+`,"generationModel":"`+radiancefake.ImageModel+`"`, 400)
	edit(place+`,"mode":"recreate"`, 400)
	edit(`,"area":{"left":50,"top":0,"right":40,"bottom":10}`, 400)
}
