/** Natural name order for every name sort: case, accents and punctuation aside, numbers by value. */
export const compareNames = new Intl.Collator(undefined, {
  ignorePunctuation: true,
  numeric: true,
  sensitivity: "base",
}).compare;
