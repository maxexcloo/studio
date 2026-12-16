// Package people saves the people a prompt names with @Name and expands each mention as the run
// starts. Their records are Library items of kind people.
package people

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/maxexcloo/studio/internal/media"
	"github.com/maxexcloo/studio/internal/plugin"
	"github.com/maxexcloo/studio/internal/queue"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/store"
)

// Plugin is People, on unless studio.yaml turns it off.
type Plugin struct{}

func (Plugin) On() bool { return true }

type people struct{ plugin.Services }

const notFound = "Person not found"

func (Plugin) Configure(services plugin.Services, _ map[string]any) (plugin.Contribution, error) {
	l := people{services}
	return plugin.Contribution{Prepare: l.prepare, Expand: l.mentions, Tools: l.tools(),
		Routes: []plugin.Route{
			{Method: "POST", Path: "/describe", Handler: l.personLooks},
			{Method: "POST", Path: "/ideas", Handler: l.personIdeas},
		},
	}, nil
}

// prepare checks a job's mentions fit, on a copy; they expand only when the job runs.
func (l people) prepare(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	probe := *job
	probe.References = slices.Clone(job.References)
	return l.mentions(ctx, a, &probe, maps.Clone(params))
}

func (l people) personIdeas(w http.ResponseWriter, r *http.Request, a store.Account) {
	for _, feature := range []string{"people", "promptAssistant"} {
		if !a.Access.Features[feature] {
			plugin.Respond(w, store.FeatureError(feature), notFound)
			return
		}
	}
	if l.Models.Vision == "" || l.Media == nil {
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
	ctx := r.Context()
	if !plugin.Respond(w, l.Store.CheckModel(ctx, a, l.Models.Vision), notFound) {
		return
	}
	images := make([]string, 0, len(form.AssetIDs))
	for _, id := range form.AssetIDs {
		entry, err := l.Store.Reference(ctx, a.ID, id)
		if !plugin.Respond(w, err, notFound) {
			return
		}
		if entry.Kind != "image" {
			plugin.Respond(w, sql.ErrNoRows, notFound)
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
	answer, err := l.Radiance.Vision(ctx, l.Models.Vision, instruction, images)
	if err != nil {
		plugin.Upstream(w, err)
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

// personLooks prefills Save Person's Visual Description from its first image.
func (l people) personLooks(w http.ResponseWriter, r *http.Request, a store.Account) {
	if !a.Access.Features["people"] {
		plugin.Respond(w, store.FeatureError("people"), notFound)
		return
	}
	var form struct {
		MediaID int64 `json:"mediaId"`
	}
	if !plugin.Decode(w, r, &form) {
		return
	}
	ctx := r.Context()
	if l.Models.Vision != "" && !plugin.Respond(w, l.Store.CheckModel(ctx, a, l.Models.Vision), notFound) {
		return
	}
	description, err := l.describePerson(ctx, a, form.MediaID)
	var refusal plugin.ToolError
	var upstream *radiance.HTTPError
	switch {
	case errors.As(err, &refusal):
		plugin.Problem(w, http.StatusBadRequest, refusal.Message)
	case errors.As(err, &upstream), errors.Is(err, context.DeadlineExceeded):
		plugin.Upstream(w, err)
	case plugin.Respond(w, err, notFound):
		plugin.JSON(w, http.StatusOK, map[string]string{"description": description})
	}
}

// describePerson writes a saved person's lasting appearance from a gallery image.
func (l people) describePerson(ctx context.Context, a store.Account, id int64) (string, error) {
	if l.Models.Vision == "" || l.Media == nil {
		return "", plugin.ToolError{Message: "Describing people needs Studio's vision model"}
	}
	if !a.Access.Features["promptAssistant"] {
		return "", store.FeatureError("promptAssistant")
	}
	item, err := l.Store.Media(ctx, a.ID, id)
	if err != nil {
		return "", err
	}
	if item.Kind != "image" {
		return "", plugin.ToolError{Message: "Choose an available image"}
	}
	image, err := l.Media.ThumbnailURL(item, 1<<20)
	if err != nil {
		return "", err
	}
	text, err := l.Radiance.Vision(ctx, l.Models.Vision, "Describe the main person's lasting appearance in one short phrase for an image prompt: apparent age range, build, skin tone, face, and hair color and style. Leave out clothing, pose, expression and setting. Use American English. Reply with only the phrase.", []string{image})
	if err != nil {
		return "", err
	}
	return strings.Trim(strings.TrimSpace(text), `".`), nil
}

type person struct {
	name, description string
	references        []int64
}

// mention is one @Name in a prompt, its byte range and who it names.
type mention struct {
	start, end int
	who        *person
}

// mentions expands each @-mentioned saved person in the prompt. When the job's model edits
// images, a mentioned person with references keeps their face from their primary reference in a
// free slot (a lone person gets their other references too while slots last); otherwise a
// person is named and described in words.
func (l people) mentions(ctx context.Context, a store.Account, job *store.Job, params map[string]json.RawMessage) error {
	var prompt string
	if json.Unmarshal(params["prompt"], &prompt) != nil || !strings.Contains(prompt, "@") || !a.Access.Features["people"] {
		return nil
	}
	saved, err := savedPeople(ctx, l.Store, a)
	if err != nil {
		return err
	}
	found := findMentions(prompt, saved)
	if len(found) == 0 {
		return nil
	}
	references := make([]int64, len(job.References))
	for i, ref := range job.References {
		references[i] = ref.ID
	}
	edits := false
	if job.Route() == "image" {
		if edits, err = l.editsImages(ctx, a, job.Model); err != nil {
			return err
		}
	}
	named := []*person{}
	for _, m := range found {
		if !slices.Contains(named, m.who) {
			named = append(named, m.who)
		}
	}
	// slots holds each person's reference numbers, counted from one.
	slots := map[*person][]int{}
	for _, p := range named {
		if !edits || len(p.references) == 0 {
			continue
		}
		wanted := p.references[:1]
		if len(named) == 1 {
			wanted = p.references
		}
		for n, id := range wanted {
			index := slices.Index(references, id)
			if index < 0 {
				if len(references) >= queue.MaxReferences {
					if n == 0 {
						return queue.FieldError{Field: "request.references",
							Err: fmt.Errorf("%w: there's no reference slot left for %s", queue.ErrReference, p.name)}
					}
					break
				}
				references = append(references, id)
				index = len(references) - 1
			}
			slots[p] = append(slots[p], index+1)
		}
	}
	var out strings.Builder
	last := 0
	for _, m := range found {
		out.WriteString(prompt[last:m.start])
		if numbers := slots[m.who]; len(numbers) > 0 {
			out.WriteString("the person from " + imageNumbers(numbers))
		} else if m.who.description != "" {
			out.WriteString(m.who.name + ", " + m.who.description)
		} else {
			out.WriteString(m.who.name)
		}
		last = m.end
	}
	out.WriteString(prompt[last:])
	var leads []string
	for _, p := range named {
		if numbers := slots[p]; len(numbers) > 0 {
			lead := "The person from " + imageNumbers(numbers)
			if p.description != "" {
				lead += ", " + p.description + ","
			}
			leads = append(leads, lead+" with the same face, hair and build.")
		}
	}
	expanded := out.String()
	if len(leads) > 0 {
		expanded = strings.Join(leads, " ") + " " + expanded
	}
	params["prompt"], _ = json.Marshal(expanded)
	for _, id := range references[len(job.References):] {
		job.References = append(job.References, store.Reference{ID: id, Role: "reference"})
	}
	return nil
}

func imageNumbers(numbers []int) string {
	if len(numbers) == 1 {
		return fmt.Sprintf("reference image %d", numbers[0])
	}
	words := make([]string, len(numbers))
	for i, n := range numbers {
		words[i] = strconv.Itoa(n)
	}
	return "reference images " + strings.Join(words[:len(words)-1], ", ") + " and " + words[len(words)-1]
}

// savedPeople reads all of the account's saved people.
func savedPeople(ctx context.Context, db *store.Store, a store.Account) ([]person, error) {
	var saved []person
	err := db.Read(ctx, func(tx *sql.Tx) error {
		rows, err := tx.QueryContext(ctx, `SELECT name,description,data FROM library_items WHERE owner_id=? AND kind='people' ORDER BY id`, a.ID)
		if err != nil {
			return err
		}
		saved, err = store.Collect(rows, func(rows *sql.Rows) (person, error) {
			var name, description, raw string
			if err := rows.Scan(&name, &description, &raw); err != nil {
				return person{}, err
			}
			var data struct {
				ReferenceIDs []int64
				Description  string
			}
			_ = json.Unmarshal([]byte(raw), &data)
			description = cmp.Or(strings.TrimSpace(description), strings.TrimSpace(data.Description))
			return person{strings.TrimSpace(name), strings.TrimRight(description, ".,;: "), data.ReferenceIDs}, nil
		})
		return err
	})
	return saved, err
}

// Names lists the names of all the account's saved people.
func Names(ctx context.Context, db *store.Store, a store.Account) ([]string, error) {
	saved, err := savedPeople(ctx, db, a)
	names := make([]string, 0, len(saved))
	for _, p := range saved {
		names = append(names, p.name)
	}
	return names, err
}

// findMentions finds whole-word @Name mentions, case-insensitively; the longest name wins, so
// "@Ann Lee" isn't read as "@Ann".
func findMentions(prompt string, people []person) []mention {
	sorted := make([]*person, 0, len(people))
	for i := range people {
		if people[i].name != "" {
			sorted = append(sorted, &people[i])
		}
	}
	slices.SortFunc(sorted, func(x, y *person) int { return len(y.name) - len(x.name) })
	found := []mention{}
	for i := 0; i < len(prompt); i++ {
		if prompt[i] != '@' || i > 0 && wordBefore(prompt[:i]) {
			continue
		}
		for _, p := range sorted {
			end := i + 1 + len(p.name)
			if end <= len(prompt) && strings.EqualFold(prompt[i+1:end], p.name) && (end == len(prompt) || !wordRune(prompt[end:])) {
				found = append(found, mention{i, end, p})
				i = end - 1
				break
			}
		}
	}
	return found
}

func wordRune(rest string) bool {
	r, _ := utf8.DecodeRuneInString(rest)
	return word(r)
}

func wordBefore(text string) bool {
	r, _ := utf8.DecodeLastRuneInString(text)
	return word(r)
}

func word(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) || r == '_' }

func (l people) editsImages(ctx context.Context, a store.Account, model string) (bool, error) {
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

func (l people) imagePreview(w http.ResponseWriter, entry store.Media) (string, bool) {
	content, err := l.Media.ThumbnailURL(entry, 4<<20)
	if errors.Is(err, media.ErrLargeThumbnail) {
		plugin.Problem(w, 413, "Image preview is too large")
		return "", false
	}
	return content, plugin.Respond(w, err, notFound)
}
