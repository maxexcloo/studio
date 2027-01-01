# Architecture & Prompting Review Rubric

Answer each question for every change to prompts, Dream, Taste, models or settings. Any **Fail** blocks the merge; "not applicable" needs a reason in the PR. Work under #5449 may leave an older failure in place, but never add to or extend one.

## Prompts & Variety

1. **Content lists.** Does the change add, extend or swap entries in a compiled list of places, activities, subjects, moods, stories, looks or camera moves? **Fail.** Variety comes from the person's Taste, history and request, and from what the model does well; new ideas go through `internal/llm/ideas`. Library records people can edit are fine.
2. **Blind rolls.** Is a random value put to a writer before it has named ideas from the brief, picture, notes and Taste? **Fail.** Chance may choose which of a person's own context is shown, or offer a loose cue after an idea is chosen.
3. **Slots.** Is an instruction built from one sentence per drawn value ("Set it in…", "Light it with…")? **Fail.**
4. **Examples.** Does an instruction hold a scene, person, garment, title or spoken line a writer could copy? **Fail.** Use placeholders such as `<title>` or `{shot size}`.
5. **Register.** Does shared text force energy, pace or tone, or refuse calm or still wording, that neither the request nor the model's guide asks for? **Fail.** Read it from the picture and the request: quiet and wild must both come out right.
6. **Meaning by pattern.** Does a new regular expression or word list decide what a person's words mean? **Fail.** It breaks on synonyms, negation and other languages. Ask the text model or use a structured field. Safety and format checks are fine.
7. **Patches.** Does it contain an earlier injection with another list, pattern or "only a hint" line? **Fail.** Remove the injection.

## Taste

8. **Both ways.** Can a like add something new here, and a dislike remove it? **Fail** if only removal works, or if any kind of thing can't be learnt. Only a direct edit, fix or recreation leaves out what the person likes.

## Models

9. **Knowledge as data.** Does code outside the format adapter (`internal/llm/h3`, `internal/llm/motion`) compare a family or model ID, or does the frontend parse a prompt's format? **Fail.** Use Radiance's card or a Library record: a guide says its prompt format and cuts, a template what it needs and rules out, and a cloud model what it takes. Go serves prompts as plain text beside the original.
10. **Guides.** Does every path that writes a prompt receive the target model's guide unchanged, and what the Library says of the model and its LoRAs? **Fail** if one is missing, or if shared text overrides it.
11. **One resolver.** Does it add a second model picker, or its own fallback between models? **Fail.** Each choice has one home, and `internal/generation` resolves it.

## Parity & Visibility

12. **Every surface.** Say how it behaves in the composer, Chat, Dream, More Like This, Vary, Animate, Storyboard and MCP.
13. **Quiet failure.** Can a failed or skipped step give a worse prompt or another model without showing it? **Fail.** Record it in Prompt History or show the error.
14. **Numbers.** Is each new share, weight or threshold measured, a setting, or explained?
15. **Length.** Does a text model now read more than before? Give the words each changed call sends, before and after. **Fail** if a rule is added without another going, if one is said twice in a call, or if a block is sent that the call has no use for. Rules added to a long text are lost. Limits: 3,000 words for all the tools a Chat reply offers (a test holds this), 450 for its instruction, 1,000 for the clip writer's without its guide (tests hold these too) and 750 for a new or changed prompting guide; a guide keeps a cut only where live results are as good.

## Quick Check

Compare this with `main`. Each new hit needs an answer above; old ones are leads, not faults.

```sh
git grep -nE 'FamilyName ==|H3Family|CloudFamily|rng\.|rand\.(New|IntN|Float64)|Balanced\(|Cues\(|MustCompile|options:"models|integrated_multimodal|\[Shot' -- internal frontend/src ':!*_test.go' ':!*.test.ts*'
```
