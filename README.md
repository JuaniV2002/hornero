<p align="center">
  <img src="public/icon-180.png" alt="Hornero icon" width="96" height="96">
</p>

<h1 align="center">Hornero</h1>

<p align="center">Tell it what you want to cook and it plans the cook for your actual oven: program, rack and temperature.</p>

I built this for my wife and me. We got a new oven with fourteen programs, four rack heights and a manual neither of us wanted to read twice. Every time we cooked something, we'd end up guessing. So I typed the manual into the app and let it do the guessing for us, with the oven's real limits as the rules.

It's an iPhone web app (installable as a PWA). The interface is in Spanish, because that's what we cook in.

## What it does

- **Plans a cook.** Type a dish (and optionally a quantity) and get up to four steps. Each step has the program, the rack (A to D), the temperature, the time, the preheat, the accessory to use and a short note.
- **Ideas from the fridge.** List what you have and it suggests up to three dishes the oven can handle, leaning on what we've saved as favourites.
- **Idea of the day.** One suggestion a day, with an optional push at an hour we choose.
- **Recipe.** A recipe for the plan, or your own: paste text or snap a photo of a recipe and it fills the form. If your recipe says how to bake it, the plan follows your recipe.
- **Shared timer.** One cook at a time for the house, shared by both phones. It runs the preheat, the steps and the reminders, and sends a push to both phones when something needs attention, even with the app closed.
- **Notebook.** Everything we've cooked is kept, with favourites and a note for each ("came out dry"). Asking again for the same dish takes the note into account.
- **Kitchen memory.** Short lines about how we cook (tastes, habits) that the app keeps up to date from our notes and feeds back into new plans. Food-safety times and temperatures are never lowered by it.

## How it works

```
iPhone (PWA)  ->  Worker  ->  Claude  ->  validator  ->  D1
                    |
                    +--> Durable Object (cook timer) -> Web Push
                    +--> cron (idea of the day, hourly push)
```

- **Worker.** `src/index.js` serves the API under `/api/*` and the static app from `public/`. Every API call needs the house access code in a header, and there are rate limits per address and for model calls (one key, two people sharing the bill).
- **Claude plus the validator.** The system prompt in `src/oven.js` holds the oven's programs, accessories, limits and the manual's cooking table. The model answers with structured output, and then `validatePlan` checks the result: the program must exist, the rack must be A to D, the temperature and time must be within range, and the accessory must be one the oven comes with (the perforated pizza pan is also capped at its maximum temperature). If a plan fails, it is rejected and never shown or stored.
- **D1.** Notebook, recipes, the daily idea, kitchen memory and push subscriptions live in D1 (`migrations/`). Asking for a dish that's already in the notebook answers from there, with no model call.
- **Cook timer.** `src/cook.js` is a Durable Object that owns the one active cook and sets an alarm for the next moment something happens. The phones only draw what it reports.
- **Push.** `src/push.js` sends Web Push with VAPID. Two cron triggers (`wrangler.jsonc`) make the daily idea and send its push at the chosen hour.

## Stack

Cloudflare Workers, D1, Durable Objects, Cron Triggers, Web Push. The model is called through `@anthropic-ai/sdk`. The front end is plain HTML, CSS and JS in `public/`: no framework, no build step. Tests use Node's built-in runner.

## Run it yourself

You need Node, a Cloudflare account and an Anthropic API key.

```sh
npm install
npx wrangler login

# Database: create it, then put the printed database_id in wrangler.jsonc
npx wrangler d1 create hornero
npx wrangler d1 migrations apply hornero --remote

# Secrets
npx wrangler secret put HORNERO_CODE        # the access code both phones type once
npx wrangler secret put ANTHROPIC_API_KEY
node scripts/vapid.mjs                      # makes the Web Push key pair and stores VAPID_PRIVATE_KEY

npx wrangler deploy
```

Things to change in `wrangler.jsonc` before deploying: the `database_id`, the `VAPID_SUBJECT` var (a URL that identifies your app to push services), and the rate-limit `namespace_id` values (any integers not used by another Worker on your account).

To run locally, apply the migrations with `--local` instead of `--remote`, put the same secret names in a `.dev.vars` file (it's gitignored), and run `npm run dev`. Open the app on the iPhone and use Share, then Add to Home Screen, to get the PWA.

Tests:

```sh
npm test
```

### The oven is mine, not yours

`src/oven.js` is specific to our oven (an Aurora QUNUQ HETG): its fourteen programs, the four rack levels, the accessories, the temperature and time limits, and the cooking table from its manual. The system prompt and the validator are built from that file. If you have a different oven, replace it with yours; everything else follows from it. You'll also want to check the Spanish copy in the prompts and in `public/index.html`.

## Docs

`docs/design-features.md` holds the design notes behind the timer, the recipe and the notebook.
