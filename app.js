/* Spotify Genre Mapper — client-side PKCE app, zero dependencies.
 * Pulls Liked Songs + playlists, enriches each track with its artists'
 * genres (Spotify only tags genres at the artist level), and renders a
 * cover-forward, sortable/filterable view of your library. */

const REDIRECT_URI = 'http://127.0.0.1:8888/';
const SCOPES = 'user-library-read playlist-read-private playlist-read-collaborative';
const AUTH_ENDPOINT = 'https://accounts.spotify.com/authorize';
const TOKEN_ENDPOINT = 'https://accounts.spotify.com/api/token';
const API = 'https://api.spotify.com/v1';

const LS = {
  clientId: 'sgm_client_id',
  tokens: 'sgm_tokens',
  verifier: 'sgm_verifier',
  cache: 'sgm_cache',
};

const state = {
  clientId: localStorage.getItem(LS.clientId) || '',
  tokens: JSON.parse(localStorage.getItem(LS.tokens) || 'null'),
  tracks: [],        // normalized track records
  genreCounts: [],   // [ [genre, count], ... ] sorted desc
  filters: { genres: new Set(), search: '' },
  view: 'grid',
  sortBy: 'added_desc',
};

const $ = (sel) => document.querySelector(sel);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const show = (id) => $(id).classList.remove('hidden');
const hide = (id) => $(id).classList.add('hidden');

/* ---------------- PKCE helpers ---------------- */
function randString(len) {
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  return Array.from(arr, b => ('0' + b.toString(16)).slice(-2)).join('');
}
async function sha256(plain) {
  const data = new TextEncoder().encode(plain);
  return crypto.subtle.digest('SHA-256', data);
}
function base64url(buf) {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/* ---------------- Auth ---------------- */
async function login() {
  const verifier = randString(64);
  const challenge = base64url(await sha256(verifier));
  localStorage.setItem(LS.verifier, verifier);
  const params = new URLSearchParams({
    client_id: state.clientId,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: SCOPES,
    code_challenge_method: 'S256',
    code_challenge: challenge,
  });
  window.location = `${AUTH_ENDPOINT}?${params}`;
}

async function exchangeCode(code) {
  const verifier = localStorage.getItem(LS.verifier);
  const body = new URLSearchParams({
    client_id: state.clientId,
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    code_verifier: verifier,
  });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error('Token exchange failed: ' + (await res.text()));
  saveTokens(await res.json());
}

async function refreshToken() {
  if (!state.tokens?.refresh_token) return false;
  const body = new URLSearchParams({
    client_id: state.clientId,
    grant_type: 'refresh_token',
    refresh_token: state.tokens.refresh_token,
  });
  const res = await fetch(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) return false;
  const data = await res.json();
  if (!data.refresh_token) data.refresh_token = state.tokens.refresh_token; // Spotify may omit it
  saveTokens(data);
  return true;
}

function saveTokens(data) {
  data.expires_at = Date.now() + (data.expires_in - 60) * 1000;
  state.tokens = data;
  localStorage.setItem(LS.tokens, JSON.stringify(data));
}

function loggedIn() { return !!state.tokens?.access_token; }

/* ---------------- API with retry / refresh ---------------- */
async function api(pathOrUrl) {
  const url = pathOrUrl.startsWith('http') ? pathOrUrl : API + pathOrUrl;
  for (let attempt = 0; attempt < 6; attempt++) {
    if (state.tokens.expires_at && Date.now() > state.tokens.expires_at) {
      await refreshToken();
    }
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + state.tokens.access_token } });
    if (res.status === 401) { if (await refreshToken()) continue; throw new Error('unauthorized'); }
    if (res.status === 429) {
      const wait = (parseInt(res.headers.get('Retry-After') || '2', 10) + 1) * 1000;
      await new Promise(r => setTimeout(r, wait));
      continue;
    }
    if (!res.ok) throw new Error(`API ${res.status} on ${url}`);
    return res.json();
  }
  throw new Error('Too many retries: ' + url);
}

/* page through a Spotify paginated endpoint, calling onPage per batch */
async function paginate(firstUrl, onPage) {
  let url = firstUrl;
  while (url) {
    const data = await api(url);
    await onPage(data);
    url = data.next;
  }
}

/* ---------------- Fetch & normalize the library ---------------- */
function setProgress(pct, detail) {
  $('#progressBar').style.width = Math.min(100, Math.round(pct)) + '%';
  if (detail != null) $('#progressDetail').textContent = detail;
}

function normalizeTrack(t, source, addedAt) {
  if (!t || !t.id) return null;
  const album = t.album || {};
  const img = (album.images || []).slice(-1)[0]?.url   // smallest for grid speed
            || (album.images || [])[0]?.url || '';
  return {
    id: t.id,
    name: t.name,
    artists: (t.artists || []).map(a => ({ id: a.id, name: a.name })),
    artistNames: (t.artists || []).map(a => a.name).join(', '),
    album: album.name || '',
    cover: img,
    release: album.release_date || '',
    year: (album.release_date || '').slice(0, 4),
    popularity: t.popularity ?? 0,
    url: t.external_urls?.spotify || '',
    addedAt: addedAt || '',
    sources: new Set([source]),
    genres: [],
  };
}

async function fetchLibrary() {
  show('#progress'); hide('#setup'); hide('#dashboard');
  $('#progressTitle').textContent = 'Pulling your library…';
  const byId = new Map();

  const add = (rec) => {
    if (!rec) return;
    const ex = byId.get(rec.id);
    if (ex) { rec.sources.forEach(s => ex.sources.add(s)); }
    else byId.set(rec.id, rec);
  };

  // 1. Liked Songs
  setProgress(2, 'Liked Songs…');
  await paginate(`${API}/me/tracks?limit=50`, (data) => {
    data.items.forEach(it => add(normalizeTrack(it.track, '★ Liked Songs', it.added_at)));
    setProgress(2 + Math.min(28, (byId.size / Math.max(data.total, 1)) * 28), `Liked Songs… ${byId.size} tracks`);
  });

  // 2. Playlists
  const playlists = [];
  await paginate(`${API}/me/playlists?limit=50`, (data) => playlists.push(...data.items.filter(Boolean)));
  for (let i = 0; i < playlists.length; i++) {
    const pl = playlists[i];
    setProgress(30 + (i / playlists.length) * 40, `Playlist “${pl.name}” (${i + 1}/${playlists.length})… ${byId.size} unique tracks`);
    await paginate(`${API}/playlists/${pl.id}/tracks?limit=100&fields=next,items(added_at,track(id,name,popularity,external_urls,artists(id,name),album(name,release_date,images)))`,
      (data) => data.items.forEach(it => add(normalizeTrack(it.track, pl.name, it.added_at))));
  }

  const tracks = [...byId.values()];

  // 3. Enrich with artist genres (artist-level is the only genre Spotify exposes)
  const artistIds = [...new Set(tracks.flatMap(t => t.artists.map(a => a.id)).filter(Boolean))];
  const genreByArtist = new Map();
  for (let i = 0; i < artistIds.length; i += 50) {
    const chunk = artistIds.slice(i, i + 50);
    setProgress(70 + (i / artistIds.length) * 28, `Genres… ${i}/${artistIds.length} artists`);
    const data = await api(`${API}/artists?ids=${chunk.join(',')}`);
    (data.artists || []).forEach(a => { if (a) genreByArtist.set(a.id, a.genres || []); });
  }
  tracks.forEach(t => {
    const g = new Set();
    t.artists.forEach(a => (genreByArtist.get(a.id) || []).forEach(x => g.add(x)));
    t.genres = [...g];
  });

  setProgress(100, 'Done.');
  finishLoad(tracks);
}

function finishLoad(tracks) {
  // sets aren't JSON-serializable — flatten sources to arrays for cache/use
  tracks.forEach(t => { if (t.sources instanceof Set) t.sources = [...t.sources]; });
  state.tracks = tracks;
  computeGenres();
  saveCache();
  hide('#progress');
  renderAll();
}

function computeGenres() {
  const counts = new Map();
  state.tracks.forEach(t => t.genres.forEach(g => counts.set(g, (counts.get(g) || 0) + 1)));
  state.genreCounts = [...counts.entries()].sort((a, b) => b[1] - a[1]);
}

/* ---------------- Cache ---------------- */
function saveCache() {
  try {
    localStorage.setItem(LS.cache, JSON.stringify({ at: Date.now(), tracks: state.tracks }));
  } catch (e) { console.warn('Library too big to cache locally; use Export to keep a copy.'); }
}
function loadCache() {
  try {
    const c = JSON.parse(localStorage.getItem(LS.cache) || 'null');
    if (c?.tracks?.length) { state.tracks = c.tracks; computeGenres(); return c.at; }
  } catch (_) {}
  return null;
}

/* ---------------- Rendering ---------------- */
function renderAll() { renderActions(); renderStats(); renderGenreBars(); renderResults(); show('#dashboard'); }

function renderActions() {
  const a = $('#actions'); a.innerHTML = '';
  const refresh = el('button', '', '↻ Refresh from Spotify');
  refresh.onclick = () => fetchLibrary().catch(err => alert(err.message));
  const exJson = el('button', '', '⤓ JSON');
  exJson.onclick = exportJSON;
  const exCsv = el('button', '', '⤓ CSV');
  exCsv.onclick = exportCSV;
  a.append(refresh, exJson, exCsv);
}

function renderStats() {
  const s = $('#stats'); s.innerHTML = '';
  const years = state.tracks.map(t => +t.year).filter(Boolean);
  const liked = state.tracks.filter(t => t.sources.includes('★ Liked Songs')).length;
  const tagged = state.tracks.filter(t => t.genres.length).length;
  const cards = [
    [state.tracks.length, 'tracks'],
    [state.genreCounts.length, 'genres'],
    [liked, 'liked'],
    [years.length ? `${Math.min(...years)}–${Math.max(...years)}` : '—', 'years'],
    [`${Math.round((tagged / Math.max(state.tracks.length, 1)) * 100)}%`, 'genre-tagged'],
  ];
  cards.forEach(([n, l]) => { const c = el('div', 'stat'); c.append(el('div', 'n', String(n)), el('div', 'l', l)); s.append(c); });
}

function renderGenreBars() {
  const wrap = $('#genreBars'); wrap.innerHTML = '';
  const top = state.genreCounts.slice(0, 18);
  const max = top[0]?.[1] || 1;
  $('#genreSummary').textContent = `${state.genreCounts.length} distinct • click to filter`;
  top.forEach(([g, n]) => {
    const row = el('div', 'gbar' + (state.filters.genres.has(g) ? ' on' : ''));
    const track = el('div', 'track'); const fill = el('div', 'fill'); fill.style.width = (n / max * 100) + '%'; track.append(fill);
    row.append(el('div', 'name', g), track, el('div', 'cnt', String(n)));
    row.onclick = () => toggleGenre(g);
    wrap.append(row);
  });
}

function toggleGenre(g) {
  if (state.filters.genres.has(g)) state.filters.genres.delete(g); else state.filters.genres.add(g);
  renderGenreBars(); renderActiveFilters(); renderResults();
}

function renderActiveFilters() {
  const f = $('#activeFilters'); f.innerHTML = '';
  state.filters.genres.forEach(g => {
    const chip = el('span', 'chip', `<b>${g}</b>`);
    const x = el('span', 'x', '✕'); x.onclick = () => toggleGenre(g);
    chip.append(x); f.append(chip);
  });
}

function filteredSorted() {
  const q = state.filters.search.toLowerCase();
  let rows = state.tracks.filter(t => {
    if (state.filters.genres.size && !t.genres.some(g => state.filters.genres.has(g))) return false;
    if (q && !(`${t.name} ${t.artistNames} ${t.album}`.toLowerCase().includes(q))) return false;
    return true;
  });
  const cmp = {
    added_desc: (a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''),
    added_asc: (a, b) => (a.addedAt || '').localeCompare(b.addedAt || ''),
    date_desc: (a, b) => (b.release || '').localeCompare(a.release || ''),
    date_asc: (a, b) => (a.release || '').localeCompare(b.release || ''),
    artist: (a, b) => a.artistNames.localeCompare(b.artistNames) || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name),
    pop_desc: (a, b) => b.popularity - a.popularity,
    genre: (a, b) => (a.genres[0] || '~').localeCompare(b.genres[0] || '~'),
  }[state.sortBy];
  return rows.sort(cmp);
}

function renderResults() {
  renderActiveFilters();
  const rows = filteredSorted();
  $('#resultCount').textContent = `${rows.length} of ${state.tracks.length} tracks shown`;
  const out = $('#results'); out.innerHTML = '';
  if (state.view === 'grid') out.append(gridView(rows));
  else out.append(tableView(rows));
}

function coverNode(t, cls) {
  if (t.cover) { const d = el('div', cls); d.style.backgroundImage = `url("${t.cover}")`; return d; }
  return el('div', cls + ' ph', '♪');
}

function gridView(rows) {
  const g = el('div', 'grid');
  rows.slice(0, 600).forEach(t => {
    const card = el('div', 'card');
    const cover = coverNode(t, 'cover');
    if (t.url) { cover.style.cursor = 'pointer'; cover.title = 'Open in Spotify'; cover.onclick = () => window.open(t.url, '_blank'); }
    const meta = el('div', 'meta');
    meta.append(el('div', 'tname', escapeHtml(t.name)), el('div', 'tartist', escapeHtml(t.artistNames)));
    const trow = el('div', 'trow');
    trow.append(el('span', 'year', t.year || '—'), el('span', 'pop', t.popularity ? `★ ${t.popularity}` : ''));
    meta.append(trow);
    if (t.genres.length) {
      const gd = el('div', 'genres');
      t.genres.slice(0, 3).forEach(gg => { const tag = el('span', 'gtag', escapeHtml(gg)); tag.onclick = () => toggleGenre(gg); gd.append(tag); });
      meta.append(gd);
    }
    card.append(cover, meta); g.append(card);
  });
  return g;
}

function tableView(rows) {
  const table = el('table');
  table.innerHTML = '<thead><tr><th></th><th>Track</th><th>Artist</th><th>Album</th><th>Year</th><th>Genres</th><th>Pop</th></tr></thead>';
  const tb = el('tbody');
  rows.slice(0, 1500).forEach(t => {
    const tr = el('tr');
    const tdCover = el('td'); tdCover.append(coverNode(t, 'tcover'));
    const genres = el('td', 't-genres', escapeHtml(t.genres.slice(0, 4).join(', ')));
    tr.append(
      tdCover,
      el('td', '', `<a href="${t.url}" target="_blank" rel="noopener">${escapeHtml(t.name)}</a>`),
      el('td', '', escapeHtml(t.artistNames)),
      el('td', '', escapeHtml(t.album)),
      el('td', '', t.year || '—'),
      genres,
      el('td', '', String(t.popularity || '')),
    );
    tb.append(tr);
  });
  table.append(tb);
  return table;
}

function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

/* ---------------- Export ---------------- */
function download(name, content, type) {
  const blob = new Blob([content], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  URL.revokeObjectURL(a.href);
}
function exportJSON() { download('spotify-library.json', JSON.stringify(state.tracks, null, 2), 'application/json'); }
function exportCSV() {
  const cols = ['name', 'artistNames', 'album', 'year', 'release', 'popularity', 'genres', 'sources', 'addedAt', 'url'];
  const esc = v => `"${String(Array.isArray(v) ? v.join('; ') : v ?? '').replace(/"/g, '""')}"`;
  const lines = [cols.join(',')];
  state.tracks.forEach(t => lines.push(cols.map(c => esc(t[c])).join(',')));
  download('spotify-library.csv', lines.join('\n'), 'text/csv');
}

/* ---------------- Wiring ---------------- */
function initSetupUI() {
  $('#redirectUri').textContent = REDIRECT_URI;
  $('#clientIdInput').value = state.clientId;
  $('#saveClientId').onclick = () => {
    const id = $('#clientIdInput').value.trim();
    if (!/^[a-f0-9]{32}$/i.test(id)) { if (!confirm('That doesn\'t look like a typical Client ID. Use it anyway?')) return; }
    state.clientId = id; localStorage.setItem(LS.clientId, id); login();
  };
  document.querySelectorAll('[data-copy]').forEach(btn => {
    btn.onclick = () => { navigator.clipboard.writeText($('#' + btn.dataset.copy).textContent); btn.textContent = 'copied'; setTimeout(() => btn.textContent = 'copy', 1200); };
  });
}

function wireControls() {
  $('#search').oninput = (e) => { state.filters.search = e.target.value; renderResults(); };
  $('#sortBy').onchange = (e) => { state.sortBy = e.target.value; renderResults(); };
  document.querySelectorAll('.viewtoggle button').forEach(b => {
    b.onclick = () => {
      document.querySelectorAll('.viewtoggle button').forEach(x => x.classList.remove('active'));
      b.classList.add('active'); state.view = b.dataset.view; renderResults();
    };
  });
}

async function main() {
  initSetupUI();
  wireControls();

  const params = new URLSearchParams(window.location.search);
  if (params.get('error')) { alert('Spotify authorization was denied: ' + params.get('error')); }

  if (params.get('code')) {
    try {
      $('#footStatus').textContent = 'Completing sign-in…';
      await exchangeCode(params.get('code'));
      window.history.replaceState({}, '', REDIRECT_URI); // clean ?code from URL
    } catch (e) { alert(e.message); }
  }

  if (loggedIn()) {
    const cachedAt = loadCache();
    if (cachedAt) {
      renderAll();
      $('#footStatus').textContent = `Loaded ${state.tracks.length} cached tracks (synced ${new Date(cachedAt).toLocaleString()}). Hit Refresh to re-pull.`;
    } else {
      fetchLibrary().catch(err => alert(err.message));
    }
  } else if (state.clientId) {
    // Have a client id but no token — kick straight to Spotify.
    login();
  } else {
    show('#setup');
  }
}

main();
