package writer

import "fmt"

// Goal says what each prompt idea is for: the prompt it starts from, "" for none, and how many reference
// images the generation uses.
func Goal(prompt string, references int) string {
	goal := ""
	if prompt != "" {
		goal = "The request is a starting prompt: each idea keeps its subject and intent and takes it a way of its own."
	}
	if references > 0 {
		goal += fmt.Sprintf(" The generation also uses %d reference image(s), attached when you can see images: every idea is built around them, and a prompt may call them reference image 1 and so on.", references)
	}
	return goal
}
