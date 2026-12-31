package assistant

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/library/templates"
	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/motion"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/suggesting"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store/accounts"
	"github.com/maxexcloo/studio/internal/store/items"
	"github.com/maxexcloo/studio/internal/store/models"
)

// evalCases are gallery images to animate, varied in subject, people, length, theme and model
// family (H3 and FastH3 share minimax_h3; LTX-2.5 is ltx2).
var evalCases = []motionCase{
	{Name: "café portrait", Format: h3.Sections, Theme: "animate:living", Seconds: 6, People: true, Subject: []string{"woman"},
		Caption: "A close-up portrait of a young woman with short black hair and a green knit scarf, sitting by a rain-streaked café window, holding a white ceramic cup in both hands, soft grey daylight from the left.",
		Prompt:  "portrait of a woman in a green scarf by a rainy cafe window, 85mm, soft light"},
	{Name: "lighthouse keeper", Format: h3.Sections, Theme: "animate:arc", Seconds: 8, People: true, Subject: []string{"keeper", "man"},
		Caption: "An older man in a yellow oilskin coat stands on dark rocks below a white lighthouse at dusk, holding a lantern.",
		Prompt:  "lighthouse keeper on a rocky headland at dusk, storm clouds, moody"},
	{Name: "golden retriever", Format: h3.Sections, Theme: "animate:action", Seconds: 5, Subject: []string{"retriever", "dog"},
		Caption: "A golden retriever lies on a worn wooden porch in late afternoon sun, a red rubber ball between its front paws, ears relaxed, looking toward the yard; a screen door behind it.",
		Prompt:  "golden retriever on a porch with a red ball, warm afternoon"},
	{Name: "neon umbrella", Theme: "animate:storm", Seconds: 8, People: true, Subject: []string{"woman"},
		Caption: "A rain-soaked Tokyo side street at night, a woman in a red coat under a clear umbrella stands at a crossing, pink and blue neon signs reflecting in puddles, a taxi's tail lights blurred in the background.",
		Prompt:  "woman with a clear umbrella on a neon Tokyo street at night, rain"},
	{Name: "family dinner", Format: h3.Sections, Theme: "animate:dialogue", Seconds: 8, People: true, Subject: []string{"father"},
		Caption: "A family of four sits around a wooden dinner table in a warm kitchen: a father in a blue shirt carving a roast chicken at the head, a mother pouring water, two children watching; pendant lamp overhead, medium-wide shot.",
		Prompt:  "family dinner, warm kitchen, father carving a roast"},
	{Name: "skateboarder", Format: h3.Sections, Theme: "animate:action", Seconds: 8, People: true, Subject: []string{"skateboarder", "skater", "teen"},
		Caption: "A teenage skateboarder in a yellow hoodie crouches mid-approach at the top of a concrete ledge in an empty skatepark at golden hour, board angled under his feet, arms out for balance; wide shot from low on the ground.",
		Prompt:  "skateboarder about to grind a ledge, golden hour, low angle"},
	{Name: "barista", Format: h3.Sections, Theme: "animate:dialogue", Seconds: 6, People: true, Subject: []string{"barista"},
		Caption: "A barista with a shaved head and tattooed forearms slides a latte with leaf art across a marble counter toward the camera; a chalkboard menu and hanging bulbs behind him, morning light.",
		Prompt:  "barista serving a latte, cozy coffee shop, morning"},
	{Name: "ramen", Format: h3.Sections, Theme: "animate:living", Seconds: 6, Subject: []string{"ramen", "bowl", "chopsticks"},
		Caption: "An overhead shot of a bowl of tonkotsu ramen on a dark wooden counter: a soft-boiled egg, slices of chashu, spring onions and nori, chopsticks resting on the rim, steam rising.",
		Prompt:  "tonkotsu ramen bowl, overhead, steam, moody food photography"},
	{Name: "dive watch", Theme: "animate:arc", Seconds: 5, Subject: []string{"watch"},
		Caption: "A steel diver's watch with a blue dial rests on a slab of wet black slate, droplets beaded on its sapphire crystal, lit by a hard key light from the upper right against a dark studio backdrop.",
		Prompt:  "luxury dive watch on wet slate, product photography, dramatic lighting"},
	{Name: "vintage car", Format: h3.Sections, Theme: "animate:arc", Seconds: 10, People: true, Subject: []string{"convertible", "car", "man"},
		Caption: "A cherry-red 1960s convertible is parked on a gravel shoulder beside a desert highway at sunset, its chrome bumper catching the light, a man in sunglasses leaning against the driver's door.",
		Prompt:  "vintage red convertible on a desert highway at sunset"},
	{Name: "reading nook", Format: h3.Sections, Theme: "animate:living", Seconds: 6, People: true, Subject: []string{"man"},
		Caption: "An elderly man in a cardigan reads a hardback book in a leather armchair beside a window, a table lamp casting warm light, a cup of tea steaming on the side table; medium shot.",
		Prompt:  "old man reading by a lamp, cozy living room, evening"},
	{Name: "cellist", Format: h3.Sections, Theme: "animate:storm", Seconds: 8, People: true, Subject: []string{"cellist"},
		Caption: "A cellist in a black dress sits alone on a dim stage under a single spotlight, bow resting on the strings, eyes closed; the empty seats of the hall fade into darkness.",
		Prompt:  "cellist on a dark stage, spotlight, concert"},
	{Name: "kite", Theme: "animate:action", Seconds: 6, People: true, Subject: []string{"boy"},
		Caption: "A boy in a striped T-shirt runs along a windy beach holding the string of a red diamond kite high in a pale blue sky; dunes and beach grass on the right, wide shot.",
		Prompt:  "boy flying a red kite on a windy beach"},
	{Name: "heron", Format: h3.Sections, Theme: "animate:action", Seconds: 5, Subject: []string{"heron"},
		Caption: "A grey heron stands knee-deep in a misty marsh at dawn, neck coiled, beak pointed at the still water; reeds in the foreground are soft and out of focus.",
		Prompt:  "heron hunting in a misty marsh at dawn"},
	{Name: "storm", Format: h3.Sections, Theme: "animate:storm", Seconds: 8, Subject: []string{"oak", "wheat", "tree"},
		Caption: "A dark thunderstorm rolls over a golden wheat field, a lone oak tree in the middle distance, the wheat bending under wind and a shaft of light breaking through the clouds on the left.",
		Prompt:  "storm over a wheat field, lone oak, dramatic sky"},
	{Name: "blacksmith", Format: h3.Sections, Theme: "animate:action", Seconds: 8, People: true, Subject: []string{"blacksmith"},
		Caption: "A blacksmith in a leather apron holds a glowing orange bar on an anvil with tongs, hammer raised, sparks on the floor; a dark forge with coals glowing in the background.",
		Prompt:  "blacksmith hammering glowing steel, forge, sparks"},
	{Name: "anime rooftop", Format: h3.Sections, Theme: "animate:dialogue", Seconds: 8, People: true, Subject: []string{"girl", "boy"},
		Caption: "Anime illustration: a girl in a navy school uniform and a boy with messy silver hair sit on a school rooftop at sunset, a chain-link fence behind them, cherry petals drifting, a bento box between them.",
		Prompt:  "anime, two students on a school rooftop at sunset, cherry blossoms, bento"},
	{Name: "market vendor", Theme: "animate:dialogue", Seconds: 8, People: true, Subject: []string{"vendor", "woman"},
		Caption: "A fruit vendor in a straw hat and green apron holds out a split mango to a passer-by at a crowded open-air market stall stacked with papayas and limes; striped awning overhead, midday sun.",
		Prompt:  "fruit vendor offering a mango at a busy street market, midday"},
	{Name: "astronaut", Format: h3.Sections, Theme: "custom", Seconds: 10, People: true, Subject: []string{"astronaut"},
		Caption: "A 3D render of an astronaut in a white suit standing in a red Martian canyon beside a small rover, visor reflecting the sun, dust drifting at their boots.",
		Prompt:  "3d render, astronaut on mars beside a rover, red canyon"},
	{Name: "bee", Format: h3.Sections, Theme: "animate:living", Seconds: 4, Subject: []string{"bee"},
		Caption: "A macro shot of a honeybee on a purple lavender spike, pollen on its legs, wings folded; a blurred field of lavender behind.",
		Prompt:  "macro honeybee on lavender"},
}

// TestMotionEval writes motion prompts and ideas for evalCases with a real chat model and scores
// them with checkMotion and checkIdeas. It runs only on demand, with STUDIO_EVAL=1, an
// OpenAI-compatible STUDIO_EVAL_URL and STUDIO_EVAL_MODEL (and STUDIO_EVAL_KEY when it needs one).
func TestMotionEval(t *testing.T) {
	t.Parallel()
	origin, model := os.Getenv("STUDIO_EVAL_URL"), os.Getenv("STUDIO_EVAL_MODEL")
	if os.Getenv("STUDIO_EVAL") != "1" || origin == "" || model == "" {
		t.Skip("set STUDIO_EVAL=1, STUDIO_EVAL_URL and STUDIO_EVAL_MODEL to run the motion eval")
	}
	client := radiance.New(origin, os.Getenv("STUDIO_EVAL_KEY"))
	ctx := context.Background()
	chat := func(system, user string) string {
		reply, err := asking.Ask(ctx, client, model, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(reply.Content)
	}
	passed, ideasPassed := 0, 0
	for _, c := range evalCases {
		theme := "Custom: the person's instruction decides what happens.\nInstruction: Something on the horizon catches their eye."
		if c.Theme != customTheme {
			style, err := templates.Find(ctx, nil, accounts.Account{}, "animate", c.Theme)
			if err != nil {
				t.Fatal(err)
			}
			theme = style.Instruction
		}
		item := items.Media{Kind: "image", Caption: c.Caption, Prompt: c.Prompt}
		brief := motion.Brief{Model: c.Name, Prompting: models.Prompting{Format: c.Format, Cuts: c.Format == h3.Sections}, Audio: true, Seconds: c.Seconds, Theme: theme, Opening: &item}
		prompt := brief.Finish(chat(brief.Instruction(), brief.Source()))
		failed := checkMotion(c, prompt)
		if len(failed) == 0 {
			passed++
		}
		var parsed struct{ Motion []suggesting.MotionIdea }
		ask := &suggesting.Motion{Seconds: c.Seconds}
		reply := chat(suggesting.Menu{Item: item, Motion: ask}.Instruction(false)+"\n"+prompts.AmericanEnglish, c.Prompt)
		if err := asking.ReplyJSON(reply, &parsed); err != nil || len(parsed.Motion) == 0 {
			t.Errorf("%s: unreadable ideas %v: %s", c.Name, err, reply)
		}
		ideasFailed := checkIdeas(c, parsed.Motion)
		kept := ask.Keep(parsed.Motion)
		if len(ideasFailed) == 0 {
			ideasPassed++
		}
		t.Logf("%s (%s, %gs, %s): failed %v\n%s\nideas: %d written, %d kept, failed %v", c.Name, c.Format, c.Seconds, c.Theme, failed, prompt,
			len(parsed.Motion), len(kept), ideasFailed)
		for _, idea := range parsed.Motion {
			t.Logf("  %s: %s", idea.Label, idea.Step().Request)
		}
	}
	t.Logf("prompts passing every check: %d of %d; idea sets passing: %d of %d", passed, len(evalCases), ideasPassed, len(evalCases))
}
