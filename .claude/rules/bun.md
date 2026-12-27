# Checks to run after edits

After changing code, run `bun lint` (needs Bun 1.5 or later, `bun --version`; nothing to install for it). Tests stay `npm test`.

Don't run `bun fmt` here: some tests read `public/app.js` as text and match whole lines, so reformatting can break them.

If Bun is missing or older than 1.5, say so instead of skipping the check.
