'use strict';

/* ------------------------------------------------------------------ *
 * Lounge TV admin: collections, picker, devices, tests, job detail, init
 * ------------------------------------------------------------------ */

/* --------------------------- Collections ------------------------- */

function posterStripHtml(preview) {
  const imgs = (preview || []).filter(Boolean).slice(0, 4);
  if (!imgs.length) return `<div class="poster-strip"><div class="strip-empty">${ic('film', 18)} No artwork yet</div></div>`;
  let out = '';
  for (let i = 0; i < 4; i++) {
    const u = safeUrl(imgs[i]);
    out += `<div class="strip-item">${u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : ic('film', 16)}</div>`;
  }
  return `<div class="poster-strip">${out}</div>`;
}
async function renderCollections() {
  $('#view').innerHTML = skeletonPage();
  try {
    const data = await adminApi('/api/admin/collections');
    APP.collections = data.collections || [];
    paintCollections();
  } catch (e) { if (e.message !== 'Signed out') renderError(e.message); }
}
function paintCollections() {
  $('#view').innerHTML = `<div class="page">
    <div class="page-head">
      <div><h1>Collections</h1><p class="page-desc">The shelves the TV shows, in order. Put live channels, movies or series together however you like; reorder them here and the remote follows.</p></div>
      <div class="page-actions"><button class="btn primary" type="button" onclick="openNewCollectionDialog()">${ic('plus', 16)} New collection</button></div>
    </div>
    ${APP.collections.length ? `<div class="collection-grid">${APP.collections.map((c, i) => `<article class="collection-card">
      ${posterStripHtml(c.preview)}
      <div class="card-body">
        <h3>${esc(c.name)}</h3>
        <div class="card-meta"><span class="pill outline">${kindLabel(c.kind)}</span><span class="sep">·</span><span>${fmtNum(c.item_count)} title${Number(c.item_count) === 1 ? '' : 's'}</span><span class="sep">·</span><span>Updated ${timeAgo(c.updated_at)}</span></div>
      </div>
      <div class="card-actions">
        <div class="row" style="gap:4px">
          <button class="btn small icon" type="button" title="Move earlier" aria-label="Move ${esc(c.name)} earlier" onclick="moveCollection(${Number(c.id)}, -1)" ${i === 0 ? 'disabled' : ''}>${ic('up', 15)}</button>
          <button class="btn small icon" type="button" title="Move later" aria-label="Move ${esc(c.name)} later" onclick="moveCollection(${Number(c.id)}, 1)" ${i === APP.collections.length - 1 ? 'disabled' : ''}>${ic('down', 15)}</button>
        </div>
        <div class="row" style="gap:5px">
          <a class="btn small" href="#/collections/${Number(c.id)}">Open</a>
          <button class="btn small icon danger" type="button" title="Delete collection" aria-label="Delete ${esc(c.name)}" onclick="deleteCollection(${Number(c.id)})">${ic('trash', 15)}</button>
        </div>
      </div>
    </article>`).join('')}</div>` : `<div class="panel">${emptyHtml('shelves', 'No shelves yet', 'Start with a Live TV collection, or a Movies shelf. You choose the title and order; only what you add here reaches the TV.', `<button class="btn primary" type="button" onclick="openNewCollectionDialog()">${ic('plus', 15)} New collection</button>`)}</div>`}
  </div>`;
}
function openNewCollectionDialog() {
  openDialog({
    title: 'New collection', sub: 'A shelf on the TV. Its type decides which library items can go in it.',
    body: `<form id="new-collection-form" class="form-grid" onsubmit="event.preventDefault(); createCollection()">
      <div class="field"><label for="nc-name">Name</label><input id="nc-name" type="text" maxlength="80" required placeholder="e.g. Granny’s favourites" autofocus></div>
      <div class="field"><label for="nc-kind">What goes on this shelf?</label><select id="nc-kind"><option value="live">Live TV channels</option><option value="movie">Movies</option><option value="series">Series</option></select><div class="hint">A channel, movie or series keeps its provider artwork and streams. Add backups later inside the shelf.</div></div>
      <div id="new-collection-error"></div>
    </form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="new-collection-form" id="new-collection-save">Create collection</button>`
  });
}
async function createCollection() {
  const name = $('#nc-name').value.trim(), kind = $('#nc-kind').value, btn = $('#new-collection-save');
  if (!name) { showFormError('#new-collection-error', 'Give this collection a name.'); return; }
  setBusy(btn, true, 'Creating…');
  try {
    await adminApi('/api/admin/collections', { method: 'POST', body: { name, kind } });
    closeDlg(); toast('Collection created.'); await handleRoute();
  } catch (e) { showFormError('#new-collection-error', e.message); setBusy(btn, false); }
}
function deleteCollection(id) {
  const c = APP.collections.find(x => Number(x.id) === Number(id));
  if (!c) return;
  confirmAction('Delete this shelf?', `“${c.name}” will disappear from the TV immediately. Titles used only on this shelf are removed; anything also on another shelf stays.`, 'Delete shelf', async () => {
    try { await adminApi(`/api/admin/collections/${id}`, { method: 'DELETE' }); toast('Collection deleted.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
async function moveCollection(id, dir) {
  const ids = APP.collections.map(c => Number(c.id));
  const i = ids.indexOf(Number(id));
  const j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try { await adminApi('/api/admin/collections/order', { method: 'POST', body: { ids } }); await handleRoute(); }
  catch (e) { toast(e.message, 'error'); }
}

async function renderCollectionDetail(id) {
  $('#view').innerHTML = skeletonPage();
  try {
    const [detail, provs] = await Promise.all([adminApi(`/api/admin/collections/${id}`), adminApi('/api/admin/providers')]);
    APP.providers = provs.providers || [];
    APP.collectionDetail = detail;
    paintCollectionDetail();
  } catch (e) { if (e.message !== 'Signed out') renderError(e.message); }
}
function sourceRowHtml(s, si, count, mediaId) {
  const sid = Number(s.id);
  const last = s.last_test;
  const lastPill = last ? `<span class="pill ${last.status === 'ok' ? 'ok' : last.status === 'slow' ? 'warn' : 'fail'}">${modeLabel(last.mode)}: ${last.status}</span><span>${timeAgo(last.tested_at)}</span>` : '<span>Not tested yet</span>';
  const label = s.is_series ? 'whole series' : (s.provider_title || s.stream_label || 'stream');
  return `<div class="source-row">
    <span class="source-num">${si + 1}</span>
    <div class="source-main">
      <div class="source-name">${esc(s.provider_name)} <span class="faint" style="font-weight:500">· ${esc(label)}</span></div>
      <div class="meta-line"><span class="pill ${s.available ? 'ok' : 'fail'}">${s.available ? 'Available' : esc(s.availability)}</span>${lastPill}</div>
    </div>
    <div class="source-actions">
      <button class="btn small icon" type="button" title="Try earlier" aria-label="Move source earlier" onclick="moveSource(${Number(mediaId)}, ${sid}, -1)" ${si === 0 ? 'disabled' : ''}>${ic('up', 14)}</button>
      <button class="btn small icon" type="button" title="Try later" aria-label="Move source later" onclick="moveSource(${Number(mediaId)}, ${sid}, 1)" ${si === count - 1 ? 'disabled' : ''}>${ic('down', 14)}</button>
      <button class="btn small" type="button" onclick="queueSourceTest(${sid}, 'quick', this)" ${s.available ? '' : 'disabled'}>Quick</button>
      <button class="btn small" type="button" onclick="queueSourceTest(${sid}, 'deep', this)" ${s.available ? '' : 'disabled'}>Deep</button>
      <button class="btn small icon danger" type="button" title="Remove source" aria-label="Remove source" onclick="removeSource(${Number(mediaId)}, ${sid})" ${count <= 1 ? 'disabled' : ''}>${ic('trash', 14)}</button>
    </div>
  </div>`;
}
function paintCollectionDetail() {
  const detail = APP.collectionDetail;
  if (!detail) return;
  const c = detail.collection, entries = detail.entries || [];
  $('#view').innerHTML = `<div class="page">
    <a class="back-link" href="#/collections">${ic('left', 15)} All collections</a>
    <div class="page-head">
      <div><h1>${esc(c.name)}</h1><p class="page-desc">Order here is the order on the TV. Each title can hold several provider sources; if one fails, playback tries the next one down. Quick and Deep checks queue on your tester PC.</p></div>
      <div class="page-actions">
        <button class="btn" type="button" onclick="openRenameCollection()">${ic('edit', 15)} Rename</button>
        <button class="btn primary" type="button" onclick="openPicker('collection', {collId:${Number(c.id)}, kind:'${c.kind}'})">${ic('plus', 16)} Add titles</button>
      </div>
    </div>
    <div class="row" style="margin-bottom:14px"><span class="pill outline">${kindLabel(c.kind)}</span><span class="small-text muted">${fmtNum(c.item_count)} title${Number(c.item_count) === 1 ? '' : 's'}</span><span class="small-text muted">· shelf ${Number(c.position) + 1} on the TV</span></div>
    ${entries.length ? `<div class="entry-list">${entries.map((e, idx) => {
      const sources = e.sources || [];
      return `<article class="entry">
        <div class="entry-head">
          ${thumbHtml(e.artwork, e.kind, 'entry-art')}
          <div class="entry-main">
            <div class="row" style="gap:6px"><h3 class="entry-title">${esc(e.title)}</h3>${e.year ? `<span class="small-text muted">${esc(e.year)}</span>` : ''}</div>
            <div class="meta-line"><span>${sources.length} source${sources.length === 1 ? '' : 's'} · plays from the top</span></div>
          </div>
          <div class="entry-actions">
            <button class="btn small icon" type="button" title="Move earlier" aria-label="Move title earlier" onclick="moveEntry(${Number(c.id)}, ${Number(e.media_id)}, -1)" ${idx === 0 ? 'disabled' : ''}>${ic('up', 15)}</button>
            <button class="btn small icon" type="button" title="Move later" aria-label="Move title later" onclick="moveEntry(${Number(c.id)}, ${Number(e.media_id)}, 1)" ${idx === entries.length - 1 ? 'disabled' : ''}>${ic('down', 15)}</button>
            <button class="btn small" type="button" onclick="openPicker('backup', {mediaId:${Number(e.media_id)}, kind:'${e.kind}'})">${ic('plus', 14)} Backup</button>
            <button class="btn small icon danger" type="button" title="Remove from shelf" aria-label="Remove ${esc(e.title)} from shelf" onclick="removeEntry(${Number(c.id)}, ${Number(e.media_id)})">${ic('trash', 15)}</button>
          </div>
        </div>
        <div class="entry-sources">${sources.map((s, si) => sourceRowHtml(s, si, sources.length, e.media_id)).join('')}</div>
      </article>`;
    }).join('')}</div>` : `<div class="panel">${emptyHtml('shelves', 'This shelf is empty', 'Add titles from your imported providers. For live TV, add one channel per source, then attach another provider’s feed as a backup on the same channel.', `<button class="btn primary" type="button" onclick="openPicker('collection', {collId:${Number(c.id)}, kind:'${c.kind}'})">${ic('plus', 15)} Add titles</button>`)}</div>`}
  </div>`;
}
function openRenameCollection() {
  const c = APP.collectionDetail.collection;
  openDialog({
    title: 'Rename collection',
    body: `<form id="rename-collection-form" class="form-grid" onsubmit="event.preventDefault(); saveRenameCollection()"><div class="field"><label for="rc-name">Name</label><input id="rc-name" type="text" maxlength="80" required value="${esc(c.name)}" autofocus></div><div id="rename-collection-error"></div></form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="rename-collection-form" id="rename-collection-save">Save name</button>`
  });
}
async function saveRenameCollection() {
  const c = APP.collectionDetail.collection, name = $('#rc-name').value.trim(), btn = $('#rename-collection-save');
  if (!name) { showFormError('#rename-collection-error', 'A name is required.'); return; }
  setBusy(btn, true, 'Saving…');
  try {
    await adminApi(`/api/admin/collections/${Number(c.id)}`, { method: 'PUT', body: { name } });
    closeDlg(); toast('Collection renamed.'); await handleRoute();
  } catch (e) { showFormError('#rename-collection-error', e.message); setBusy(btn, false); }
}
async function moveEntry(collId, mediaId, dir) {
  const entries = APP.collectionDetail.entries;
  const ids = entries.map(e => Number(e.media_id));
  const i = ids.indexOf(Number(mediaId)), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try { await adminApi(`/api/admin/collections/${collId}/order`, { method: 'POST', body: { media_ids: ids } }); await handleRoute(); }
  catch (e) { toast(e.message, 'error'); }
}
function removeEntry(collId, mediaId) {
  const entry = (APP.collectionDetail.entries || []).find(e => Number(e.media_id) === Number(mediaId));
  if (!entry) return;
  confirmAction('Remove from this shelf?', `“${entry.title}” will leave this shelf. If no other shelf uses it, its sources and saved progress are removed too.`, 'Remove title', async () => {
    try { await adminApi(`/api/admin/collections/${collId}/items/${mediaId}`, { method: 'DELETE' }); toast('Removed from shelf.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
async function moveSource(mediaId, sourceId, dir) {
  const entry = (APP.collectionDetail.entries || []).find(e => Number(e.media_id) === Number(mediaId));
  if (!entry) return;
  const ids = (entry.sources || []).map(s => Number(s.id));
  const i = ids.indexOf(Number(sourceId)), j = i + dir;
  if (i < 0 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  try { await adminApi(`/api/admin/media/${mediaId}/sources/order`, { method: 'POST', body: { source_ids: ids } }); await handleRoute(); }
  catch (e) { toast(e.message, 'error'); }
}
function removeSource(mediaId, sourceId) {
  const entry = (APP.collectionDetail.entries || []).find(e => Number(e.media_id) === Number(mediaId));
  const src = entry && (entry.sources || []).find(s => Number(s.id) === Number(sourceId));
  if (!src) return;
  confirmAction('Remove this source?', `Use “${src.provider_name}” as a source for “${entry.title}” less one. If it is the only source, the title cannot be played until another is attached.`, 'Remove source', async () => {
    try { await adminApi(`/api/admin/media/${mediaId}/sources/${sourceId}`, { method: 'DELETE' }); toast('Source removed.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
async function queueSourceTest(sourceId, mode, btn) {
  setBusy(btn, true, 'Queueing…');
  try {
    const r = await adminApi('/api/admin/tests', { method: 'POST', body: { mode, scope: 'source', media_source_id: Number(sourceId) } });
    await finishQueuedJob(r, mode);
  } catch (e) { toast(e.message, 'error'); setBusy(btn, false); }
}

/* Test a whole provider or one library title, without curating it first. */
function openProviderTestDialog(id) {
  const p = (APP.providers || []).find(x => Number(x.id) === Number(id));
  if (!p) return;
  const live = Number(p.live_count) || 0;
  const movies = Number(p.movie_count) || 0;
  const series = Number(p.series_count) || 0;
  const vod = movies + series;
  if (!live && !vod) { toast('Import this provider first, then test its streams.', 'error'); return; }
  openDialog({
    title: `Test ${p.name}`, mode: 'center', narrow: true,
    sub: 'Queues checks for your tester PC. Streams are resolved just-in-time and tested directly from that PC — the server never carries video.',
    body: `<form id="provider-test-form" class="form-grid" onsubmit="event.preventDefault(); queueProviderTest(${Number(p.id)})">
      <div class="field"><label for="pt-scope">What to test</label>
        <select id="pt-scope">
          <option value="provider_live" ${live && !vod ? 'selected' : live ? 'selected' : ''} ${live ? '' : 'disabled'}>Live channels · ${fmtNum(live)} source${live === 1 ? '' : 's'}</option>
          <option value="provider_sample" ${!live && vod ? 'selected' : ''} ${vod ? '' : 'disabled'}>Movies &amp; series · sample up to 2 titles</option>
        </select>
        <div class="hint">Live checks every active live channel in this provider. Movies &amp; series checks at most two titles: movies first, then series with loaded episodes.</div>
      </div>
      <div class="field"><label for="pt-mode">Mode</label>
        <select id="pt-mode"><option value="quick">Quick · decode 3 seconds</option><option value="deep">Deep · decode 12 seconds and flag slow starts</option></select>
      </div>
      <div id="provider-test-error"></div>
    </form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="provider-test-form" id="provider-test-go">${ic('pulse', 15)} Queue test</button>`
  });
}
async function queueProviderTest(id) {
  const btn = $('#provider-test-go');
  const scope = $('#pt-scope').value, mode = $('#pt-mode').value;
  setBusy(btn, true, 'Queueing…');
  try {
    const r = await adminApi('/api/admin/tests', { method: 'POST', body: { mode, scope, provider_id: Number(id) } });
    closeDlg();
    await finishQueuedJob(r, mode);
  } catch (e) { showFormError('#provider-test-error', e.message); setBusy(btn, false); }
}

function openLibraryTestDialog(id) {
  const it = ((APP.libData && APP.libData.items) || []).find(x => Number(x.id) === Number(id));
  if (!it) return;
  const extra = it.kind === 'series' ? ' A series tests its first episode; episodes are fetched first if needed.' : '';
  openDialog({
    title: `Test ${it.title}`, mode: 'center', narrow: true,
    sub: `${it.provider_name || 'Provider'} · ${kindLabel(it.kind)}`,
    body: `<form id="library-test-form" class="form-grid" onsubmit="event.preventDefault(); queueLibraryTest(${Number(it.id)})">
      <div class="field"><label for="lt-mode">Mode</label>
        <select id="lt-mode"><option value="quick">Quick · decode 3 seconds</option><option value="deep">Deep · decode 12 seconds and flag slow starts</option></select>
        <div class="hint">Runs on your tester PC.${extra}</div>
      </div>
      <div id="library-test-error"></div>
    </form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="library-test-form" id="library-test-go">${ic('pulse', 15)} Queue test</button>`
  });
}
async function queueLibraryTest(id) {
  const btn = $('#library-test-go');
  const mode = $('#lt-mode').value;
  setBusy(btn, true, 'Queueing…');
  try {
    const r = await adminApi('/api/admin/tests', { method: 'POST', body: { mode, scope: 'provider_item', provider_item_id: Number(id) } });
    closeDlg();
    await finishQueuedJob(r, mode);
  } catch (e) { showFormError('#library-test-error', e.message); setBusy(btn, false); }
}

/* ------------------------- Library picker ------------------------ */

function openPicker(mode, opts) {
  const kind = opts.kind;
  APP.picker = { mode, collId: Number(opts.collId || 0), mediaId: Number(opts.mediaId || 0), kind, provider_id: '', q: '', page: 1 };
  const title = mode === 'backup' ? 'Attach a backup source' : 'Add titles';
  const sub = mode === 'backup' ? `Pick another provider item of the same kind. It is tried after the sources already above it.` : `Pick from your provider catalog. This adds to “${APP.collectionDetail ? APP.collectionDetail.collection.name : 'this shelf'}”.`;
  const provOpts = `<option value="">All providers</option>` + APP.providers.map(p => `<option value="${Number(p.id)}">${esc(p.name)} (${providerKindLabel(p.kind)})</option>`).join('');
  openDialog({
    title, sub,
    body: `<form class="filter-row" onsubmit="event.preventDefault(); pickerSearch(1)" style="margin-bottom:12px">
        <div class="field grow"><label for="picker-provider">Provider</label><select id="picker-provider">${provOpts}</select></div>
        <div class="field q grow"><label for="picker-q">Search</label><input id="picker-q" type="search" placeholder="Title or category"></div>
        <button class="btn primary" type="submit">${ic('search', 15)} Search</button>
      </form><div id="picker-results"><div class="skel skel-line w60"></div><div class="skel skel-block"></div><div class="skel skel-block"></div></div>`,
    onClose: () => { APP.picker = null; if (APP.authenticated) handleRoute(); }
  });
}
async function pickerSearch(page) {
  const P = APP.picker;
  if (!P) return;
  P.provider_id = $('#picker-provider') ? $('#picker-provider').value : '';
  P.q = $('#picker-q') ? $('#picker-q').value.trim() : '';
  P.page = Math.max(1, Number(page) || 1);
  const box = $('#picker-results');
  if (box) box.innerHTML = `<div class="skel skel-line w60"></div><div class="skel skel-block"></div><div class="skel skel-block"></div>`;
  const qs = new URLSearchParams({ kind: P.kind, page: String(P.page), limit: '30' });
  if (P.provider_id) qs.set('provider_id', P.provider_id);
  if (P.q) qs.set('q', P.q);
  try {
    const data = await adminApi('/api/admin/library?' + qs.toString());
    if (!APP.picker) return;
    paintPickerResults(data);
  } catch (e) {
    if (e.message !== 'Signed out' && box) box.innerHTML = `<div class="form-error">${ic('alert', 16)}<span>${esc(e.message)}</span></div>`;
  }
}
function paintPickerResults(data) {
  const box = $('#picker-results');
  if (!box) return;
  const items = data.items || [];
  const totalPages = Math.max(1, Math.ceil((data.total || 0) / (data.limit || 30)));
  if (!items.length) { box.innerHTML = `<div class="panel">${emptyHtml('layers', 'No matching items', 'Try another provider or search term, or import the provider again if its catalog changed.')}</div>`; return; }
  const verb = APP.picker && APP.picker.mode === 'backup' ? 'Attach' : 'Add';
  box.innerHTML = `<div class="results-meta" style="padding-left:0;padding-right:0"><span><b style="color:var(--ink-2)">${fmtNum(data.total)}</b> matching item${data.total === 1 ? '' : 's'}</span><span>Page ${APP.picker ? APP.picker.page : 1} of ${totalPages}</span></div>
    <div class="list" style="border:1px solid var(--line);border-radius:12px;overflow:hidden">${items.map(it => {
      const art = it.kind === 'live' ? (it.logo || it.poster) : (it.poster || it.logo);
      const extra = it.kind === 'series' ? `${fmtNum(it.episode_count)} episodes${it.episodes_loaded ? '' : ' · fetched on attach'}` : `${fmtNum(it.stream_count)} stream${it.stream_count === 1 ? '' : 's'}`;
      return `<div class="list-row" style="padding:11px 12px">${thumbHtml(art, it.kind)}<div class="main-col"><div class="title-line">${esc(it.title)}${it.year ? ` <span class="small-text muted" style="font-weight:500">${esc(it.year)}</span>` : ''}</div><div class="meta-line">${esc(it.provider_name)}${it.category ? ` · ${esc(it.category)}` : ''} · ${extra}</div></div><div class="side-col"><button class="btn small primary" type="button" onclick="pickerAction(this, ${Number(it.id)})">${verb}</button></div></div>`;
    }).join('')}</div>
    <div class="pager" style="padding-left:0;padding-right:0"><span>${fmtNum(data.total)} total</span><div class="row" style="gap:6px"><button class="btn small" type="button" onclick="pickerSearch(${APP.picker ? APP.picker.page - 1 : 1})" ${(!APP.picker || APP.picker.page <= 1) ? 'disabled' : ''}>${ic('left', 14)} Previous</button><button class="btn small" type="button" onclick="pickerSearch(${APP.picker ? APP.picker.page + 1 : 1})" ${(!APP.picker || APP.picker.page >= totalPages) ? 'disabled' : ''}>Next</button></div></div>`;
}
async function pickerAction(btn, itemId) {
  const P = APP.picker;
  if (!P) return;
  setBusy(btn, true, P.mode === 'backup' ? 'Attaching…' : 'Adding…');
  try {
    if (P.mode === 'backup') {
      await adminApi(`/api/admin/media/${P.mediaId}/sources`, { method: 'POST', body: { provider_item_id: itemId } });
      toast('Backup source attached.');
      btn.disabled = true; btn.removeAttribute('aria-busy'); btn.textContent = 'Attached';
    } else {
      await adminApi(`/api/admin/collections/${P.collId}/items`, { method: 'POST', body: { provider_item_id: itemId } });
      toast('Added to the collection.');
      btn.disabled = true; btn.removeAttribute('aria-busy'); btn.textContent = 'Added';
    }
  } catch (e) {
    if (e.message === 'Signed out') return;
    toast(e.message, 'error'); setBusy(btn, false);
  }
}

/* ----------------------------- Devices --------------------------- */

async function renderDevices(fromPoll = false) {
  if (fromPoll) {
    if (APP.route.page !== 'devices') return;
    if (formFieldFocused() || $('#dlg').open) { schedule(() => renderDevices(true), 3500); return; }
  } else {
    $('#view').innerHTML = skeletonPage();
  }
  try {
    const data = await adminApi('/api/admin/devices');
    if (APP.route.page !== 'devices') return;
    APP.devicesData = data; APP.profiles = data.profiles || [];
    paintDevices(data);
  } catch (e) {
    if (e.message === 'Signed out') return;
    if (!fromPoll) { renderError(e.message); return; }
  }
  if (APP.route.page === 'devices' && APP.authenticated) schedule(() => renderDevices(true), 3500);
}
function paintDevices(data) {
  const devices = data.devices || [];
  const pending = devices.filter(d => d.status === 'pending');
  const approved = devices.filter(d => d.status === 'approved');
  const revoked = devices.filter(d => d.status === 'revoked');
  const online = approved.filter(d => d.online).length;
  const approvedHtml = approved.length ? `<div class="list">${approved.map(d => `<div class="list-row">
      <div class="provider-icon">${ic(d.kind === 'tv' ? 'tv' : 'devices', 20)}</div>
      <div class="main-col">
        <div class="row" style="gap:6px"><span class="title-line">${esc(d.name || 'Android device')}</span><span class="dot ${d.online ? 'on' : 'off'}" title="${d.online ? 'Online' : 'Offline'}"></span><span class="pill outline">${d.kind === 'tv' ? 'Android TV' : 'Phone'}</span></div>
        <div class="meta-line"><span>Profile: <b style="color:var(--ink-2)">${esc(d.profile_name || 'none')}</b></span><span class="sep">·</span><span>Last seen ${timeAgo(d.last_seen_at)}</span>${d.app_version ? `<span class="sep">·</span><span>app ${esc(d.app_version)}</span>` : ''}</div>
        ${d.playing_title ? `<div class="now-line"><span class="device-now">${ic('play', 13)} ${esc(d.playing_title)}</span><span class="small-text muted">${timeAgo(d.playing_at)}</span></div>` : ''}
      </div>
      <div class="side-col">
        <button class="btn small" type="button" onclick="openEditDevice(${Number(d.id)})">${ic('edit', 14)} Edit</button>
        <button class="btn small danger" type="button" onclick="revokeDevice(${Number(d.id)})">Revoke</button>
      </div>
    </div>`).join('')}</div>` : emptyHtml('devices', 'No devices paired yet', 'Open Lounge TV on the TV or phone. It shows a six-character code here for approval. Paired devices stay signed in until you revoke them.');
  const revokedHtml = revoked.length ? `<div class="subhead"><h2>Revoked</h2><span class="sub-note">No longer able to load the catalog or play</span></div><div class="panel"><div class="list">${revoked.map(d => `<div class="list-row">
      <div class="provider-icon">${ic('devices', 18)}</div>
      <div class="main-col"><div class="title-line">${esc(d.name || 'Android device')}</div><div class="meta-line">${d.kind === 'tv' ? 'Android TV' : 'Phone'} · revoked</div></div>
      <div class="side-col"><button class="btn small danger" type="button" onclick="deleteDevice(${Number(d.id)})">${ic('trash', 14)} Delete record</button></div>
    </div>`).join('')}</div></div>` : '';
  $('#view').innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Devices</h1><p class="page-desc">Pair a TV or phone with a short code. The TV gets a device token, never your portal logins. Favorites and resume progress belong to the profile you choose here.</p></div></div>
    ${pending.length ? `<div class="subhead"><h2>Waiting for approval</h2><span class="sub-note">Codes expire ten minutes after they are shown</span></div>${pendingItemsHtml(pending, 'dev')}` : ''}
    <div class="subhead"><h2>Paired devices</h2><span class="sub-note">${online} online · ${approved.length} paired</span></div>
    <div class="panel">${approvedHtml}</div>
    ${revokedHtml}
    <div class="hint-bar" style="margin-top:18px">${ic('info', 16)}<span><b>To pair:</b> open Lounge TV on the device and note the code on screen. It appears above within a few seconds. Choose its profile, then approve. The device finishes pairing on its next check — no typing on the TV remote.</span></div>
  </div>`;
}
function openEditDevice(id) {
  const d = (APP.devicesData && APP.devicesData.devices || []).find(x => Number(x.id) === Number(id));
  if (!d) return;
  openDialog({
    title: 'Edit device',
    body: `<form id="edit-device-form" class="form-grid" onsubmit="event.preventDefault(); saveDeviceEdit(${Number(id)})">
      <div class="field"><label for="dev-name">Name</label><input id="dev-name" type="text" maxlength="80" required value="${esc(d.name || '')}" autofocus></div>
      <div class="field"><label for="dev-profile">Profile</label><select id="dev-profile">${profileOptions(d.profile_id)}</select><div class="hint">Favorites and Continue Watching follow the profile. Both profiles see the same curated collections.</div></div>
      <div id="edit-device-error"></div>
    </form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="edit-device-form" id="edit-device-save">Save device</button>`
  });
}
async function saveDeviceEdit(id) {
  const name = $('#dev-name').value.trim(), profile_id = Number($('#dev-profile').value), btn = $('#edit-device-save');
  if (!name) { showFormError('#edit-device-error', 'A device name is required.'); return; }
  setBusy(btn, true, 'Saving…');
  try {
    await adminApi(`/api/admin/devices/${id}`, { method: 'PUT', body: { name, profile_id } });
    closeDlg(); toast('Device saved.'); await handleRoute();
  } catch (e) { showFormError('#edit-device-error', e.message); setBusy(btn, false); }
}
async function approveDevice(id, selectId) {
  const sel = $('#' + selectId);
  const profile_id = sel ? Number(sel.value) : 0;
  if (!profile_id) { toast('Choose a profile first.', 'error'); return; }
  try { await adminApi(`/api/admin/devices/${id}/approve`, { method: 'POST', body: { profile_id } }); toast('Device approved — it will finish pairing on its next check.'); await handleRoute(); }
  catch (e) { toast(e.message, 'error'); }
}
async function denyDevice(id) {
  try { await adminApi(`/api/admin/devices/${id}/deny`, { method: 'POST', body: {} }); toast('Pairing request denied.'); await handleRoute(); }
  catch (e) { toast(e.message, 'error'); }
}
function revokeDevice(id) {
  const d = (APP.devicesData && APP.devicesData.devices || []).find(x => Number(x.id) === Number(id));
  confirmAction('Revoke this device?', `“${d ? d.name : 'This device'}” will be signed out. The catalog and artwork it already cached stay on the device, but it can no longer resolve streams until you pair it again.`, 'Revoke device', async () => {
    try { await adminApi(`/api/admin/devices/${id}/revoke`, { method: 'POST', body: {} }); toast('Device revoked.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
function deleteDevice(id) {
  confirmAction('Delete this record?', 'The revoked device row will be removed from the admin. Playback history is kept.', 'Delete record', async () => {
    try { await adminApi(`/api/admin/devices/${id}`, { method: 'DELETE' }); toast('Device record deleted.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}

/* ------------------------- Tests & testers ----------------------- */

function testersHtml(testers) {
  if (!testers.length) return emptyHtml('terminal', 'No tester PC yet', 'Add your Windows PC as a tester, then run lounge-tester.exe there. It tests each stream from your network. Queued jobs wait until the tester is open.', `<button class="btn primary" type="button" onclick="openAddTesterDialog()">${ic('plus', 15)} Add tester</button>`);
  return testers.map(t => `<div class="tester-strip">
    <span class="dot ${t.online ? 'on' : 'off'}" title="${t.online ? 'Online' : 'Offline'}"></span>
    <div class="tester-main"><div class="row" style="gap:6px"><span class="title-line">${esc(t.name)}</span><span class="pill ${t.online ? 'ok' : 'outline'}">${t.online ? 'Online' : 'Offline'}</span></div><div class="meta-line">${t.online ? `Checked in ${timeAgo(t.last_seen_at)}` : `Last seen ${timeAgo(t.last_seen_at)}`}${t.last_info ? ` · ${esc(t.last_info)}` : ''}</div></div>
    <button class="btn small icon danger" type="button" title="Remove tester" aria-label="Remove tester ${esc(t.name)}" onclick="deleteTester(${Number(t.id)})">${ic('trash', 15)}</button>
  </div>`).join('');
}
function jobCountsHtml(job) {
  const c = job.counts || {};
  const labels = { ok: 'ok', slow: 'slow', failed: 'failed', running: 'running', pending: 'waiting' };
  const order = ['ok', 'slow', 'failed', 'running', 'pending'];
  const bits = order.filter(k => (c[k] || 0) > 0).map(k => `<span class="job-count ${k}"><b>${fmtNum(c[k])}</b> ${labels[k]}</span>`);
  return bits.join('') || '<span class="job-count">no items</span>';
}
function jobsHtml(jobs) {
  if (!jobs.length) return emptyHtml('pulse', 'No test runs yet', 'Queue a quick or deep check above. A run stays “Waiting” until the tester PC picks it up, then each stream reports its own result.');
  return `<div class="list">${jobs.map(j => `<div class="list-row no-thumb">
    <div class="main-col">
      <div class="row" style="gap:6px"><span class="title-line">Test run #${Number(j.id)}</span><span class="job-mode ${j.mode === 'deep' ? 'deep' : ''}">${modeLabel(j.mode)}</span>${statusPill(j.status)}</div>
      <div class="meta-line"><span>${esc(scopeLabel(j.scope))}</span><span class="sep">·</span><span>${j.tester_name ? `tester ${esc(j.tester_name)}` : 'no tester yet'}</span><span class="sep">·</span><span>${j.status === 'done' ? `finished ${timeAgo(j.finished_at || j.created_at)}` : `created ${timeAgo(j.created_at)}`}</span></div>
    </div>
    <div class="side-col"><div class="job-counts">${jobCountsHtml(j)}</div><a class="btn small" href="#/job/${Number(j.id)}">View</a>${j.status !== 'done' ? `<button class="btn small icon danger" type="button" title="Cancel job" aria-label="Cancel test run ${Number(j.id)}" onclick="cancelJob(${Number(j.id)})">${ic('x', 14)}</button>` : ''}</div>
  </div>`).join('')}</div>`;
}
async function renderTests() {
  $('#view').innerHTML = skeletonPage();
  await refreshTests(false);
}
function paintTests(data) {
  APP.testsData = data;
  const testers = data.testers || [], jobs = data.jobs || [];
  const online = testers.filter(t => t.online).length;
  const active = jobs.some(j => j.status !== 'done');
  $('#view').innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Tests</h1><p class="page-desc">Run checks only when you choose. Live runs test every source on your shelves. Movies and series sample up to two sources per provider. The tester PC resolves and plays each stream from your side of the network — nothing is proxied.</p></div></div>
    <div class="test-action-grid">
      <section class="test-action"><h3>${ic('tv', 17)} Live channels</h3><p>Checks every curated live source. <b>Quick</b> decodes 3 seconds; <b>Deep</b> decodes 12 seconds and flags a slow start.</p><div class="btn-row"><button class="btn primary" type="button" onclick="queueBulkTest('live_all', 'quick', this)">${ic('pulse', 15)} Quick live test</button><button class="btn dark" type="button" onclick="queueBulkTest('live_all', 'deep', this)">Deep live test</button></div></section>
      <section class="test-action"><h3>${ic('film', 17)} Movies &amp; series samples</h3><p>Picks up to two curated movies or series per provider. If those work, the provider is behaving; no need to probe every episode.</p><div class="btn-row"><button class="btn primary" type="button" onclick="queueBulkTest('vod_sample', 'quick', this)">${ic('pulse', 15)} Quick sample test</button><button class="btn dark" type="button" onclick="queueBulkTest('vod_sample', 'deep', this)">Deep sample test</button></div></section>
      <section class="test-action"><h3>${ic('routes', 17)} Providers &amp; library</h3><p>Test a whole provider from <b>Providers</b>, or one title from <b>Library</b> — even before you curate it. From a collection, use <b>Quick</b> or <b>Deep</b> on a source row.</p><div class="btn-row"><a class="btn" href="#/providers">${ic('broadcast', 15)} Providers</a><a class="btn" href="#/library">${ic('layers', 15)} Library</a><a class="btn" href="#/collections">${ic('shelves', 15)} Collections</a></div></section>
    </div>
    <div class="subhead"><h2>Tests run on your PC</h2><span class="sub-note">${online} of ${testers.length} tester${testers.length === 1 ? '' : 's'} online</span></div>
    <section class="panel">
      <div class="panel-head"><h2>Tester PCs</h2><button class="btn small" type="button" onclick="openAddTesterDialog()">${ic('plus', 14)} Add tester</button></div>
      <div id="testers-live">${testersHtml(testers)}</div>
    </section>
    <div class="subhead"><h2>Test runs</h2><span class="sub-note">${active ? 'A run is active — updates live' : 'Latest first'}</span></div>
    <section class="panel"><div id="jobs-live">${jobsHtml(jobs)}</div></section>
  </div>`;
}
async function refreshTests(isPoll) {
  if (APP.route.page !== 'tests') return;
  try {
    const data = await adminApi('/api/admin/tests/jobs?limit=25');
    if (APP.route.page !== 'tests') return;
    APP.testsData = data;
    const active = (data.jobs || []).some(j => j.status !== 'done');
    if (!isPoll) {
      paintTests(data);
    } else {
      const tl = $('#testers-live'), jl = $('#jobs-live');
      if (tl) tl.innerHTML = testersHtml(data.testers || []);
      if (jl) jl.innerHTML = jobsHtml(data.jobs || []);
    }
    schedule(() => refreshTests(true), active ? 2500 : 5000);
  } catch (e) {
    if (e.message === 'Signed out') return;
    if (!isPoll) { renderError(e.message); return; }
    schedule(() => refreshTests(true), 5000);
  }
}
async function queueBulkTest(scope, mode, btn) {
  setBusy(btn, true, 'Queueing…');
  try {
    const r = await adminApi('/api/admin/tests', { method: 'POST', body: { mode, scope } });
    await finishQueuedJob(r, mode);
  } catch (e) { toast(e.message, 'error'); setBusy(btn, false); }
}
async function finishQueuedJob(r, mode) {
  let online = null;
  try {
    const t = await adminApi('/api/admin/testers');
    online = (t.testers || []).some(x => x.online);
  } catch (e) { /* the job exists; just show the normal confirmation */ }
  if (!r || !r.job) { toast('Test queued.', 'success'); return; }
  const n = r.job.item_count || (r.items || []).length;
  const what = `${modeLabel(mode)} test #${r.job.id} queued (${n} stream${n === 1 ? '' : 's'})`;
  if (online === false) {
    toast(`${what}, but no tester PC is online. Run lounge-tester.exe on your PC to start it.`, 'error');
  } else {
    toast(`${what}.`);
  }
  navTo('job/' + r.job.id);
}
function cancelJob(id) {
  confirmAction('Cancel this test run?', 'Items that have not finished will be marked failed/canceled. Sources that already reported keep their results.', 'Cancel run', async () => {
    try { await adminApi(`/api/admin/tests/jobs/${id}/cancel`, { method: 'POST', body: {} }); toast('Test run canceled.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}
function openAddTesterDialog() {
  openDialog({
    title: 'Add a tester PC', sub: 'A tester runs manual stream checks from the same network as the TV.',
    body: `<form id="add-tester-form" class="form-grid" onsubmit="event.preventDefault(); createTester()"><div class="field"><label for="tester-name">Computer name</label><input id="tester-name" type="text" maxlength="80" required placeholder="e.g. Living-room PC" autofocus></div><div class="hint">You’ll get a one-time token and the exact PowerShell command to run on that Windows PC. ffmpeg and ffprobe must be installed and on PATH, or passed with --ffmpeg / --ffprobe.</div><div id="add-tester-error"></div></form>`,
    foot: `<button class="btn" type="button" onclick="closeDlg()">Cancel</button><button class="btn primary" type="submit" form="add-tester-form" id="add-tester-save">Create tester</button>`
  });
}
async function createTester() {
  const name = $('#tester-name').value.trim(), btn = $('#add-tester-save');
  if (!name) { showFormError('#add-tester-error', 'Give this tester PC a name.'); return; }
  setBusy(btn, true, 'Creating…');
  try {
    const data = await adminApi('/api/admin/testers', { method: 'POST', body: { name } });
    const cmd = `lounge-tester.exe --server ${location.origin} --token ${data.token}`;
    openDialog({
      title: 'Tester token created', mode: 'center',
      body: `<div class="form-note">${ic('info', 16)}<span>Copy this now — the token is shown once and only its hash is stored.</span></div>
        <p class="small-text muted" style="margin:12px 0 6px">Run this in PowerShell or Command Prompt on your Windows PC:</p>
        <div class="cmd-block" id="tester-cmd">${esc(cmd)}</div>
        <div class="row" style="margin-top:12px"><button class="btn primary" type="button" onclick="copyTesterCmd()">${ic('copy', 15)} Copy command</button><button class="btn" type="button" onclick="closeDlg()">Done</button></div>
        <p class="hint" style="margin-top:12px">Keep the tester window open while you want the PC available. Closing it is fine — queued jobs simply wait for the next time it checks in.</p>`,
      foot: `<button class="btn" type="button" onclick="closeDlg()">Close</button>`,
      onClose: () => { if (APP.authenticated) handleRoute(); }
    });
  } catch (e) { showFormError('#add-tester-error', e.message); setBusy(btn, false); }
}
function copyTesterCmd() { const el = $('#tester-cmd'); if (el) copyText(el.textContent); }
function deleteTester(id) {
  const row = (APP.testsData && APP.testsData.testers || []).find(t => Number(t.id) === Number(id));
  const name = row ? row.name : 'this tester';
  confirmAction('Remove tester PC?', `“${name}” will stop receiving test jobs. Any run it is holding is returned to the queue.`, 'Remove tester', async () => {
    try { await adminApi(`/api/admin/testers/${id}`, { method: 'DELETE' }); toast('Tester removed.'); await handleRoute(); }
    catch (e) { toast(e.message, 'error'); }
  });
}

/* --------------------------- Job detail -------------------------- */

function safeNumber(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
function metricsHtml(res) {
  const bits = [];
  const startup = safeNumber(res.startup_ms); if (startup !== null) bits.push(`startup ${Math.round(startup)} ms`);
  const decoded = safeNumber(res.decoded_seconds); const target = safeNumber(res.target_seconds);
  if (decoded !== null) bits.push(`decoded ${decoded.toFixed(1)}${target !== null ? ' / ' + target.toFixed(1) : ''} s`);
  const w = safeNumber(res.width), h = safeNumber(res.height);
  if (w && h) bits.push(`${Math.round(w)}×${Math.round(h)}${res.video_codec ? ' ' + res.video_codec : ''}`);
  if (res.has_audio) bits.push(`audio ${res.audio_codec || 'yes'}`); else if (res.video_codec) bits.push('no audio');
  const br = safeNumber(res.bitrate_kbps); if (br && br > 0) bits.push(`${Math.round(br)} kbps`);
  if (res.timed_out) bits.push('timed out');
  return bits.length ? `<div class="metrics">${bits.map(b => `<span class="metric">${esc(b)}</span>`).join('')}</div>` : '';
}
function jobItemHtml(it) {
  const res = it.result && typeof it.result === 'object' ? it.result : null;
  const err = res && res.error ? String(res.error) : '';
  const warnStyle = it.status === 'slow' ? ' style="background:var(--warn-soft);color:#6f4704"' : '';
  return `<div class="test-item">
    <div class="test-item-head"><div><div class="test-item-title">${esc(it.title || 'Untitled')}</div><div class="meta-line">${esc(it.provider_name || '')}${it.kind ? ` · ${kindLabel(it.kind)}` : ''}</div></div>${statusPill(it.status)}</div>
    ${res && (it.status === 'ok' || it.status === 'slow' || (it.status === 'failed' && !err)) ? metricsHtml(res) : ''}
    ${it.status === 'failed' && err ? `<div class="test-err">${esc(err)}</div>` : ''}
    ${it.status === 'slow' && err ? `<div class="test-err"${warnStyle}>${esc(err)}</div>` : ''}
    ${(it.status === 'pending' || it.status === 'running') ? `<div class="hint">${it.status === 'running' ? `Tester started ${timeAgo(it.started_at)} — waiting for the result.` : 'Waiting for the tester PC.'}</div>` : ''}
    ${it.tested_at ? `<div class="hint">Checked ${fmtDate(it.tested_at)}${it.started_at ? ` · started ${timeAgo(it.started_at)}` : ''}</div>` : ''}
  </div>`;
}
function jobHeaderHtml(detail) {
  const j = detail.job;
  return `<a class="back-link" href="#/tests">${ic('left', 15)} All tests</a>
    <div class="page-head"><div><h1>Test run #${Number(j.id)}</h1><p class="page-desc">${esc(scopeLabel(j.scope))} · ${modeLabel(j.mode)} mode · ${j.mode === 'deep' ? 'decodes 12 seconds and flags slow starts' : 'decodes 3 seconds for a fast check'}.</p></div>
    <div class="page-actions">${j.status !== 'done' ? `<button class="btn danger" type="button" onclick="cancelJob(${Number(j.id)})">${ic('x', 15)} Cancel run</button>` : ''}<a class="btn" href="#/tests">${ic('pulse', 15)} Tests</a></div></div>`;
}
function jobBodyHtml(detail) {
  const j = detail.job, items = detail.items || [];
  return `${j.status === 'pending' ? `<div class="form-note" style="margin-bottom:14px">${ic('info', 16)}<span>Waiting for a tester PC to pick this up. If it doesn't start, run <span class="mono">lounge-tester.exe</span> on your PC with the token from Tests.</span></div>` : ''}<section class="panel" style="margin-bottom:14px"><div class="panel-body row between" style="gap:12px">
      <div class="row" style="gap:7px">${statusPill(j.status)}<span class="job-mode ${j.mode === 'deep' ? 'deep' : ''}">${modeLabel(j.mode)}</span><span class="small-text muted">${esc(scopeLabel(j.scope))}</span></div>
      <div class="job-counts">${jobCountsHtml(j)}</div>
    </div>
    <div class="panel-foot"><span>Tester: <b style="color:var(--ink-2)">${esc(j.tester_name || (j.status === 'pending' ? 'not picked up yet' : '—'))}</b></span><span>Created ${fmtDate(j.created_at)}${j.started_at ? ` · started ${fmtDate(j.started_at)}` : ''}${j.finished_at ? ` · finished ${fmtDate(j.finished_at)}` : ''}</span></div>
  </section>
  <section class="panel">${items.length ? items.map(jobItemHtml).join('') : emptyHtml('pulse', 'No items in this run', 'Create a new test from the Tests page.')}</section>`;
}
async function renderJobDetail(id) {
  $('#view').innerHTML = skeletonPage();
  await refreshJob(id, false);
}
async function refreshJob(id, isPoll) {
  if (APP.route.page !== 'job' || Number(APP.route.id) !== Number(id)) return;
  try {
    const detail = await adminApi(`/api/admin/tests/jobs/${id}`);
    if (APP.route.page !== 'job' || Number(APP.route.id) !== Number(id)) return;
    if (!isPoll) {
      $('#view').innerHTML = `<div class="page"><div id="job-header">${jobHeaderHtml(detail)}</div><div id="job-live">${jobBodyHtml(detail)}</div></div>`;
    } else {
      const h = $('#job-header'), l = $('#job-live');
      if (h) h.innerHTML = jobHeaderHtml(detail);
      if (l) l.innerHTML = jobBodyHtml(detail);
    }
    APP.jobDetail = detail;
    if (detail.job.status !== 'done') schedule(() => refreshJob(id, true), 2500);
  } catch (e) {
    if (e.message === 'Signed out') return;
    if (!isPoll) renderError(e.message); else schedule(() => refreshJob(id, true), 4000);
  }
}

/* ------------------------------ Init ----------------------------- */

async function initAdmin() {
  try {
    const st = await adminApi('/api/admin/status', { noAuthRedirect: true });
    if (st.needs_setup) { renderSetup(); return; }
    if (st.authenticated) {
      APP.authenticated = true;
      await enterApp();
      return;
    }
    renderLogin();
  } catch (e) {
    $('#app').innerHTML = `<div class="boot"><div class="boot-mark">${ic('alert', 36)}</div><p>${esc(e.message || 'Could not reach the backend.')}</p><button class="btn primary" type="button" onclick="initAdmin()">${ic('refresh', 15)} Try again</button></div>`;
  }
}
window.addEventListener('hashchange', () => { if (APP.authenticated) handleRoute(); });
initAdmin();
