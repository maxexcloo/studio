package chat

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/plugins/library"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// evalCases are gallery images to animate, varied in subject, length and sound.
var evalCases = []struct {
	motionCase
	model, theme string
}{
	{motionCase{"portrait", "A close-up portrait of a young woman with short black hair and a green knit scarf, sitting by a rain-streaked café window, holding a white ceramic cup in both hands, soft grey daylight from the left.", "portrait of a woman in a green scarf by a rainy cafe window, 85mm, soft light", 6, true, []string{"woman"}}, "MiniMax H3", "animate:living"},
	lighthouseCase,
	{motionCase{"dog", "A golden retriever lies on a worn wooden porch in late afternoon sun, a red rubber ball between its front paws, ears relaxed, looking toward the yard; a screen door behind it.", "golden retriever on a porch with a red ball, warm afternoon", 5, true, []string{"retriever", "dog"}}, "FastH3", "animate:action"},
	{motionCase{"cat", "A grey tabby cat crouches on a sunlit windowsill beside a potted fern, tail curled, staring at a moth on the glass; a white wall and the edge of a curtain fill the left of the frame.", "tabby cat on a windowsill watching a moth", 4, false, []string{"cat", "tabby"}}, "Wan 2.2", "animate:reaction"},
	{motionCase{"product", "A steel diver's watch with a blue dial rests on a slab of wet black slate, droplets beaded on its sapphire crystal, lit by a hard key light from the upper right against a dark studio backdrop.", "luxury dive watch on wet slate, product photography, dramatic lighting", 5, false, []string{"watch"}}, "Wan 2.2", "animate:cinematic"},
	{motionCase{"skateboarder", "A teenage skateboarder in a yellow hoodie crouches mid-approach at the top of a concrete ledge in an empty skatepark at golden hour, board angled under his feet, arms out for balance; wide shot from low on the ground.", "skateboarder about to grind a ledge, golden hour, low angle", 5, true, []string{"skateboarder", "skater", "teen"}}, "FastH3", "animate:action"},
	{motionCase{"night city", "A rain-soaked Tokyo side street at night, a woman in a red coat under a clear umbrella stands at a crossing, pink and blue neon signs reflecting in puddles, a taxi's tail lights blurred in the background.", "woman with a clear umbrella on a neon Tokyo street at night, rain", 8, true, []string{"woman"}}, "MiniMax H3", "animate:atmosphere"},
	{motionCase{"food", "An overhead shot of a bowl of tonkotsu ramen on a dark wooden counter: a soft-boiled egg, slices of chashu, spring onions and nori, chopsticks resting on the rim, steam rising.", "tonkotsu ramen bowl, overhead, steam, moody food photography", 6, true, []string{"ramen", "bowl", "chopsticks"}}, "FastH3", "animate:living"},
	{motionCase{"abstract", "Swirls of cobalt blue and orange ink bloom through clear water in a glass tank against a white background, fine tendrils curling at their edges.", "abstract ink in water, blue and orange, macro", 6, false, []string{"ink"}}, "Wan 2.2", "animate:atmosphere"},
	{motionCase{"family dinner", "A family of four sits around a wooden dinner table in a warm kitchen: a father in a blue shirt carving a roast chicken at the head, a mother pouring water, two children watching; pendant lamp overhead, medium-wide shot.", "family dinner, warm kitchen, father carving a roast", 8, true, []string{"father"}}, "MiniMax H3", "animate:living"},
	{motionCase{"surfer", "A surfer in a black wetsuit rides along the face of a large blue wave, crouched low with one hand trailing in the water, spray lifting off the lip behind her; telephoto shot from the beach.", "surfer on a big wave, telephoto, spray", 5, true, []string{"surfer"}}, "FastH3", "animate:cinematic"},
	{motionCase{"heron", "A grey heron stands knee-deep in a misty marsh at dawn, neck coiled, beak pointed at the still water; reeds in the foreground are soft and out of focus.", "heron hunting in a misty marsh at dawn", 6, false, []string{"heron"}}, "Wan 2.2", "animate:reaction"},
	{motionCase{"vintage car", "A cherry-red 1960s convertible is parked on a gravel shoulder beside a desert highway at sunset, its chrome bumper catching the light, a man in sunglasses leaning against the driver's door.", "vintage red convertible on a desert highway at sunset", 10, true, []string{"convertible", "car", "man"}}, "MiniMax H3", "animate:reveal"},
	{motionCase{"reading nook", "An elderly man in a cardigan reads a hardback book in a leather armchair beside a window, a table lamp casting warm light, a cup of tea steaming on the side table; medium shot.", "old man reading by a lamp, cosy living room, evening", 6, true, []string{"man"}}, "MiniMax H3", "animate:dialogue"},
	{motionCase{"cellist", "A cellist in a black dress sits alone on a dim stage under a single spotlight, bow resting on the strings, eyes closed; the empty seats of the hall fade into darkness.", "cellist on a dark stage, spotlight, concert", 8, true, []string{"cellist"}}, "MiniMax H3", "animate:cinematic"},
	{motionCase{"kite", "A boy in a striped T-shirt runs along a windy beach holding the string of a red diamond kite high in a pale blue sky; dunes and beach grass on the right, wide shot.", "boy flying a red kite on a windy beach", 5, false, []string{"boy"}}, "Wan 2.2", "animate:action"},
	{motionCase{"bee", "A macro shot of a honeybee on a purple lavender spike, pollen on its legs, wings folded; a blurred field of lavender behind.", "macro honeybee on lavender", 4, true, []string{"bee"}}, "FastH3", "animate:living"},
	{motionCase{"storm", "A dark thunderstorm rolls over a golden wheat field, a lone oak tree in the middle distance, the wheat bending under wind and a shaft of light breaking through the clouds on the left.", "storm over a wheat field, lone oak, dramatic sky", 8, true, []string{"oak", "wheat", "tree"}}, "MiniMax H3", "animate:atmosphere"},
	{motionCase{"dancer", "A ballet dancer in a white leotard balances en pointe in an empty rehearsal studio, one arm raised, morning light falling across the wooden floor from tall windows; full-body shot.", "ballet dancer en pointe in a sunlit studio", 6, false, []string{"dancer"}}, "Wan 2.2", "animate:action"},
	{motionCase{"blacksmith", "A blacksmith in a leather apron holds a glowing orange bar on an anvil with tongs, hammer raised, sparks on the floor; a dark forge with coals glowing in the background.", "blacksmith hammering glowing steel, forge, sparks", 5, true, []string{"blacksmith"}}, "FastH3", "animate:action"},
}

var lighthouseCase = struct {
	motionCase
	model, theme string
}{lighthouse, "MiniMax H3", "animate:cinematic"}

// TestMotionEval writes motion prompts and ideas for evalCases with a real chat model and scores
// them with checkMotion and checkIdeas. It runs only on demand, with STUDIO_EVAL=1, an
// OpenAI-compatible STUDIO_EVAL_URL and STUDIO_EVAL_MODEL (and STUDIO_EVAL_KEY when it needs one).
func TestMotionEval(t *testing.T) {
	origin, model := os.Getenv("STUDIO_EVAL_URL"), os.Getenv("STUDIO_EVAL_MODEL")
	if os.Getenv("STUDIO_EVAL") != "1" || origin == "" || model == "" {
		t.Skip("set STUDIO_EVAL=1, STUDIO_EVAL_URL and STUDIO_EVAL_MODEL to run the motion eval")
	}
	client := radiance.New(origin, os.Getenv("STUDIO_EVAL_KEY"))
	ctx := context.Background()
	chat := func(system, user string) string {
		reply, err := client.Chat(ctx, model, []radiance.ChatMessage{{Role: "system", Content: system}, {Role: "user", Content: user}}, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		return strings.TrimSpace(reply.Content)
	}
	passed, ideasPassed := 0, 0
	for _, c := range evalCases {
		style, err := library.FindStyle(ctx, nil, store.Account{}, "animate", c.theme)
		if err != nil {
			t.Fatal(err)
		}
		item := store.Media{Kind: "image", Caption: c.caption, Prompt: c.prompt}
		brief := animateBrief{theme: style.Instruction, seconds: c.seconds, video: queue.Capabilities{Kind: "video", Audio: c.audio}}
		prompt := strings.Trim(chat(brief.instruction(c.model, item), motionSource(item)), `"`)
		failed := checkMotion(c.motionCase, prompt)
		if len(failed) == 0 {
			passed++
		}
		var parsed struct{ Motion []motionIdea }
		reply := chat(nextStepsInstruction(item, "", true)+"\n"+plugin.AmericanEnglish, c.prompt)
		if err := replyJSON(reply, &parsed); err != nil || len(parsed.Motion) == 0 {
			t.Errorf("%s: unreadable ideas %v: %s", c.name, err, reply)
		}
		kept := motionIdeas(parsed.Motion)
		ideasFailed := checkIdeas(parsed.Motion)
		if len(ideasFailed) == 0 {
			ideasPassed++
		}
		t.Logf("%s (%s, %gs, %s): failed %v\n%s\nideas: %d written, %d kept, failed %v", c.name, c.model, c.seconds, c.theme, failed, prompt,
			len(parsed.Motion), len(kept), ideasFailed)
		for _, idea := range parsed.Motion {
			t.Logf("  [%s] %s: %s", idea.Approach, idea.Label, idea.Request)
		}
	}
	t.Logf("prompts passing every check: %d of %d; idea sets passing: %d of %d", passed, len(evalCases), ideasPassed, len(evalCases))
}
