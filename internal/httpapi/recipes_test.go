package httpapi_test

import (
	"fmt"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/radiancefake"
	"github.com/maxexcloo/studio/internal/store/settings"
)

type listedRecipes struct {
	Items []struct {
		settings.Recipe
		Gone    string
		Closest *settings.Recipe
	}
	Suggestions []struct {
		settings.Recipe
		Liked, Rated int
	}
}

func recipesOf(t *testing.T, f apitest.Fixture) listedRecipes {
	t.Helper()
	return apitest.ReadJSON[listedRecipes](t, apitest.Request(t, f, "GET", "/api/library/recipes", "", nil, 200))
}

// A recipe keeps what shapes any run and none of one run's words, seed or pictures, and one whose
// model or LoRA has gone says so with the closest replacement.
func TestRecipesKeepSettingsAndReplaceWhatIsGone(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	save := func(name, model, lora string, status int) {
		t.Helper()
		apitest.Request(t, f, "PUT", "/api/library/recipes", fmt.Sprintf(`{"name":%q,"kind":"image","model":%q,
			"settings":{"size":"1536x1024","steps":12,"seed":7,"negative":"fog","references":[{"id":1}],"loras":[{"name":%q,"strength":0.7}]}}`, name, model, lora), nil, status).Body.Close()
	}
	save("Ink", radiancefake.ImageModel, radiancefake.Adapter, 200)
	save("ink", radiancefake.ImageModel, radiancefake.Adapter, 200)
	save("Lost LoRA", radiancefake.ImageModel, "retired-adapter", 200)
	save("Lost Model", "retired-image", radiancefake.Adapter, 200)
	save("", radiancefake.ImageModel, radiancefake.Adapter, 400)
	list := recipesOf(t, f).Items
	if len(list) != 3 || list[0].Name != "ink" || list[0].Gone != "" || *list[0].Settings.Steps != 12 || list[0].Settings.LoRAs[0].Strength != 0.7 ||
		list[0].Settings.Seed != nil || list[0].Settings.Negative != "" || list[0].Settings.References != nil {
		t.Fatalf("saved: %+v", list)
	}
	if r := list[1]; !strings.HasPrefix(r.Gone, "Retired Adapter is no longer available.") || r.Closest == nil || r.Closest.Model != radiancefake.ImageModel ||
		r.Closest.Settings.LoRAs[0].Name != radiancefake.Adapter || r.Closest.Settings.LoRAs[0].Strength != 0.7 || r.Closest.Settings.Steps == nil {
		t.Fatalf("a gone LoRA: %+v %+v", r, r.Closest)
	}
	// Another model keeps the shape and the LoRAs it takes, not steps tuned for the old one.
	if r := list[2]; !strings.HasPrefix(r.Gone, "Retired Image is no longer available.") || r.Closest == nil || r.Closest.Model != radiancefake.ImageModel ||
		r.Closest.Settings.Size != "1536x1024" || r.Closest.Settings.Steps != nil || len(r.Closest.Settings.LoRAs) != 1 {
		t.Fatalf("a gone model: %+v %+v", r, r.Closest)
	}
	// LoRAs alone are for any model, so none of theirs is called gone.
	apitest.Request(t, f, "PUT", "/api/library/recipes", `{"name":"Any","kind":"","model":"","settings":{"loras":[{"name":"retired-adapter","strength":0.7}]}}`, nil, 200).Body.Close()
	if r := recipesOf(t, f).Items[0]; r.Name != "Any" || r.Model != "" || r.Gone != "" || r.Closest != nil {
		t.Fatalf("LoRAs alone: %+v", r)
	}
	apitest.Request(t, f, "DELETE", "/api/library/recipes?name=INK", "", nil, 204).Body.Close()
	apitest.Request(t, f, "DELETE", "/api/library/recipes?name=Ink", "", nil, 404).Body.Close()
}

// A combination is suggested from the account's own ratings alone, once there are enough and it is
// clearly liked more than the rest, and never once saved.
func TestRecipesSuggestOnlyFromTheAccountsOwnRatings(t *testing.T) {
	t.Parallel()
	f := actionStudio(t)
	apitest.Exec(t, f, "INSERT INTO accounts(id,subject,name) VALUES (2,'other','Other')")
	made := 0
	add := func(account, count int, verdict, model, lora string) {
		for range count {
			made++
			apitest.Exec(t, f, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,settings,verdict,created_at)
				VALUES (?,'image',?,64,64,0,'image/png','a lighthouse',?,?,?,?)`, account, fmt.Sprintf("%d.png", made), model,
				fmt.Sprintf(`{"steps":%d,"seed":3,"size":"64x64","loras":[{"name":%q,"strength":0.5}]}`, made, lora), verdict, made)
			apitest.Exec(t, f, "INSERT INTO media_loras(media_id,account_id,name) VALUES ((SELECT max(id) FROM media),?,?)", account, lora)
		}
	}
	add(1, 20, "hide", radiancefake.InpaintModel, "plain")
	add(1, 9, "star", radiancefake.ImageModel, radiancefake.Adapter)
	add(2, 30, "star", radiancefake.ImageModel, radiancefake.Adapter)
	if got := recipesOf(t, f).Suggestions; len(got) != 0 {
		t.Fatalf("nine ratings, or another account's, made a suggestion: %+v", got)
	}
	add(1, 1, "star", radiancefake.ImageModel, radiancefake.Adapter)
	got := recipesOf(t, f)
	if len(got.Items) != 0 || len(got.Suggestions) != 1 || got.Suggestions[0].Liked != 10 || got.Suggestions[0].Rated != 10 ||
		*got.Suggestions[0].Settings.Steps != int64(made) || got.Suggestions[0].Settings.Size != "" || got.Suggestions[0].Settings.Seed != nil {
		t.Fatalf("suggested: %+v", got)
	}
	apitest.Request(t, f, "PUT", "/api/library/recipes", fmt.Sprintf(`{"name":"Mine","kind":"image","model":%q,"settings":{"loras":[{"name":%q,"strength":1}]}}`,
		radiancefake.ImageModel, radiancefake.Adapter), nil, 200).Body.Close()
	if got := recipesOf(t, f).Suggestions; len(got) != 0 {
		t.Fatalf("a saved combination is still suggested: %+v", got)
	}
}
