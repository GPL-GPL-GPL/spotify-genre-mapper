# Spotify Genre Mapper

A local, private tool that pulls **your** Spotify library — Liked Songs + every
playlist — and shows it back to you **by genre and album cover**, with sorting,
filtering, and CSV/JSON export. Built because Spotify's own genre search is bad.

Everything runs on your machine. The only network calls are directly to Spotify's
API from your browser (PKCE auth — no client secret, nothing stored on a server).

## Run it

**Double-click `launch.cmd`.** It starts a tiny local server and opens your browser.
Leave the little window open while you use the app; close it to stop.

## One-time setup (≈2 min)

The app needs a Spotify "Client ID" so it can talk to your account:

1. Go to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) → **Create app**.
2. Name: anything. **Redirect URI** (exactly): `http://127.0.0.1:8888/`
3. **APIs used:** tick **Web API**. Save.
4. Open the app's **Settings**, copy the **Client ID**, paste it into Genre Mapper's setup screen.

That's it — it remembers the Client ID and your session in the browser afterward.

## What you get

- **Cover grid** (default) and a dense **table** view — toggle anytime.
- **Top-genres bar chart** — click any genre to filter the library to it.
- **Sort** by recently added, release date, artist, popularity, genre, A→Z.
- **Search** across track / artist / album.
- **Export** the whole enriched library as **JSON** or **CSV**.

## Notes & limits

- **Genres are artist-level.** Spotify does not tag genres on individual tracks —
  only on artists. Each track inherits the union of its artists' genres. Well-known
  artists are tagged richly; some smaller artists have no genres at all (shown as
  "genre-tagged %" in the stats).
- **No audio features** (energy/tempo/danceability). Spotify deprecated those
  endpoints for new apps in late 2024, so mood-based sorting isn't available here.
- Album covers, release dates, and popularity come free with each track — no extra calls.
- Re-opening the app loads a local cache instantly; hit **↻ Refresh** to re-pull.

## Stack

Pure vanilla JS + a ~60-line Node static server. No build step, no npm install.
