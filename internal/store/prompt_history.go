package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"unicode/utf8"
)

// PromptStep is one step a prompt took on its way to a model: where its words began, a change made
// to them, a switch of model, or what was sent. Prompt and Negative are the words after it.
type PromptStep struct {
	Step PromptStepKind `json:"step"`
	// Model is the text model that wrote the words or, for a switch and what was sent, the model that
	// makes the item. ModelName is its name, set as the steps are read.
	Model     string `json:"model,omitempty"`
	ModelName string `json:"modelName,omitempty"`
	// Detail says which: the Dream project, template, guide, LoRAs, characters or MCP client, or why
	// the model switched.
	Detail   string `json:"detail,omitempty"`
	Prompt   string `json:"prompt,omitempty"`
	Negative string `json:"negative,omitempty"`
	// Changed says the step's words differ from those of the step before it, set as the steps are read.
	Changed bool `json:"changed,omitempty"`
	// Running marks a step made as the job ran, which another run of it makes again.
	Running bool `json:"-"`
}

type PromptStepKind string

const (
	// Where the words began. StepAsked is the prompt of the item a run was made from.
	StepTyped    PromptStepKind = "typed"
	StepAsked    PromptStepKind = "asked"
	StepChat     PromptStepKind = "chat"
	StepMCP      PromptStepKind = "mcp"
	StepDream    PromptStepKind = "dream"
	StepIterate  PromptStepKind = "iterate"
	StepTemplate PromptStepKind = "template"
	// StepIdea is what the picture or clip was to show, as the idea was chosen before its prompt.
	StepIdea    PromptStepKind = "idea"
	StepWritten PromptStepKind = "written"
	// What changed them.
	StepChanged    PromptStepKind = "changed"
	StepVaried     PromptStepKind = "varied"
	StepReworded   PromptStepKind = "reworded"
	StepAdapted    PromptStepKind = "adapted"
	StepEnhanced   PromptStepKind = "enhanced"
	StepFixed      PromptStepKind = "fixed"
	StepNegative   PromptStepKind = "negative"
	StepGuide      PromptStepKind = "guide"
	StepDefaults   PromptStepKind = "defaults"
	StepTaste      PromptStepKind = "taste"
	StepLoRAs      PromptStepKind = "loras"
	StepCharacters PromptStepKind = "characters"
	StepTriggers   PromptStepKind = "triggers"
	StepEdited     PromptStepKind = "edited"
	StepParts      PromptStepKind = "parts"
	// What they ran on.
	StepSwitched PromptStepKind = "switched"
	StepSent     PromptStepKind = "sent"
)

// Choices lists every kind of step.
func (PromptStepKind) Choices() []PromptStepKind {
	return []PromptStepKind{StepTyped, StepAsked, StepChat, StepMCP, StepDream, StepIterate, StepTemplate, StepIdea, StepWritten, StepChanged, StepVaried,
		StepReworded, StepAdapted, StepEnhanced, StepFixed, StepNegative, StepGuide, StepDefaults, StepTaste, StepLoRAs, StepCharacters, StepTriggers, StepEdited, StepParts, StepSwitched, StepSent}
}

// ownSteps are the steps made on a screen, which it sends with the prompt they led to.
var ownSteps = []PromptStepKind{StepTyped, StepAsked, StepIterate, StepTemplate, StepIdea, StepWritten, StepChanged, StepVaried, StepEnhanced, StepFixed,
	StepNegative, StepCharacters, StepEdited}

// maxPromptSteps caps the steps kept before a run, dropping those after the first.
const maxPromptSteps = 20

// PromptHistory is the steps a prompt took, in order.
type PromptHistory []PromptStep

// Valid reports whether a screen could have made the steps it sent.
func (h PromptHistory) Valid() bool {
	return len(h) <= maxPromptSteps && !slices.ContainsFunc(h, func(s PromptStep) bool {
		return !slices.Contains(ownSteps, s.Step) || len(s.Prompt) > 16384 || len(s.Negative) > 16384 || len(s.Model) > 256 || utf8.RuneCountInString(s.Detail) > 500
	})
}

// Words are the prompt and negative prompt the last step left.
func (h PromptHistory) Words() (prompt, negative string) {
	for _, step := range slices.Backward(h) {
		if step.Step != StepSwitched {
			return step.Prompt, step.Negative
		}
	}
	return "", ""
}

// Began reports whether the history says where the words began.
func (h PromptHistory) Began() bool {
	return slices.ContainsFunc(h, func(s PromptStep) bool { return s.Step != StepSwitched })
}

// Finished reports whether an assistant wrote prompt in full: the last step to write or enhance the
// words did, only Studio has changed them since, and prompt is what they left.
func (h PromptHistory) Finished(prompt string) bool {
	if last, _ := h.Words(); last == "" || strings.TrimSpace(last) != strings.TrimSpace(prompt) {
		return false
	}
	for _, step := range slices.Backward(h) {
		switch step.Step {
		case StepWritten, StepEnhanced, StepAdapted:
			return true
		case StepIdea, StepChanged, StepVaried, StepReworded, StepFixed, StepNegative, StepGuide, StepDefaults, StepTaste, StepLoRAs,
			StepCharacters, StepTriggers, StepSwitched, StepSent:
		default:
			return false
		}
	}
	return false
}

// With adds a step after the others, unless it changed no words. What a history opens with, a
// switch and what was sent are kept whether or not they did.
func (h PromptHistory) With(step PromptStep) PromptHistory {
	step.Prompt, step.Negative = strings.TrimSpace(step.Prompt), strings.TrimSpace(step.Negative)
	prompt, negative := h.Words()
	if h.Began() && step.Step != StepSwitched && step.Step != StepSent && step.Prompt == prompt && step.Negative == negative {
		return h
	}
	if len(h) >= maxPromptSteps && !step.Running {
		h = slices.Delete(slices.Clone(h), 1, 2)
	}
	return append(slices.Clip(h), step)
}

// Before is the history as it stood before the job ran, which each run of it starts from.
func (h PromptHistory) Before() PromptHistory {
	return slices.DeleteFunc(slices.Clone(h), func(s PromptStep) bool { return s.Running })
}

// Written is the history without its switches and what was sent, for a run that starts from the
// words another one ended with.
func (h PromptHistory) Written() PromptHistory {
	out := slices.DeleteFunc(slices.Clone(h), func(s PromptStep) bool { return s.Step == StepSwitched || s.Step == StepSent })
	for i := range out {
		out[i].Running = false
	}
	return out
}

// LedTo are the steps that led an item's history to the prompt it was asked for with, or that prompt
// alone where the steps aren't known.
func (h PromptHistory) LedTo(prompt, negative string) PromptHistory {
	led, prompt := h.Before().Written(), strings.TrimSpace(prompt)
	if prompt == "" {
		return nil
	}
	if last, _ := led.Words(); last != prompt || !led.Began() {
		return PromptHistory{{Step: StepAsked, Prompt: prompt, Negative: strings.TrimSpace(negative)}}
	}
	return led
}

// Against is the history with the negative prompt its last words ran with, which another model may
// leave out.
func (h PromptHistory) Against(negative string) PromptHistory {
	if len(h) == 0 {
		return h
	}
	h = slices.Clone(h)
	h[len(h)-1].Negative = strings.TrimSpace(negative)
	return h
}

// Shown is the history as people read it, its models named by name: which steps changed the words,
// and nothing at all where a prompt ran just as it was typed.
func (h PromptHistory) Shown(name func(model string) string) PromptHistory {
	bare := true
	out := slices.Clone(h)
	prompt, negative := "", ""
	for i := range out {
		step := &out[i]
		if step.Model != "" {
			step.ModelName = name(step.Model)
		}
		if step.Step == StepSwitched {
			step.Prompt, step.Negative = prompt, negative
		}
		step.Changed = i > 0 && (step.Prompt != prompt || step.Negative != negative)
		prompt, negative = step.Prompt, step.Negative
		if step.Changed || step.Step != StepTyped && step.Step != StepAsked && step.Step != StepSent {
			bare = false
		}
	}
	if bare {
		return nil
	}
	return out
}

// storedStep is a step as its column holds it: words it left as they were are left out.
type storedStep struct {
	Step     PromptStepKind `json:"step"`
	Model    string         `json:"model,omitempty"`
	Detail   string         `json:"detail,omitempty"`
	Prompt   *string        `json:"prompt,omitempty"`
	Negative *string        `json:"negative,omitempty"`
	Running  bool           `json:"running,omitempty"`
}

func (h PromptHistory) column() string {
	stored := make([]storedStep, 0, len(h))
	prompt, negative := "", ""
	for _, step := range h {
		s := storedStep{Step: step.Step, Model: step.Model, Detail: step.Detail, Running: step.Running}
		if step.Step != StepSwitched {
			if step.Prompt != prompt {
				s.Prompt = &step.Prompt
			}
			if step.Negative != negative {
				s.Negative = &step.Negative
			}
			prompt, negative = step.Prompt, step.Negative
		}
		stored = append(stored, s)
	}
	data, _ := json.Marshal(stored)
	return string(data)
}

func readPromptHistory(column string) (PromptHistory, error) {
	var stored []storedStep
	if err := json.Unmarshal([]byte(column), &stored); err != nil {
		return nil, err
	}
	var out PromptHistory
	prompt, negative := "", ""
	for _, s := range stored {
		if s.Prompt != nil {
			prompt = *s.Prompt
		}
		if s.Negative != nil {
			negative = *s.Negative
		}
		step := PromptStep{Step: s.Step, Model: s.Model, Detail: s.Detail, Running: s.Running}
		if s.Step != StepSwitched {
			step.Prompt, step.Negative = prompt, negative
		}
		out = append(out, step)
	}
	return out, nil
}

// MediaPromptHistory is the history an item's job left it. For one made before steps were kept it
// is what is known: what was asked for, any switch and what was sent.
func (s *Store) MediaPromptHistory(ctx context.Context, account, id int64) (PromptHistory, error) {
	var column, settings string
	var asked, model, fallback string
	err := s.ReadDB.QueryRowContext(ctx, "SELECT prompt_history, prompt, model, fallback, settings FROM media WHERE account_id = ? AND id = ? AND deleted_at IS NULL",
		account, id).Scan(&column, &asked, &model, &fallback, &settings)
	if err != nil {
		return nil, err
	}
	if column != "[]" {
		return readPromptHistory(column)
	}
	var made Settings
	if err := json.Unmarshal([]byte(settings), &made); err != nil {
		return nil, err
	}
	if asked == "" || fallback == "" && made.Sent == "" && made.SentNegative == "" {
		return nil, nil
	}
	h := PromptHistory{{Step: StepAsked, Prompt: asked, Negative: made.Negative}}
	if fallback != "" {
		h = h.With(PromptStep{Step: StepSwitched, Model: model, Detail: fallback})
	}
	sent := PromptStep{Step: StepSent, Model: model, Prompt: asked, Negative: made.Negative}
	if made.Sent != "" {
		sent.Prompt = made.Sent
	}
	if made.SentNegative != "" {
		sent.Negative = made.SentNegative
	}
	return h.With(sent), nil
}

// TrailPromptHistory is the history of the newest item on an Iterate trail asked for with a prompt.
func (s *Store) TrailPromptHistory(ctx context.Context, account int64, trail, prompt string) (PromptHistory, error) {
	id, err := s.trailItem(ctx, account, trail, prompt)
	if err != nil || id == 0 {
		return nil, err
	}
	return s.MediaPromptHistory(ctx, account, id)
}

// TrailCharacters are who the newest item on an Iterate trail asked for with a prompt shows.
func (s *Store) TrailCharacters(ctx context.Context, account int64, trail, prompt string) ([]int64, error) {
	id, err := s.trailItem(ctx, account, trail, prompt)
	if err != nil || id == 0 {
		return nil, err
	}
	return s.ShownCharacters(ctx, Job{AccountID: account, ParentID: &id})
}

// trailItem is the newest item on an Iterate trail asked for with a prompt, 0 for none. Naming the
// reference as set lets media_origin_ref, which indexes only set ones, find the trail.
func (s *Store) trailItem(ctx context.Context, account int64, trail, prompt string) (id int64, err error) {
	err = s.ReadDB.QueryRowContext(ctx, `SELECT id FROM media INDEXED BY media_origin_ref
		WHERE account_id = ? AND origin_ref = ? AND origin_ref <> '' AND prompt = ? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1`,
		account, trail, strings.TrimSpace(prompt)).Scan(&id)
	if errors.Is(err, sql.ErrNoRows) {
		err = nil
	}
	return id, err
}

// JobPromptHistory is a job's history so far, empty for one from before steps were kept.
func (s *Store) JobPromptHistory(ctx context.Context, account, id int64) (PromptHistory, error) {
	var column string
	if err := s.ReadDB.QueryRowContext(ctx, "SELECT prompt_history FROM jobs WHERE account_id = ? AND id = ?", account, id).Scan(&column); err != nil {
		return nil, err
	}
	return readPromptHistory(column)
}

// SavePromptHistory records the steps a job's run made.
func (s *Store) SavePromptHistory(ctx context.Context, id int64, h PromptHistory) error {
	_, err := s.WriteDB.ExecContext(ctx, "UPDATE jobs SET prompt_history = ? WHERE id = ?", h.column(), id)
	return err
}
