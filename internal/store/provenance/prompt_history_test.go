package provenance

import (
	"reflect"
	"testing"
)

func kinds(h PromptHistory) []PromptStepKind {
	var out []PromptStepKind
	for _, step := range h {
		out = append(out, step.Step)
	}
	return out
}

func TestPromptHistoryKeepsOnlyStepsThatChangedTheWords(t *testing.T) {
	t.Parallel()
	h := PromptHistory(nil).
		With(PromptStep{Step: StepTyped, Prompt: " a fox "}).
		With(PromptStep{Step: StepEnhanced, Model: "writer", Prompt: "a fox"}).
		With(PromptStep{Step: StepEnhanced, Model: "writer", Prompt: "a red fox"}).
		With(PromptStep{Step: StepNegative, Model: "writer", Prompt: "a red fox", Negative: "blur"}).
		With(PromptStep{Step: StepSwitched, Model: "other", From: "one", Detail: "Switched from One after a failure"}).
		With(PromptStep{Step: StepTriggers, Detail: "Film", Prompt: "a red fox, film", Negative: "blur", Running: true}).
		With(PromptStep{Step: StepSkipped, Detail: "Not adapted", Prompt: "a red fox, film", Negative: "blur", Running: true}).
		With(PromptStep{Step: StepSent, Model: "other", Prompt: "a red fox, film", Negative: "blur", Running: true})
	want := []PromptStepKind{StepTyped, StepEnhanced, StepNegative, StepSwitched, StepTriggers, StepSkipped, StepSent}
	if got := kinds(h); !reflect.DeepEqual(got, want) {
		t.Fatalf("steps are %v, want %v", got, want)
	}
	read, err := ReadPromptHistory(h.Column())
	if err != nil || !reflect.DeepEqual(read, h) {
		t.Fatalf("a stored history reads back as %+v (%v), want %+v", read, err, h)
	}
	if got := kinds(h.Before()); !reflect.DeepEqual(got, want[:4]) {
		t.Fatalf("another run starts from %v, want what came before this one", got)
	}
	if got := kinds(h.LedTo("a red fox", "blur")); !reflect.DeepEqual(got, want[:3]) {
		t.Fatalf("a rerun of the prompt asked for keeps %v", got)
	}
	if got := h.LedTo("a boat", ""); len(got) != 1 || got[0].Step != StepAsked || got[0].Prompt != "a boat" {
		t.Fatalf("a prompt its steps don't lead to starts as %+v", got)
	}
}

func TestPromptHistoryShowsNamesAndNothingWhereNothingHappened(t *testing.T) {
	t.Parallel()
	name := func(model string) string { return map[string]string{"writer": "Writer"}[model] }
	bare := PromptHistory{{Step: StepTyped, Prompt: "a fox"}, {Step: StepSent, Model: "m", Prompt: "a fox"}}
	if got := bare.Shown(name); got != nil {
		t.Fatalf("a prompt that ran as typed shows %+v", got)
	}
	got := PromptHistory{{Step: StepTyped, Prompt: "a fox"}, {Step: StepEnhanced, Model: "writer", Prompt: "a red fox"}, {Step: StepSwitched, Model: "gone"},
		{Step: StepSent, Model: "gone", Prompt: "a red fox"}}.Shown(name)
	if len(got) != 4 || got[1].ModelName != "Writer" || !got[1].Changed || got[2].Changed || got[2].Prompt != "a red fox" || got[3].Changed || got[3].ModelName != "" {
		t.Fatalf("shown as %+v", got)
	}
}

func TestPromptHistoryKeepsWhereALongOneBegan(t *testing.T) {
	t.Parallel()
	h := PromptHistory{{Step: StepTyped, Prompt: "0"}}
	for i := range 40 {
		h = h.With(PromptStep{Step: StepChanged, Prompt: string(rune('a' + i))})
	}
	if len(h) != maxPromptSteps || h[0].Step != StepTyped {
		t.Fatalf("%d steps from %q", len(h), h[0].Step)
	}
}

func TestPromptHistoryTakesOnlyAScreensOwnSteps(t *testing.T) {
	t.Parallel()
	if !(PromptHistory{{Step: StepTyped}, {Step: StepEnhanced}}).Valid() {
		t.Error("a composer's steps should be taken")
	}
	for _, kind := range []PromptStepKind{StepSent, StepSwitched, StepDream, StepChat, "made-up"} {
		if (PromptHistory{{Step: kind}}).Valid() {
			t.Errorf("%q should not be taken from a screen", kind)
		}
	}
}

func TestAFinishedPromptIsOneAnAssistantWroteAndNobodyEdited(t *testing.T) {
	step := func(kind PromptStepKind, prompt string) PromptStep { return PromptStep{Step: kind, Prompt: prompt} }
	for name, c := range map[string]struct {
		h    PromptHistory
		want bool
	}{
		"written":               {PromptHistory{step(StepWritten, "a fox runs")}, true},
		"enhanced":              {PromptHistory{step(StepTyped, "a fox"), step(StepEnhanced, "a fox runs")}, true},
		"adapted, then moved":   {PromptHistory{step(StepAsked, "a fox"), step(StepAdapted, "a fox runs"), step(StepSwitched, "")}, true},
		"written, then changed": {PromptHistory{step(StepWritten, "a fox"), step(StepChanged, "a fox runs")}, true},
		"typed":                 {PromptHistory{step(StepTyped, "a fox runs")}, false},
		"typed, then changed":   {PromptHistory{step(StepTyped, "a fox"), step(StepChanged, "a fox runs")}, false},
		"written, then edited":  {PromptHistory{step(StepWritten, "a fox"), step(StepEdited, "a fox runs")}, false},
		"another prompt":        {PromptHistory{step(StepWritten, "a fox sits")}, false},
		"no steps":              {nil, false},
	} {
		if got := c.h.Finished(" a fox runs\n"); got != c.want {
			t.Errorf("%s: finished %v, want %v", name, got, c.want)
		}
	}
}
