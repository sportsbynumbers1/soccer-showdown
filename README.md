# Soccer Showdown

A math soccer card game. Play on one device, against the computer, or on two devices with a game code. Players can make an account to keep their wins and get on the leaderboard.

## What's in here
- `public/index.html`: the whole game
- `art.zip`: all card art (unzipped automatically when Netlify builds the site)
- `netlify/functions/api.mjs`: the small server for game codes, accounts and the leaderboard
- `netlify.toml`, `package.json`: settings Netlify reads

## Hosting
Connected to Netlify through GitHub. Every time a file in this repository changes, Netlify rebuilds the site automatically.

Player data (accounts, game codes, leaderboard) is stored in Netlify Blobs on the same Netlify site. Passwords are stored only as salted scrypt hashes.
