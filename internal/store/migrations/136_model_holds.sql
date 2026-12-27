-- A run's waiting jobs on a model that refused its first ones, held until the person tries again or switches.
CREATE TABLE queue_model_holds (
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    group_id INTEGER NOT NULL,
    model TEXT NOT NULL,
    error TEXT NOT NULL,
    PRIMARY KEY(account_id, group_id, model)
);
