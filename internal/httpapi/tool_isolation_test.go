package httpapi_test

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/maxexcloo/studio/internal/httpapi/apitest"
	"github.com/maxexcloo/studio/internal/store/accounts"
)

type toolCall struct{ tool, arguments string }

// givenTheirs are calls that name another account's thing, as newBesideAnother makes them.
var givenTheirs = []toolCall{
	{"animate", `{"ids":[1]}`},
	{"characters", `{"action":"save","name":"Mine","appearance":"tall","face":1}`},
	{"civitai_install", `{"action":"cancel_run","id":1}`},
	{"civitai_post", `{"action":"check","ids":[1]}`},
	{"civitai_post", `{"action":"draft","ids":[1]}`},
	{"civitai_post", `{"action":"publish","post":1}`},
	{"civitai_post", `{"action":"refresh","post":1}`},
	{"civitai_save", `{"action":"rename_list","list":1,"name":"Taken"}`},
	{"comparisons", `{"action":"get","id":1}`},
	{"control_queue", `{"action":"move","ids":[11],"position":0}`},
	{"control_queue", `{"action":"speed","group":11,"speed":"full-speed"}`},
	{"control_queue", `{"action":"pause","group":11}`},
	{"control_queue", `{"action":"retry","ids":[12]}`},
	{"control_queue", `{"action":"cancel","ids":[11]}`},
	{"dream_variations", `{"card":1,"count":1}`},
	{"edit", `{"id":1,"change":"Taken"}`},
	{"edit_project", `{"action":"update","id":1,"version":1,"name":"Taken","brief":{"description":"Taken"},"constraints":{},"enabled":true}`},
	{"edit_project", `{"action":"undo","id":1}`},
	{"edit_project", `{"action":"remove_source","id":1,"sourceId":1}`},
	{"gallery", `{"action":"like","ids":[1]}`},
	{"gallery", `{"action":"details","ids":[1],"title":"Taken"}`},
	{"gallery", `{"action":"collect","ids":[1],"collection":"Mine"}`},
	{"gallery", `{"action":"set","set":1,"title":"Taken"}`},
	{"generate", `{"prompt":"Mine","characters":["Private"],"dry_run":true}`},
	{"generate", `{"prompt":"Mine","recipe":"theirs","dry_run":true}`},
	{"ideas", `{"references":[1]}`},
	{"inspect_image", `{"id":1}`},
	{"judge_dream", `{"action":"like","card":1}`},
	{"judge_dream", `{"action":"dismiss","proposal":1}`},
	{"judge_dream", `{"action":"keep_discard","media":1}`},
	{"moodboard", `{"ids":[1,2,3]}`},
	{"more_like_this", `{"id":1}`},
	{"project", `{"action":"get","id":1}`},
	{"project", `{"action":"results","id":1}`},
	{"project", `{"action":"sources","id":1}`},
	{"queue", `{"id":11}`},
	{"recipes", `{"action":"save","name":"Mine","id":1}`},
	{"recreate_prompt", `{"id":1,"generation_model":"fixture-image"}`},
	{"result", `{"action":"get","ids":[1]}`},
	{"result", `{"action":"versions","ids":[1]}`},
	{"result", `{"action":"export","ids":[1]}`},
	{"reuse", `{"ids":[1]}`},
	{"reuse", `{"set":1}`},
	{"review", `{"ids":[1]}`},
	{"rewrite_prompt", `{"prompt":"Mine","references":[1]}`},
	{"search", `{"set":1}`},
	{"search", `{"collection":"Private"}`},
	{"search", `{"view":"Private"}`},
	{"search", `{"characters":["Private"]}`},
	{"search", `{"similar":[1]}`},
	{"share", `{"id":1}`},
	{"share", `{"chat":"theirs"}`},
	{"storyboard", `{"action":"get","id":1}`},
	{"storyboard", `{"action":"edit","id":1,"title":"Taken"}`},
	{"storyboard", `{"action":"edit_shot","id":1,"shot":1,"prompt":"Taken"}`},
	{"suggest_prompt", `{"animate":1}`},
	{"tidy_taste", `{"action":"refuse","suggestion":1}`},
	{"upscale", `{"id":1}`},
	{"variants", `{"action":"rename","id":1,"title":"Taken"}`},
	{"variants", `{"action":"run","prompt":"Mine","media":[1,3]}`},
	{"variants", `{"action":"archive","id":1}`},
	{"generate", `{"prompt":"Mine","voices":["Private"],"dry_run":true}`},
	{"voices", `{"action":"save","name":"Mine","id":-5,"transcript":"Mine"}`},
	{"write_character", `{"references":[1]}`},
	// What names a thing anew, or takes one away, comes last, as each is asked again once it is the account's own.
	{"characters", `{"action":"save","name":"Private","new_name":"Taken"}`},
	{"gallery", `{"action":"rename_collection","collection":"Private","name":"Taken"}`},
	{"gallery", `{"action":"rename_view","view":"Private","name":"Taken"}`},
	{"reset_taste", `{"ask":1}`},
	{"shared_links", `{"action":"revoke","link":"link"}`},
	{"civitai_save", `{"action":"delete_list","list":1}`},
	{"civitai_post", `{"action":"delete","post":1}`},
	{"delete_character", `{"name":"Private Too"}`},
	{"delete_project", `{"id":1}`},
	{"delete_recipe", `{"name":"theirs"}`},
	{"delete_storyboard", `{"id":1}`},
	{"delete_voice", `{"name":"Private"}`},
	{"gallery", `{"action":"delete_collection","collection":"Private Too"}`},
	{"gallery", `{"action":"delete_view","view":"Private Too"}`},
	{"delete_media", `{"ids":[1]}`},
}

// ofOnesOwn are calls for everything of one's own, which name nothing.
var ofOnesOwn = []toolCall{
	{"characters", `{}`}, {"voices", `{}`}, {"chat_presets", `{"action":"list"}`}, {"civitai", `{"action":"saved"}`}, {"civitai", `{"action":"hidden"}`}, {"civitai", `{"action":"liked"}`},
	{"civitai_install", `{"action":"runs"}`}, {"civitai_post", `{"action":"list"}`}, {"comparisons", `{"action":"list"}`}, {"dream", `{"action":"status"}`}, {"dream", `{"action":"cards"}`}, {"dream", `{"action":"inbox"}`},
	{"dream", `{"action":"discards"}`}, {"dream", `{"action":"morning_picks"}`}, {"models", `{}`}, {"notifications", `{}`}, {"preferences", `{}`}, {"project", `{"action":"list"}`},
	{"queue", `{}`}, {"recipes", `{}`}, {"reddit", `{"action":"liked"}`}, {"reddit", `{"action":"hidden"}`}, {"reddit", `{"action":"feeds"}`}, {"result", `{"action":"export","everything":true}`},
	{"search", `{}`}, {"search", `{"sets":true}`}, {"shared_links", `{"action":"list"}`}, {"storyboard", `{"action":"list"}`}, {"taste", `{}`}, {"set_preferences", `{"changes":{"imageCount":2}}`},
	{"control_queue", `{"action":"pause"}`}, {"control_queue", `{"action":"cancel_waiting"}`}, {"control_queue", `{"action":"retry_failed"}`}, {"control_queue", `{"action":"clear_failed"}`},
	{"delete_discards", `{"includeUnreviewed":true}`}, {"edit_taste", `{"likes":{"text":"Mine"}}`}, {"judge_dream", `{"action":"clear_inbox"}`}, {"judge_dream", `{"action":"pause"}`},
	{"judge_dream", `{"action":"withdraw_failed"}`}, {"judge_dream", `{"action":"allocation","allocation":{"imageLimit":3}}`}, {"notifications", `{"changes":{"jobDone":false}}`},
	{"reddit_save", `{"action":"save_feeds","feeds":[]}`}, {"reset_taste", `{"everything":true}`}, {"shared_links", `{"action":"revoke_all"}`},
}

// ofNoAccount are the tools that work with nothing of an account's, with what they do work with.
var ofNoAccount = map[string]string{
	"accounts":         "every account, for an administrator",
	"civitai_look":     "Civitai's own",
	"delete_account":   "every account, for an administrator",
	"delete_benchmark": "Studio's benchmarks",
	"draft_guide":      "Library's records, which are everyone's",
	"edit_library":     "Library's records, which are everyone's",
	"fleet":            "Radiance's models",
	"handover":         "the words it is given",
	"hugging_face":     "Hugging Face's own",
	"import":           "a file it takes in",
	"install":          "Library's files, which are everyone's",
	"library":          "Library's records, which are everyone's",
	"library_files":    "Library's files, which are everyone's",
	"loras":            "Library's records, which are everyone's",
	"maintenance":      "Studio itself, for an administrator",
	"rate_lora":        "a LoRA's name, which is everyone's",
	"reddit_look":      "Reddit's own",
	"refresh_taste":    "background work, which has ended here",
	"set_settings":     "Studio's settings",
	"settings":         "Studio's settings",
	"suggest_loras":    "the words it is given",
	"suggest_negative": "the words it is given",
	"unfinished_items": "every account's jobs, for an administrator",
	"upload":           "a file it takes in",
	"upload_link":      "a file it takes in",
}

// alike are the calls that answer an owner as they do another, with why: neither finds anything left.
var alike = map[toolCall]string{
	{"civitai_install", `{"action":"cancel_run","id":1}`}: "answers the runs left, which are none",
	{"civitai_save", `{"action":"delete_list","list":1}`}: "a list that is gone is as good as deleted",
}

// What Chat and MCP are asked through a tool stays within the account, as the web app's routes do: another's things
// aren't found, shown or changed, whoever asks, and once they are the account's own the same calls find them.
func TestToolsLeaveAnotherAccountOut(t *testing.T) {
	t.Parallel()
	s := newBesideAnother(t, func(s *besideAnother) {
		// A queue refuses another's picture only while it is at work.
		account, err := s.DB.Accounts.EnabledAccount(t.Context(), 1)
		if err != nil {
			t.Fatal(err)
		}
		if made, err := s.tools["generate"].Call(t.Context(), account, json.RawMessage(`{"prompt":"Mine","references":[1]}`)); !strings.Contains(fmt.Sprint(err), "references owned by this account") {
			t.Errorf("a picture was made from another account's: %v %v", made, err)
		}
	}, nil)
	s.picture(1, 3, "Mine")
	apitest.Exec(t, s.Fixture, "INSERT INTO gallery_collections(account_id,id,name) VALUES (1,'mine','Mine')")
	apitest.Exec(t, s.Fixture, "INSERT INTO gallery_collections(account_id,id,name) VALUES (?,'too','Private Too')", s.other)
	apitest.Exec(t, s.Fixture, "INSERT INTO gallery_views(account_id,id,name,filters) VALUES (?,'too','Private Too','{}')", s.other)
	apitest.Exec(t, s.Fixture, "INSERT INTO characters(account_id,name,appearance) VALUES (?,'Private Too','tall')", s.other)
	for name := range s.tools {
		asks := func(c toolCall) bool { return c.tool == name }
		if known := slices.ContainsFunc(givenTheirs, asks) || slices.ContainsFunc(ofOnesOwn, asks); known == (ofNoAccount[name] != "") {
			t.Errorf("%s: give it another account's thing in givenTheirs, or call it in ofOnesOwn, or else say in ofNoAccount why neither", name)
		}
	}
	call := func(c toolCall, role string) (string, error) {
		t.Helper()
		apitest.Exec(t, s.Fixture, "UPDATE accounts SET role=? WHERE id=1", role)
		account, err := s.DB.Accounts.EnabledAccount(t.Context(), 1)
		if err != nil {
			t.Fatal(err)
		}
		answer, err := s.tools[c.tool].Call(t.Context(), account, json.RawMessage(c.arguments))
		raw, _ := json.Marshal(answer)
		if err != nil {
			// A refusal may repeat the name it was given.
			raw = []byte(strings.ReplaceAll(err.Error(), "Private", ""))
			if !strings.Contains(c.arguments, "Private") {
				raw = []byte(err.Error())
			}
		}
		if !s.found.Load() && strings.Contains(string(raw), "Private") {
			t.Errorf("%s %s showed %s another account's: %.400s", c.tool, c.arguments, role, raw)
		}
		return string(raw), err
	}
	refused := map[toolCall]string{}
	s.remember(1)
	for _, role := range []string{accounts.Administrator, accounts.User} {
		for _, c := range givenTheirs {
			if s.tools[c.tool].Admin && role == accounts.User {
				continue
			}
			refused[c], _ = call(c, role)
			s.unchanged(1, fmt.Sprintf("%s %s asked by %s", c.tool, c.arguments, role))
		}
		for _, c := range ofOnesOwn {
			if s.tools[c.tool].Admin && role == accounts.User {
				continue
			}
			if answer, err := call(c, role); err != nil {
				t.Errorf("%s %s was refused %s: %s", c.tool, c.arguments, role, answer)
			}
			s.unchanged(1, fmt.Sprintf("%s %s asked by %s", c.tool, c.arguments, role))
		}
	}
	s.handOver()
	for _, c := range givenTheirs {
		if answer, _ := call(c, accounts.Administrator); answer == refused[c] && alike[c] == "" {
			t.Errorf("%s %s answers its owner as it did another: %.300s", c.tool, c.arguments, answer)
		}
	}
}
