-- A saved note adjusts the row's plan for next time (in the background, after the note is saved).
-- plan_base: the plan the note was written about, kept from the first adjust so editing the note adjusts from it again,
-- never from the already adjusted plan; NULL = the plan is its own base ("Pedir otra sugerencia" clears it).
-- note_applied: the note the current plan already reflects; saving that same note again asks nothing.
ALTER TABLE history ADD COLUMN plan_base TEXT;
ALTER TABLE history ADD COLUMN note_applied TEXT;
