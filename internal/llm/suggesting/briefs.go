package suggesting

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/maxexcloo/studio/internal/llm/asking"
	"github.com/maxexcloo/studio/internal/llm/ideas"
	"github.com/maxexcloo/studio/internal/llm/prompts"
	"github.com/maxexcloo/studio/internal/llm/taste"
	"github.com/maxexcloo/studio/internal/radiance"
	"github.com/maxexcloo/studio/internal/wording"
)

// examplesLeast clearly different pictures make a project's brief broad enough to suggest.
const (
	examplesLeast = 5
	maxExamples   = 8
	maxExample    = 200
)

// broadly asks a new project's writer for the idea behind several things rather than one result's
// details, and the pictures that prove it.
const broadly = "Name the idea behind several of them rather than one result's details, with room for many different pictures: list at least five clearly different ones the brief holds, and if it can't hold five, widen it or skip."

// newProject is the JSON shape a new project's writer replies in.
const newProject = `"name": "<two or three words>", "description": "<the idea, with room for many different pictures>", "styles": "<how they look>", "scope": "<one line: what stays fixed and what is open>", "examples": ["<at least five clearly different pictures the brief holds>"], "why": "<one short line>"`

// whySpelling keeps a proposal's brief in the spelling of generation prompts and its reason in the
// person's.
const whySpelling = "Write the brief's fields in American English and \"why\" in Australian English."

const briefEdit = `{"field": "description|styles|avoid", "text": "<the updated field>", "why": "<one short line>"}`

// Briefs suggests projects and edits to their briefs with nobody asking, as Dream does.
type Briefs struct {
	Ask ideas.Ask
	// Never is what the account never wants a brief to name, but for what the projects it starts from say already.
	Never []string
	// Valid reports whether a project may be called and described so, and LongestDescription is how many bytes a
	// description may have.
	Valid              func(name, description, styles string) bool
	LongestDescription int
}

// NewProject is a project suggested, or Skip where nothing calls for one.
type NewProject struct {
	Skip                                  bool
	Name, Description, Styles, Scope, Why string
	// Examples are pictures its brief holds, as the writer listed them (Examples).
	Examples []string
	// Results are the numbers of the liked prompts it came from, for FromLikes.
	Results []int `json:"-"`
}

// BriefEdit is an edit of one field of a project's brief, "description", "styles" or "avoid", or Skip.
type BriefEdit struct {
	Skip             bool
	Field, Text, Why string
}

// brief asks for a proposal in a JSON object, checked by check, which is given what refuses the words of a brief
// that name what the account never wants.
func brief[T any](ctx context.Context, b Briefs, instruction string, check func(reply *T, unwanted func(brief ...string) string) string) (T, error) {
	made, _, err := asking.Write(asking.WithJob(ctx, "dream-proposal"), []radiance.ChatMessage{{Role: "user", Content: prompts.Lines(taste.Never(b.Never), instruction)}}, b.Ask,
		func(reply *T) string {
			return check(reply, func(brief ...string) string { return taste.Unwanted(strings.Join(brief, "\n"), b.Never) })
		})
	return made, err
}

// checkNew says why a new project can't be suggested, or "": it is incomplete, one of existing by name, too narrow
// or names what the account never wants.
func (b Briefs) checkNew(p NewProject, existing []string, unwanted func(brief ...string) string) string {
	if !b.Valid(p.Name, p.Description, p.Styles) {
		return `Provide a non-empty "name" and "description" within their limits, or skip.`
	}
	if slices.Contains(existing, strings.ToLower(strings.TrimSpace(p.Name))) {
		return `That project name is already used; pick a distinct name and idea, or skip.`
	}
	if Examples(p.Examples) == nil {
		return `List at least five clearly different pictures in "examples", or skip.`
	}
	return unwanted(p.Name, p.Description, p.Styles)
}

// Examples keeps the distinct pictures a writer listed, or none when fewer than examplesLeast.
func Examples(list []string) []string {
	var out []string
	seen := map[string]bool{}
	for _, e := range list {
		e = wording.Truncate(strings.Join(strings.Fields(e), " "), maxExample)
		if key := strings.ToLower(e); e != "" && !seen[key] && len(out) < maxExamples {
			seen[key] = true
			out = append(out, e)
		}
	}
	if len(out) < examplesLeast {
		return nil
	}
	return out
}

// unlikeClause names declined or pending project suggestions to stay distinct from.
func unlikeClause(taken []string) string {
	if len(taken) == 0 {
		return ""
	}
	return " and unlike these suggestions they declined or still have waiting (" + strings.Join(taken, "; ") + ")"
}

// numbered lists lines by their number, from 1.
func numbered(lines []string) string {
	var list strings.Builder
	for i, line := range lines {
		fmt.Fprintf(&list, "%d. %s\n", i+1, line)
	}
	return list.String()
}

// FromChat suggests a project that carries a chat on, from the prompts of its results the person liked. It is unlike
// the projects they have, existing in lower case, and those taken, declined or still waiting.
func (b Briefs) FromChat(ctx context.Context, title, instructions string, liked, existing, taken []string) (NewProject, error) {
	return b.skippable(ctx, prompts.Lines("These are prompts of results a person liked in one chat. Write a Dream project that carries the chat on: a brief for new images of what they liked there. "+broadly+" If the prompts share no clear theme, or the theme matches an existing project ("+strings.Join(existing, ", ")+")"+unlikeClause(taken)+", reply {\"skip\":true}.",
		prompts.JSON(`{`+newProject+`}`),
		whySpelling, prompts.Data("the chat's title, instructions and prompts below"))+
		"\nChat: "+title+"\nIts standing instructions: "+instructions+"\nPrompts of results they liked:\n- "+strings.Join(liked, "\n- "), existing)
}

// FromBrowsing suggests a project from what describes the pictures the person saved on other sites, newest first.
func (b Briefs) FromBrowsing(ctx context.Context, saved, existing, taken []string) (NewProject, error) {
	return b.skippable(ctx, prompts.Lines("These describe pictures a person saved while browsing other sites, newest first. Only if a clear idea recurs across at least four of them that is distinct from existing projects ("+
		strings.Join(existing, ", ")+")"+unlikeClause(taken)+", write one Dream project for new images of it; otherwise reply {\"skip\":true}. "+broadly,
		prompts.JSON(`{`+newProject+`}`), whySpelling, prompts.Data("the descriptions"))+"\n"+numbered(saved), existing)
}

// skippable asks for one new project, which the writer may pass on.
func (b Briefs) skippable(ctx context.Context, instruction string, existing []string) (NewProject, error) {
	return brief(ctx, b, instruction, func(reply *NewProject, unwanted func(...string) string) string {
		if reply.Skip {
			return ""
		}
		return b.checkNew(*reply, existing, unwanted)
	})
}

// likesLeast is how many liked results a theme takes.
const likesLeast = 4

// FromLikes suggests a project from a theme that recurs in the prompts of images the person liked.
func (b Briefs) FromLikes(ctx context.Context, liked, existing, taken []string) (NewProject, error) {
	instruction := "These are prompts of images a person liked, numbered. Only if there is a strong, genuinely recurring theme across at least four of them that is clearly distinct from existing projects (" +
		strings.Join(existing, ", ") + ")" + unlikeClause(taken) + ", propose at most one new project; otherwise return {\"projects\":[]}. " + broadly + " " +
		prompts.JSON(`{"projects": [{`+newProject+`, "results": [<numbers>]}]}`) +
		"\n" + whySpelling + " " + prompts.Data("the prompts") + "\n" + numbered(liked)
	reply, err := brief(ctx, b, instruction, func(reply *struct {
		Projects []struct {
			NewProject
			Results []int
		}
	}, unwanted func(...string) string) string {
		if len(reply.Projects) == 0 {
			return ""
		}
		idea := &reply.Projects[0]
		if problem := b.checkNew(idea.NewProject, existing, unwanted); problem != "" {
			return problem
		}
		for _, n := range idea.Results {
			if n >= 1 && n <= len(liked) && !slices.Contains(idea.NewProject.Results, n) {
				idea.NewProject.Results = append(idea.NewProject.Results, n)
			}
		}
		if len(idea.NewProject.Results) < likesLeast {
			return `List at least four distinct prompt numbers in "results", or reply {"projects":[]}.`
		}
		return ""
	})
	if err != nil || len(reply.Projects) == 0 {
		return NewProject{Skip: true}, err
	}
	project := reply.Projects[0].NewProject
	project.Skip = false
	return project, nil
}

// Edit suggests an edit to a project's brief from notes on its recent results: why they missed the brief or, for
// those kept, the prompts of what the person liked. Declined are edits they turned down before.
func (b Briefs) Edit(ctx context.Context, lines, notes []string, kept bool, declined []string) (BriefEdit, error) {
	instruction := missed(lines, notes)
	if kept {
		instruction = keeping(lines, notes)
	}
	if len(declined) > 0 {
		instruction += "\nEdits they declined before; propose nothing like them:\n- " + strings.Join(declined, "\n- ")
	}
	return brief(ctx, b, instruction, func(reply *BriefEdit, unwanted func(...string) string) string {
		if reply.Skip {
			return ""
		}
		reply.Field = strings.ToLower(strings.TrimSpace(reply.Field))
		reply.Text = strings.TrimSpace(reply.Text)
		limit := 2048
		switch reply.Field {
		case "description":
			limit = b.LongestDescription
		case "styles", "avoid":
		default:
			return `Set "field" to "description", "styles" or "avoid", or reply {"skip":true}.`
		}
		if reply.Text == "" || len(reply.Text) > limit {
			return `Your reply had no usable "text".`
		}
		if reply.Field == "avoid" {
			return ""
		}
		return unwanted(reply.Text)
	})
}

// missed asks for a brief edit from the notes on why a project's recent results missed it.
func missed(lines, notes []string) string {
	return prompts.Lines("Several recent results of a Dream project missed its brief. Only if the miss notes reveal a clear, recurring gap in the brief itself, make the smallest targeted edit to one field (preserving the person's intent and voice). If the misses are unrelated model hiccups rather than a brief issue, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and notes below")) +
		"\n" + strings.Join(lines, "\n") +
		"\nWhy recent results missed:\n- " + strings.Join(notes, "\n- ")
}

// keeping asks for a brief edit towards what the project's results they liked share.
func keeping(lines, liked []string) string {
	return prompts.Lines("These are prompts of a Dream project's recent results that the person liked. Only if they share a clear, recurring quality the brief does not already ask for, make the smallest targeted edit to one field (preserving the person's intent and voice) so new results lean that way. If the brief already covers what they share, reply {\"skip\":true}.",
		prompts.JSON(briefEdit), whySpelling, prompts.Data("the brief and prompts below")) +
		"\n" + strings.Join(lines, "\n") +
		"\nPrompts of results they liked:\n- " + strings.Join(liked, "\n- ")
}

// Widen suggests a description that holds a new idea too, for a project whose brief is close to it, as an edit of its
// "description".
func (b Briefs) Widen(ctx context.Context, lines []string, idea string) (BriefEdit, error) {
	reply, err := brief(ctx, b, prompts.Lines("A new idea for Dream is close to an existing project. Widen the project's description so it holds the new idea too, keeping the person's intent and voice; if it already holds it, reply {\"skip\":true}.",
		prompts.JSON(`{"description": "<the widened description>", "why": "<one short line>"}`), whySpelling, prompts.Data("the brief and idea below"))+
		"\n"+strings.Join(lines, "\n")+"\nNew idea: "+idea,
		func(r *struct {
			Skip             bool
			Description, Why string
		}, unwanted func(...string) string) string {
			if r.Skip {
				return ""
			}
			r.Description = strings.TrimSpace(r.Description)
			if r.Description == "" || len(r.Description) > b.LongestDescription {
				return `Your reply had no usable "description".`
			}
			return unwanted(r.Description)
		})
	return BriefEdit{Skip: reply.Skip, Field: "description", Text: reply.Description, Why: reply.Why}, err
}

// Merge writes one project that holds the two whose briefs have grown alike.
func (b Briefs) Merge(ctx context.Context, first, second []string) (NewProject, error) {
	reply, err := brief(ctx, b, prompts.Lines("Two Dream projects have grown alike. Write one project that holds both, keeping the person's intent and voice.",
		prompts.JSON(`{"name": "<two or three words>", "description": "<a brief that holds both>", "styles": "<how they look>", "why": "<one short line>"}`),
		whySpelling, prompts.Data("the two briefs below"))+
		"\nFirst:\n"+strings.Join(first, "\n")+"\nSecond:\n"+strings.Join(second, "\n"),
		func(r *struct{ Name, Description, Styles, Why string }, unwanted func(...string) string) string {
			if !b.Valid(r.Name, r.Description, r.Styles) {
				return `Provide a non-empty "name" and "description" within their limits.`
			}
			return unwanted(r.Name, r.Description, r.Styles)
		})
	return NewProject{Name: reply.Name, Description: reply.Description, Styles: reply.Styles, Why: reply.Why}, err
}
