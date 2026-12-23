# Reboxed rooms

The small server behind the REQUESTS tool: one room per DJ, open while the DJ's session runs.
Visitors pick a track in the Deezer or Apple Music catalogue; only its identifier is sent, and the
server reads the exact title and artist itself. No audio goes through it.

- Try it here: `npx wrangler dev` (no account)
- Put it online: `npx wrangler login`, then `npx wrangler deploy`; write the address given in
  `roomsUrl` of the website's `app-config.json`
