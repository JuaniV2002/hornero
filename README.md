<p align="center">
  <img src="public/icon-180.png" alt="" width="96" height="96">
</p>

<h1 align="center">Hornero</h1>

My wife and I got an oven with fourteen programs and a manual we never read. Now we type a dish into this app and it tells us the program, rack, temperature and time for our oven.

It also keeps the recipe, runs a timer that pings both our phones, and saves what we've cooked with notes for next time. The UI is in Spanish.

It looks like an iOS 6 app, skeuomorphic on purpose. The header and tab bar are stitched leather. What we write goes on a yellow ruled notepad, with our notes in handwriting. What the oven needs to know comes on white index cards.

## How it works

An iPhone web app on Cloudflare Workers. Claude writes the plan from the oven's manual (`src/oven.js`), and a validator rejects any setting the oven doesn't have. The cooking history lives in D1. A Durable Object runs the shared timer and sends Web Push.

## Run it

```sh
npm install
npx wrangler d1 create hornero          # put the database_id in wrangler.jsonc
npx wrangler d1 migrations apply hornero --remote
npx wrangler secret put HORNERO_CODE    # access code for the app
npx wrangler secret put ANTHROPIC_API_KEY
node scripts/vapid.mjs                  # push keys
npx wrangler deploy
```

Tests: `npm test`. If you have a different oven, swap out `src/oven.js`.
