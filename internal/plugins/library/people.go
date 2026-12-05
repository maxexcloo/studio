package library

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/store"
)

func (l library) personIdeas(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["characters"] || !a.Access.Features["promptAssistant"] {
		respond(w, store.ErrForbidden)
		return
	}
	if l.visionModel == "" || l.Media == nil {
		plugin.Problem(w, 503, "Character suggestions are unavailable")
		return
	}
	var form struct {
		AssetIDs []int64  `json:"assetIds"`
		Request  string   `json:"request"`
		Avoid    []string `json:"avoid"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	if len(form.AssetIDs) == 0 || len(form.AssetIDs) > 4 || len(form.Request) > 1024 ||
		len(form.Avoid) > 12 || len(strings.Join(form.Avoid, "")) > 1024 {
		plugin.Problem(w, 400, "Choose up to four reference images and a short request")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 45*time.Second)
	defer cancel()
	if !respond(w, l.Store.CheckModel(ctx, a, l.visionModel)) {
		return
	}
	images := make([]string, 0, len(form.AssetIDs))
	for _, id := range form.AssetIDs {
		entry, err := l.Store.Reference(ctx, a.ID, id)
		if !respond(w, err) {
			return
		}
		if entry.Kind != "image" {
			respond(w, sql.ErrNoRows)
			return
		}
		content, ok := l.imagePreview(w, entry)
		if !ok {
			return
		}
		images = append(images, content)
	}
	optionsPrompt, _ := json.Marshal(map[string]any{"request": form.Request, "avoid": form.Avoid})
	instruction := "Suggest up to five fictional character names inspired by the reference images. Return only a JSON array of short strings. Follow the request if provided and exclude names in avoid. Preferences: " + string(optionsPrompt)
	answer, err := l.Radiance.Vision(ctx, l.visionModel, instruction, images)
	if err != nil {
		upstream(w, err)
		return
	}
	var names []string
	if err := json.Unmarshal([]byte(answer), &names); err != nil {
		plugin.Problem(w, 502, "Radiance returned invalid character suggestions")
		return
	}
	result := make([]string, 0, 5)
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name != "" && len(name) <= 100 && !slices.Contains(result, name) && !slices.Contains(form.Avoid, name) {
			result = append(result, name)
			if len(result) == 5 {
				break
			}
		}
	}
	plugin.JSON(w, 200, map[string][]string{"options": result})
}

type person struct {
	name, description string
	references        []int64
}

// mentions expands each @-mentioned saved person in the prompt. A model that edits images keeps
// the person's face from their primary reference, which takes a free reference slot; any other
// model gets their name and description in words.
func (l library) mentions(ctx context.Context, a store.Account, job store.Job, params map[string]json.RawMessage) error {
	var prompt string
	if json.Unmarshal(params["prompt"], &prompt) != nil || !strings.Contains(prompt, "@") || !a.Access.Features["characters"] {
		return nil
	}
	saved, err := entries(ctx, l.Store, a.ID, peopleKind, "", "", a, 100)
	if err != nil {
		return err
	}
	people := []person{}
	for _, e := range saved {
		var data struct {
			ReferenceIDs []int64
			Description  string
		}
		_ = json.Unmarshal(e.Data, &data)
		description := strings.TrimSpace(e.Description)
		if description == "" {
			description = strings.TrimSpace(data.Description)
		}
		people = append(people, person{strings.TrimSpace(e.Name), description, data.ReferenceIDs})
	}
	// The longest name wins, so "@Ann Lee" isn't read as "@Ann".
	slices.SortFunc(people, func(x, y person) int { return len(y.name) - len(x.name) })
	var references []int64
	if raw, ok := params["referenceIds"]; ok && json.Unmarshal(raw, &references) != nil {
		return queue.ErrReference
	}
	keepsFace := -1
	var leads []string
	for _, p := range people {
		if p.name == "" {
			continue
		}
		token := "@" + p.name
		var out strings.Builder
		found := false
		for i := 0; i < len(prompt); {
			end := i + len(token)
			if end > len(prompt) || !strings.EqualFold(prompt[i:end], token) || end < len(prompt) && wordRune(prompt[end:]) {
				out.WriteByte(prompt[i])
				i++
				continue
			}
			if !found {
				found = true
				if keepsFace < 0 {
					keepsFace = 0
					if job.Kind == "image" && len(p.references) > 0 {
						if edits, err := l.editsImages(ctx, a, job.Model); err != nil {
							return err
						} else if edits {
							keepsFace = 1
						}
					}
				}
			}
			out.WriteString(l.mention(p, keepsFace == 1, &references, &leads))
			i += len(token)
		}
		if found {
			if keepsFace == 1 && len(p.references) > 0 && !slices.Contains(references, p.references[0]) {
				return fmt.Errorf("%w: there's no reference slot left for %s", queue.ErrReference, p.name)
			}
			prompt = out.String()
		}
	}
	if len(leads) > 0 {
		prompt = strings.Join(leads, " ") + " " + prompt
	}
	params["prompt"], _ = json.Marshal(prompt)
	if len(references) > 0 {
		params["referenceIds"], _ = json.Marshal(references)
	}
	return nil
}

const maxReferences = 4

// mention returns the words that stand for one mention and records the lead for a kept face.
func (library) mention(p person, keepsFace bool, references *[]int64, leads *[]string) string {
	if !keepsFace || len(p.references) == 0 {
		if p.description == "" {
			return p.name
		}
		return p.name + ", " + p.description
	}
	index := slices.Index(*references, p.references[0])
	if index < 0 {
		if len(*references) >= maxReferences {
			return p.name
		}
		*references = append(*references, p.references[0])
		index = len(*references) - 1
		lead := fmt.Sprintf("The person from reference image %d", index+1)
		if p.description != "" {
			lead += ", " + p.description + ","
		}
		*leads = append(*leads, lead+" with the same face, hair and build.")
	}
	return fmt.Sprintf("the person from reference image %d", index+1)
}

func wordRune(rest string) bool {
	r, _ := utf8.DecodeRuneInString(rest)
	return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_'
}

func (l library) editsImages(ctx context.Context, a store.Account, model string) (bool, error) {
	models, err := l.Radiance.Catalogue(ctx, l.Store, a)
	if err != nil {
		return false, err
	}
	for _, m := range models {
		if m.ID == model {
			return m.Capabilities.ImageEdit, nil
		}
	}
	return false, nil
}
