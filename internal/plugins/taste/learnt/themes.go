package learnt

import (
	"cmp"
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/maxexcloo/studio/internal/llm/choosing"
	"github.com/maxexcloo/studio/internal/llm/h3"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/plugin/taste"
	"github.com/maxexcloo/studio/internal/plugins/taste/phrases"
	"github.com/maxexcloo/studio/internal/plugins/taste/preferences"
	"github.com/maxexcloo/studio/internal/plugins/taste/writer"
	"github.com/maxexcloo/studio/internal/wording"
)

// Themes are what the work an account likes, or dislikes, has in common, read from its captions with
// the embedding model rather than word by word: "rain", "neon" and "umbrella" liked together are one
// night in the rain. Where there are themes they stand in for learnt words and tags; where there are
// none, words and tags teach as before and the profile says why.
const (
	// themeGap is how long after a grouping its account is looked at again. Captions already read are
	// kept, so a look costs an embedding for each new one and a text call only for new themes.
	themeGap = 6 * time.Hour
	// themeAlike is how alike two groups are on average to be one theme: a third of the way from any two
	// of the person's own results (ideas.Alike) to the same text. Lower joins what only shares a medium,
	// higher leaves every prompt on its own.
	themeAlike = 1.0 / 3
	// A theme takes themeLeast different prompts, so one prompt run many times is none, and grouping
	// themeTexts of them, as fewer say too little of what is usual.
	themeLeast = 3
	themeTexts = 10
	// themeSame is the share of prompts a new group has in common with an old theme to keep its name.
	themeSame = 0.5
	// themeRunes is how much of a caption is read.
	themeRunes = 1000
)

// A theme is one group of an account's work and how far its verdicts lean from their usual.
type theme struct {
	Name string `json:"name"`
	// Example is the text nearest its middle, which stands for it where ideas are compared by meaning.
	Example string  `json:"example"`
	Score   float64 `json:"score"`
	// Members are the keys of its prompts.
	Members []string `json:"members"`
	// Worded is one named by its own words, as the text model didn't name it.
	Worded bool `json:"worded,omitempty"`
}

// A grouping is an account's themes and what they were made from.
type grouping struct {
	Model string `json:"model"`
	// Read is a digest of the work they were made from, "" to make them again at the next look.
	Read   string  `json:"read"`
	Themes []theme `json:"themes"`
	// Lost is why there are none, or what fell back, for people to read.
	Lost string `json:"lost,omitempty"`
}

// noEmbedding is what the profile says without an embedding model.
const noEmbedding = "Studio learns from single words, as no embedding model is set to group your work by theme."

// ThemesNext groups the work of the account whose look is due, or reports when the next is due.
func (s *Service) ThemesNext(ctx context.Context) (bool, time.Time, error) {
	if s.Embedder == nil {
		return false, time.Time{}, nil
	}
	var account, due int64
	err := s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, `SELECT a.id,coalesce(iif(t.value->>'model'=?,t.due_at,0),0) AS due FROM accounts a
			LEFT JOIN taste_themes t ON t.account_id=a.id WHERE a.disabled=0 AND a.deleted=0 AND EXISTS(SELECT 1 FROM media WHERE account_id=a.id)
			ORDER BY due LIMIT 1`, s.model).Scan(&account, &due)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return false, time.Time{}, nil
	}
	if err != nil {
		return false, time.Time{}, err
	}
	if at := time.UnixMilli(due); at.After(time.Now()) {
		return false, at, nil
	}
	return true, time.Time{}, s.regroup(ctx, account)
}

// regroup makes an account's themes again where its work changed, keeping the old ones, which say so, when
// that fails. It is looked at again no sooner for that, so one account's fault holds up no other's.
func (s *Service) regroup(ctx context.Context, account int64) error {
	old, _, err := s.grouping(ctx, account)
	if err != nil {
		return err
	}
	began := time.Now().UnixMilli()
	made, err := s.regrouped(ctx, account, old)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		slog.Warn("Taste themes could not be made", "account", account, "error", err)
		made = old.outdated("grouping your work failed")
	}
	made.Model = s.model
	value, err := json.Marshal(made)
	if err != nil {
		return err
	}
	if err := s.Store.Write(ctx, func(tx *sql.Tx) error {
		// A reset meanwhile stands: the account stays due, to be read afresh.
		_, err := tx.ExecContext(ctx, `INSERT INTO taste_themes SELECT ?1,?2,?3 WHERE NOT EXISTS(SELECT 1 FROM taste_resets WHERE account_id=?1 AND reset_at>=?4)
			ON CONFLICT(account_id) DO UPDATE SET value=excluded.value,due_at=excluded.due_at`,
			account, string(value), time.Now().Add(themeGap).UnixMilli(), began)
		return err
	}); err != nil {
		return err
	}
	s.Stale(account)
	refreshing.Publish(s.Publish, account, struct{}{})
	return nil
}

// regrouped is what an account's work groups into now, or old where it hasn't changed.
func (s *Service) regrouped(ctx context.Context, account int64, old grouping) (grouping, error) {
	samples, _, err := s.samples(ctx, account)
	if err != nil {
		return grouping{}, err
	}
	works := worksOf(samples)
	read := digest(works)
	if read == old.Read {
		return old, nil
	}
	made, err := s.group(ctx, account, works, old)
	if made.Lost == "" {
		made.Read = read
	}
	return made, err
}

// outdated is the grouping kept as it is, to make again at the next look, as lost says why.
func (g grouping) outdated(lost string) grouping {
	g.Read, g.Lost = "", "Studio learns from single words for now, as "+lost+"."
	if len(g.Themes) > 0 {
		g.Lost = "These themes may be out of date, as " + lost + "."
	}
	return g
}

// grouping reads an account's themes, and whether they were ever made with the present model.
func (s *Service) grouping(ctx context.Context, account int64) (out grouping, known bool, err error) {
	if s.Embedder == nil {
		return grouping{Lost: noEmbedding}, false, nil
	}
	var raw string
	err = s.Store.Read(ctx, func(tx *sql.Tx) error {
		return tx.QueryRowContext(ctx, "SELECT value FROM taste_themes WHERE account_id=? AND value->>'model'=?", account, s.model).Scan(&raw)
	})
	if errors.Is(err, sql.ErrNoRows) {
		return grouping{}, false, nil
	}
	if err != nil {
		return grouping{}, false, err
	}
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		slog.Warn("Taste themes could not be read, so they are made afresh", "account", account, "error", err)
		return grouping{}, false, nil
	}
	return out, true, nil
}

// A work is one prompt's results: what they show, and their verdicts together.
type work struct {
	key, text    string
	weight, size float64
}

// worksOf gathers samples by prompt, each by its first result's caption, else by what the prompt
// describes, in a steady order.
func worksOf(samples []sample) []work {
	at := map[string]int{}
	var out []work
	for _, item := range samples {
		described := h3.Descriptive(item.prompt)
		text := wording.Line(cmp.Or(strings.TrimSpace(item.caption), described), themeRunes)
		if text == "" {
			continue
		}
		key := fmt.Sprintf("%x", sha256.Sum256([]byte(strings.ToLower(cmp.Or(strings.TrimSpace(described), text)))))[:16]
		i, ok := at[key]
		if !ok {
			i, at[key] = len(out), len(out)
			out = append(out, work{key: key, text: text})
		}
		out[i].weight += item.weight
		out[i].size += math.Abs(item.weight)
	}
	slices.SortFunc(out, func(a, b work) int { return cmp.Compare(a.key, b.key) })
	return out
}

// digest tells whether works changed: which there are, what they show and which way each leans.
func digest(works []work) string {
	h := sha256.New()
	for _, w := range works {
		fmt.Fprintf(h, "%s %t %s\n", w.key, w.weight > 0, w.text)
	}
	return fmt.Sprintf("%x", h.Sum(nil))
}

// group makes themes of works, naming those old has no name for.
func (s *Service) group(ctx context.Context, account int64, works []work, old grouping) (grouping, error) {
	if len(works) < themeTexts {
		return grouping{Lost: fmt.Sprintf("Studio learns from single words until you have made or rated %d different prompts.", themeTexts)}, nil
	}
	texts := make([]string, len(works))
	for i, w := range works {
		texts[i] = w.text
	}
	byText, lost, err := s.PhraseVectors(ctx, account, texts)
	if err != nil {
		return grouping{}, err
	}
	vectors := make([][]float32, len(works))
	for i, text := range texts {
		vectors[i] = byText[strings.ToLower(text)]
		if lost == "" && (len(vectors[i]) == 0 || len(vectors[i]) != len(vectors[0])) {
			lost = "the embedding model's answers don't compare"
		}
	}
	if lost != "" {
		slog.Warn("Taste themes could not be made", "account", account, "model", s.model, "reason", lost)
		return old.outdated(lost), nil
	}
	near, ok := ideas.Alike(vectors)
	if !ok {
		return grouping{Lost: "Studio learns from single words, as the embedding model can't tell your work apart."}, nil
	}
	var net, total float64
	for _, w := range works {
		net, total = net+w.weight, total+w.size
	}
	usual := net / (total + liftPrior)
	var out grouping
	var groups [][]int
	for _, members := range clusters(len(works), near) {
		if len(members) < themeLeast {
			continue
		}
		var weight, size float64
		for _, i := range members {
			weight, size = weight+works[i].weight, size+works[i].size
		}
		// As for words, a theme liked no more than the rest teaches nothing.
		lift := weight - usual*size
		if weight*lift <= 0 {
			continue
		}
		members = central(members, near)
		t := theme{Score: lift}
		for _, i := range members {
			t.Members = append(t.Members, works[i].key)
			if t.Example == "" && works[i].weight*lift > 0 {
				t.Example = works[i].text
			}
		}
		out.Themes, groups = append(out.Themes, t), append(groups, members)
	}
	if len(out.Themes) == 0 {
		out.Lost = "Studio learns from single words, as your likes and dislikes share no clear theme yet."
		return out, nil
	}
	s.name(ctx, account, &out, groups, texts, old)
	return out, ctx.Err()
}

// clusters joins the two most alike groups of n texts, by the average likeness of their members,
// until none are themeAlike.
func clusters(n int, near func(i, j int) float64) [][]int {
	groups, alike := make([][]int, n), make([][]float64, n)
	for i := range n {
		groups[i], alike[i] = []int{i}, make([]float64, n)
		for j := range i {
			alike[i][j] = near(i, j)
			alike[j][i] = alike[i][j]
		}
	}
	for {
		a, b, most := 0, 0, themeAlike
		for i := range n {
			for j := range i {
				if groups[i] != nil && groups[j] != nil && alike[i][j] > most {
					a, b, most = j, i, alike[i][j]
				}
			}
		}
		if a == b {
			return slices.DeleteFunc(groups, func(g []int) bool { return g == nil })
		}
		x, y := float64(len(groups[a])), float64(len(groups[b]))
		for k := range n {
			alike[a][k] = (x*alike[a][k] + y*alike[b][k]) / (x + y)
			alike[k][a] = alike[a][k]
		}
		groups[a], groups[b] = append(groups[a], groups[b]...), nil
	}
}

// central orders a group's members from the most like the rest of it to the least.
func central(members []int, near func(i, j int) float64) []int {
	mean := map[int]float64{}
	for _, i := range members {
		for _, j := range members {
			if i != j {
				mean[i] += near(i, j)
			}
		}
	}
	return slices.SortedFunc(slices.Values(members), func(a, b int) int { return cmp.Or(cmp.Compare(mean[b], mean[a]), cmp.Compare(a, b)) })
}

// name gives each theme the name of the old one it continues, else one from the text model, else its
// own most telling words, which the next look tries to better.
func (s *Service) name(ctx context.Context, account int64, out *grouping, groups [][]int, texts []string, old grouping) {
	taken := map[string]bool{}
	var unnamed []int
	for i := range out.Themes {
		t := &out.Themes[i]
		best := themeSame
		for _, o := range old.Themes {
			if share := shared(t.Members, o.Members); share >= best && !o.Worded && !taken[strings.ToLower(o.Name)] {
				best, t.Name = share, o.Name
			}
		}
		if t.Name == "" {
			unnamed = append(unnamed, i)
		}
		taken[strings.ToLower(t.Name)] = true
	}
	if len(unnamed) == 0 {
		return
	}
	names, err := s.themeNames(ctx, account, unnamed, groups, texts, taken)
	if err == nil {
		for n, i := range unnamed {
			out.Themes[i].Name = names[n]
		}
		return
	}
	slog.Warn("Taste themes go by their words", "account", account, "themes", len(unnamed), "error", err)
	for _, i := range unnamed {
		out.Themes[i].Name, out.Themes[i].Worded = telling(groups[i], texts), true
	}
	out.Lost = "Some themes go by their words, as no text model named them."
}

// shared is how much of two sets of keys is in both.
func shared(a, b []string) float64 {
	both := 0
	for _, k := range a {
		if slices.Contains(b, k) {
			both++
		}
	}
	return float64(both) / float64(max(1, len(a)+len(b)-both))
}

// themeNames asks the text model for a short name for each of the unnamed groups.
func (s *Service) themeNames(ctx context.Context, account int64, unnamed []int, groups [][]int, texts []string, taken map[string]bool) ([]string, error) {
	if !s.writer.Ready() {
		return nil, choosing.ErrNoModel
	}
	a, err := s.Store.Accounts.EnabledAccount(ctx, account)
	if err != nil {
		return nil, err
	}
	shown := make([][]string, len(unnamed))
	for n, i := range unnamed {
		for _, m := range groups[i] {
			shown[n] = append(shown[n], texts[m])
		}
	}
	return s.writer.ThemeNames(ctx, a, shown, taken)
}

// telling names a group by the two words most of it has and the rest of the texts don't.
func telling(members []int, texts []string) string {
	in, all := map[string]float64{}, map[string]float64{}
	for i, text := range texts {
		words := phrases.WordsIn(text)
		for word := range words {
			all[word]++
			if slices.Contains(members, i) {
				in[word]++
			}
		}
	}
	words := make([]string, 0, len(in))
	score := func(word string) float64 { return in[word]/float64(len(members)) - all[word]/float64(len(texts)) }
	for word := range in {
		words = append(words, word)
	}
	slices.SortFunc(words, func(a, b string) int { return cmp.Or(cmp.Compare(score(b), score(a)), cmp.Compare(a, b)) })
	return wording.Line(cmp.Or(strings.Join(words[:min(2, len(words))], " & "), "alike"), writer.MaxThemeName)
}

// learned is what an account's samples teach: its themes in place of words and tags where it has any,
// and otherwise why not.
func (s *Service) learned(ctx context.Context, account int64, samples []sample, p preferences.Preferences, limits map[string]int) (liked, disliked []trait, lost string, err error) {
	g, known, err := s.grouping(ctx, account)
	if err != nil {
		return nil, nil, "", err
	}
	lost = g.Lost
	if s.Embedder != nil && !known && len(samples) > 0 {
		lost = "Studio learns from single words until it has grouped your work by theme, which it does in the background."
	}
	if len(g.Themes) > 0 {
		limits = withoutWords(limits)
	}
	liked, disliked = traitsWithin(samples, p, limits)
	var towards, away []trait
	for _, t := range g.Themes {
		item := trait{Name: t.Name, Kind: "themes", Score: math.Abs(t.Score), example: t.Example}
		if t.Score > 0 {
			towards = append(towards, item)
		} else {
			away = append(away, item)
		}
	}
	for _, side := range []*[]trait{&towards, &away} {
		slices.SortStableFunc(*side, func(a, b trait) int { return cmp.Compare(b.Score, a.Score) })
		*side = (*side)[:min(taste.MostThemes, len(*side))]
	}
	return append(towards, liked...), append(away, disliked...), lost, nil
}
