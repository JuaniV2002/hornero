-- A recipe lives on its Cuaderno row. recipe: JSON (docs/design-features.md 11.8);
-- recipe_src: 'sonnet' (written by the assistant for the row's plan) or 'mine' (typed or read by the couple); NULL = no recipe yet.
ALTER TABLE history ADD COLUMN recipe TEXT;
ALTER TABLE history ADD COLUMN recipe_src TEXT;
