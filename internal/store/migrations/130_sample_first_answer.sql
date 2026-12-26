-- Time to the first visible answer token after reasoning, in milliseconds.
ALTER TABLE model_samples ADD COLUMN first_answer_ms REAL;
