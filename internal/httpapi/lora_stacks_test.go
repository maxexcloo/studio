package httpapi_test

import (
	"fmt"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store"
)

// A combination of LoRAs is suggested once it is liked three times and no less often than the rest,
// at its newest like's strengths, and saved stacks outlast a reset.
func TestLoRAStacksAreSavedAndSuggestedFromLikes(t *testing.T) {
	t.Parallel()
	f := apitest.Studio(t, t.TempDir(), "")
	made := 0
	add := func(verdict string, strength float64, names ...string) {
		made++
		settings := ""
		for _, name := range names {
			settings += fmt.Sprintf(`,{"name":%q,"strength":%g}`, name, strength)
		}
		apitest.Exec(t, f, `INSERT INTO media(account_id,kind,path,width,height,duration,mime,prompt,model,settings,verdict,created_at)
			VALUES (1,'image',?,64,64,0,'image/png','a lighthouse','fixture',?,?,?)`, fmt.Sprintf("%d.png", made), `{"loras":[`+settings[1:]+`]}`, verdict, made)
		for _, name := range names {
			apitest.Exec(t, f, "INSERT INTO media_loras(media_id,account_id,name) VALUES ((SELECT max(id) FROM media),1,?)", name)
		}
	}
	for _, strength := range []float64{0.4, 0.5, 0.6} {
		add("star", strength, "ink", "grain")
		add("star", strength, "ink", "haze")
		add("hide", strength, "haze", "ink")
		add("star", strength, "ink")
	}
	add("neutral", 1, "grain", "ink")
	uses := apitest.ReadJSON[struct {
		Stacks []struct {
			LoRAs []store.LoRA
			Liked int
		}
	}](t, apitest.Request(t, f, "GET", "/api/library/loras/usage", "", nil, 200))
	if len(uses.Stacks) != 1 || uses.Stacks[0].Liked != 3 || len(uses.Stacks[0].LoRAs) != 2 || uses.Stacks[0].LoRAs[1].Name != "grain" || uses.Stacks[0].LoRAs[1].Strength != 0.6 {
		t.Fatalf("suggested stacks: %+v", uses.Stacks)
	}

	const path = "/api/preferences"
	apitest.Request(t, f, "PATCH", path, `{"loraStacks":[{"name":"Empty","loras":[]}]}`, nil, 400).Body.Close()
	apitest.Request(t, f, "PATCH", path, `{"loraStacks":[{"name":"Inky","loras":[{"name":"ink","strength":-0.5}]}]}`, nil, 200).Body.Close()
	kept := apitest.ReadJSON[store.Preferences](t, apitest.Request(t, f, "DELETE", path, "", nil, 200))
	if kept.LoRAStacks == nil || len(*kept.LoRAStacks) != 1 || (*kept.LoRAStacks)[0].LoRAs[0].Strength != -0.5 {
		t.Fatalf("a reset should keep saved stacks: %+v", kept.LoRAStacks)
	}
}
