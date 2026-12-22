// Run with Node 22+ against Vite and Chrome started with --remote-debugging-port=9331.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import JSZip from 'jszip';

const debuggerUrl = process.env.CHROME_DEBUG_URL ?? 'http://127.0.0.1:9331';
const appUrl = process.env.DIGITASI_TEST_URL ?? 'http://127.0.0.1:5173';
const traceDir = process.env.DIGITASI_TRACE_DIR;
const tab = await fetch(`${debuggerUrl}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
const socket = new WebSocket(tab.webSocketDebuggerUrl);
const pending = new Map();
const downloadDir = await mkdtemp(join(tmpdir(), 'parcel-browser-'));
let sequence = 0;
let dialogAction;
const dialogs = [];
const traces = [];
socket.onmessage = ({ data }) => {
  const { id, result, error, method, params } = JSON.parse(data);
  if (id) {
    const request = pending.get(id);
    pending.delete(id);
    if (error) request.reject(new Error(error.message));
    else request.resolve(result);
  }
  if (method === 'Page.javascriptDialogOpening') {
    const action = dialogAction;
    dialogAction = undefined;
    dialogs.push(params.message);
    void send('Page.handleJavaScriptDialog', { accept: action === 'accept' });
  }
  if (method === 'Runtime.consoleAPICalled') {
    const [tag, data] = params.args.map(({ value }) => value);
    if (typeof tag === 'string' && tag.startsWith('[digitasi:')) traces.push({ tag, data: JSON.parse(data) });
  }
};
await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(fn, ...args) {
  const response = await send('Runtime.evaluate', {
    expression: `(${fn})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true,
  });
  if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text);
  return response.result.value;
}

async function until(fn, message) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const value = await fn();
    if (value) return value;
    await delay(100);
  }
  const state = await evaluate(() => ({ status: document.querySelector('[role=status]')?.textContent,
    error: document.querySelector('[role=alert]')?.textContent, requests: window.photoRequests?.slice(-2) }));
  throw new Error(`${message}: ${JSON.stringify(state)}`);
}

const button = (text) => evaluate((label) => {
  const target = [...document.querySelectorAll('button')].find((element) => element.textContent.trim().startsWith(label));
  if (!target || target.disabled) throw new Error(`Unavailable button: ${label}`);
  target.click();
}, text);
const change = (selector, value) => evaluate((selector, value) => {
  const input = document.querySelector(selector);
  const prototype = input.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, 'value').set.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}, selector, value);
const polygons = () => evaluate(() => [...document.querySelectorAll('.stage-svg polygon')].map((element) => ({
  id: element.dataset.parcel, text: element.getAttribute('points'), size: element.points.numberOfItems,
})));
const table = () => evaluate(() => Object.fromEntries([...document.querySelectorAll('section.card > .table-wrap > .data-table tbody tr')].map((row) => {
  const [id, estimated, official, , lock] = [...row.cells].map((cell) => cell.textContent.trim());
  return [id, { estimated: Number(estimated.replaceAll('.', '').replace(',', '.')), official, lock }];
})));
const activeSelect = '.editor-controls-stack select';
function geometryArea(ring) {
  const [x, y] = ring[0];
  return Math.abs(ring.slice(1, -1).reduce((sum, [ax, ay], i) => {
    const [bx, by] = ring[i + 2];
    return sum + (ax - x) * (by - y) - (ay - y) * (bx - x);
  }, 0)) / 2;
}

async function saveCalibrationSnapshot(label, referenceArea, referenceId = 'K1', since = 0) {
  if (!traceDir) return;
  const { data } = await until(() => traces.slice(since).findLast(({ tag, data }) => tag === '[digitasi:calibration]' &&
    data.referenceId === referenceId && data.referenceAreaM2 === referenceArea), 'waiting for runtime calibration trace');
  const displayed = await table();
  assert.equal(data.function, 'measure');
  assert.equal(data.model, 'joint-network');
  assert.equal(data.coordinateSource, 'editor-original-image-px');
  for (const parcel of data.parcels) {
    assert.equal(displayed[parcel.id].estimated, Number(parcel.displayedArea.replaceAll('.', '').replace(',', '.')));
  }
  await writeFile(join(traceDir, `${label}.json`), JSON.stringify(data, null, 2));
  return data;
}

// Quantify predictions separately from UI behavior. Use the unrounded runtime
// area when tracing; never enter the target's area in the calibration form.
async function reportPrediction(label, id, truth, referenceArea, since) {
  const snapshot = await saveCalibrationSnapshot(label, referenceArea, 'K1', since);
  const row = (await table())[id];
  assert.equal(row.official, '—');
  const predicted = snapshot ? snapshot.parcels.find((p) => p.id === id).calculatedAreaM2 : row.estimated;
  const error = Math.abs(predicted - truth);
  console.log('Chrome prediction:', JSON.stringify({ label, id, truth, predicted, error, within01: error <= 0.1, within001: error <= 0.01 }));
  return error;
}

const move = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...extra });
const setMode = (name) => evaluate((name) => {
  const mode = [...document.querySelectorAll('.radio-stack label')].find((label) => label.textContent.trim() === name);
  mode.querySelector('input').click();
}, name);

async function parcelClick(id) {
  const [x, y] = await evaluate((id) => {
    const label = [...document.querySelectorAll('.editor-parcel-label')].find((label) => label.textContent === `K${id}`);
    label.closest('.editor-canvas-card').scrollIntoView({ block: 'center' });
    const point = new DOMPoint(label.x.baseVal.getItem(0).value, label.y.baseVal.getItem(0).value);
    const { x, y } = point.matrixTransform(label.getScreenCTM());
    return [x, y];
  }, id);
  await move('mousePressed', x, y, { button: 'left', clickCount: 1 });
  await move('mouseReleased', x, y, { button: 'left', clickCount: 1 });
}

async function imageClick(x, y) {
  const [clientX, clientY] = await evaluate((x, y) => {
    const svg = document.querySelector('.stage-svg');
    svg.closest('.editor-canvas-card').scrollIntoView({ block: 'center' });
    const point = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM());
    return [point.x, point.y];
  }, x, y);
  await move('mousePressed', clientX, clientY, { button: 'left', clickCount: 1 });
  await move('mouseReleased', clientX, clientY, { button: 'left', clickCount: 1 });
}

async function drawRectangle(x, y, width, height) {
  await button('Klik Titik Manual');
  await imageClick(x, y);
  await imageClick(x + width, y);
  await imageClick(x + width, y + height);
  await imageClick(x, y + height);
  await button('Selesai Gambar');
}
async function vertexClick(index) {
  const [x, y] = await evaluate((index) => {
    const active = document.querySelector('.stage-svg polygon:not(.editor-parcel)');
    active.closest('.editor-canvas-card').scrollIntoView({ block: 'center' });
    const { x, y } = active.points.getItem(index).matrixTransform(active.getScreenCTM());
    return [x, y];
  }, index);
  await move('mousePressed', x, y, { button: 'right', clickCount: 1 });
  await move('mouseReleased', x, y, { button: 'right', clickCount: 1 });
}

async function choosePhoto(faint, shared = false, scale = 1) {
  await evaluate(async (faint, shared, scale) => {
    const canvas = document.createElement('canvas');
    canvas.width = 600 * scale; canvas.height = 380 * scale;
    const context = canvas.getContext('2d');
    context.scale(scale, scale);
    context.fillStyle = faint ? '#e6e6e6' : '#fafafa';
    context.fillRect(0, 0, 600, 380);
    context.strokeStyle = faint ? '#dedede' : '#242424';
    context.lineWidth = 3;
    if (shared) {
      context.strokeStyle = '#dfcc65';
      context.lineWidth = 5;
      context.strokeRect(90.25, 65.75, 188, 140);
      context.beginPath(); context.moveTo(190.25, 65.75); context.lineTo(190.25, 205.75); context.stroke();
      context.strokeStyle = '#242424';
      context.lineWidth = 3;
    } else {
      context.strokeRect(50.5, 52.5, 120, 100);
      context.strokeRect(224.5, 52.5, 121, 90);
    }
    context.beginPath();
    context.moveTo(417.5, 56.5); context.lineTo(535.5, 72.5); context.lineTo(444.5, 173.5); context.closePath();
    context.stroke();
    context.font = '49px Arial';
    context.strokeText('80', 145, 290);
    context.beginPath();
    context.moveTo(400, 243); context.lineTo(530, 243); context.lineTo(530, 328); context.lineTo(420, 328);
    context.stroke();
    const name = shared ? 'peta-bersebelahan.png' : faint ? 'peta-pudar.png' : 'peta-jelas.png';
    const file = new File([await new Promise((resolve) => canvas.toBlob(resolve))], name, { type: 'image/png' });
    window.originalPhoto = await file.arrayBuffer();
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('input[type=file]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, faint, shared, scale);
}

async function checkUpload(faint, shared = false) {
  await until(() => evaluate(() => document.querySelector('.stage-img')?.naturalWidth), 'loading editor raster');
  assert.equal(await evaluate(() => /Convert Foto|Memproses foto|Mendeteksi bidang…|Reset Pengaturan/i.test(document.body.innerText)), false);
  assert.equal(await evaluate(() => [...document.querySelectorAll('.stage-svg text')].some((node) => node.textContent === '?')), false);
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 4, 4]);
  assert.deepEqual(Object.keys(await table()), ['K1', 'K2', 'K3']);
  assert.ok(Object.values(await table()).every(({ estimated }) => estimated > 0));
  if (!shared) assert.equal(await evaluate(async () => {
    const uploaded = new Uint8Array(window.originalPhoto);
    const displayed = new Uint8Array(await fetch(document.querySelector('.stage-img').src).then((response) => response.arrayBuffer()));
    return uploaded.length === displayed.length && uploaded.every((value, i) => displayed[i] === value);
  }), !faint);
}

async function upload(faint) {
  await choosePhoto(faint);
  await checkUpload(faint);
}

async function checkAdaptivePick() {
  await evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 480; canvas.height = 360;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#e6e6e6';
    ctx.fillRect(0, 0, 480, 360);
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#686868';
    ctx.strokeRect(45.5, 52.5, 129, 230);
    ctx.strokeStyle = '#e0e0e0';
    ctx.beginPath();
    ctx.moveTo(175, 52.5); ctx.lineTo(261, 52.5);
    ctx.moveTo(269, 52.5); ctx.lineTo(371.5, 52.5); ctx.lineTo(413.5, 117.5);
    ctx.lineTo(358.5, 158.5); ctx.lineTo(408.5, 207.5); ctx.lineTo(380.5, 282.5); ctx.lineTo(175, 282.5);
    ctx.stroke();
    const transfer = new DataTransfer();
    transfer.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve))], 'batas-adaptif.png', { type: 'image/png' }));
    const input = document.querySelector('input[type=file]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await until(async () => await evaluate(() => document.querySelector('.stage-svg')?.viewBox.baseVal.width === 480) &&
    Object.keys(await table()).join() === 'K1', 'loading the adaptive pick fixture');
  await button('Kalibrasi & CRS');
  await change('#official-area', '1252');
  await button('Simpan Luas K1');
  await button('Digitasi Otomatis');
  const before = (await polygons())[0];
  const calibration = (await table()).K1;
  await button('Pilih Bidang');
  const since = traces.length;
  await imageClick(286.5, 140.5);
  await until(async () => Object.keys(await table()).join() === 'K1,K2', 'recovering the adjacent parcel with one click');
  const after = await polygons();
  assert.deepEqual(after.find(({ id }) => id === '1'), before);
  assert.deepEqual((await table()).K1, calibration);
  assert.equal(after.find(({ id }) => id === '2').size, 7);
  const truth = 1252 * 49582.5 / (129 * 230);
  const pickError = await reportPrediction('one-click-concave', 'K2', truth, 1252, since);
  assert.ok(pickError <= 0.1, `Recovered concave parcel error: ${pickError} m²`);
  if (traceDir) {
    const pick = traces.findLast(({ tag, data }) => tag === '[digitasi:detector]' && data.mode === 'pick')?.data;
    assert.ok(pick?.attempts?.at(-1).accepted);
    assert.ok(pick.attempts.length > 1);
  }
  console.log('Chrome adaptive one-click recovery passed: adjacent K2, fixed calibration, seven corners.');
}

try {
  await send('Page.enable');
  let pageUrl = appUrl;
  if (traceDir) {
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Network.setCacheDisabled', { cacheDisabled: true });
    const url = new URL(appUrl);
    url.searchParams.set('digitasiTrace', '1');
    pageUrl = url.href;
  }
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${() => {
    window.photoRequests = [];
    window.Worker = class extends Worker {
      postMessage(message) {
        if (!this.name && message.type === 'load') this.name = message.file.name;
        if (this.name) window.photoRequests.push([this.name, message.type]);
        if (window.failPhotoOnce && message.type === 'load') {
          window.failPhotoOnce = false;
          queueMicrotask(() => this.onmessage({ data: { id: message.id, error: 'Kegagalan uji decoding.' } }));
          return;
        }
        if (this.name === window.holdDetection && message.type === 'detect') {
          window.heldWorker = this;
          return;
        }
        super.postMessage(message);
      }
      terminate() {
        if (this === window.heldWorker) window.heldWorkerTerminated = true;
        super.terminate();
      }
    };
  }})()` });
  await send('Page.navigate', { url: pageUrl });
  await until(() => evaluate(() => document.querySelector('input[type=file]') !== null), 'starting app');
  await evaluate(() => { window.holdDetection = 'peta-jelas.png'; });
  await choosePhoto(false);
  await until(() => evaluate(() => !!window.heldWorker && document.querySelector('[role=status]')?.textContent === 'Mendeteksi bidang…'), 'waiting during first detection');
  assert.equal(await evaluate(() => document.querySelector('input[type=file]').disabled), false);
  await upload(true);
  assert.equal(await evaluate(() => window.heldWorkerTerminated), true);
  assert.deepEqual(await evaluate(() => window.photoRequests), [
    ['peta-jelas.png', 'load'], ['peta-jelas.png', 'detect'], ['peta-pudar.png', 'load'], ['peta-pudar.png', 'detect'],
  ]);

  await evaluate(() => { window.failPhotoOnce = true; window.holdDetection = null; });
  await choosePhoto(true);
  await until(() => evaluate(() => document.querySelector('[role=alert]')?.textContent?.includes('peta-pudar.png')), 'showing upload error');
  assert.equal(await evaluate(() => !!document.querySelector('[role=status], .stage-img')), false);
  await button('Coba Lagi');
  await checkUpload(true);
  assert.deepEqual(await evaluate(() => window.photoRequests.slice(-3)), [
    ['peta-pudar.png', 'load'], ['peta-pudar.png', 'load'], ['peta-pudar.png', 'detect'],
  ]);

  await setMode('Hapus bidang');
  await parcelClick(3);
  assert.deepEqual(Object.keys(await table()), ['K1', 'K2']);
  assert.equal(await evaluate((selector) => document.querySelector(selector).value, activeSelect), '1');
  assert.equal(dialogs.length, 0);
  await button('Undo');
  await setMode('Geser vertex / sisi');

  await vertexClick(0);
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 3, 4]);
  await vertexClick(0);
  assert.equal((await polygons()).length, 2);
  await button('Undo');
  assert.equal((await polygons()).length, 3);
  await button('Undo');
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 4, 4]);
  await setMode('Pilih bidang');
  await parcelClick(3);
  assert.equal(await evaluate((selector) => document.querySelector(selector).value, activeSelect), '3');
  await button('Hapus Bidang');
  assert.deepEqual(Object.keys(await table()), ['K1', 'K2']);
  assert.equal(dialogs.length, 0);
  await button('Kalibrasi & CRS');
  assert.deepEqual(Object.keys(await table()), ['K1', 'K2']);

  await change('#official-area', '1200');
  await button('Simpan Luas K1');
  const unlocked = await table();
  assert.ok(Math.abs(unlocked.K2.estimated - 1089) < 5);
  await button('Digitasi Otomatis');
  await setMode('Hapus bidang');
  dialogAction = 'dismiss';
  await parcelClick(1);
  assert.match(dialogs.at(-1), /K1 adalah acuan kalibrasi/);
  assert.doesNotMatch(dialogs.at(-1), /terkunci/);
  assert.deepEqual(await table(), unlocked);
  await button('Kalibrasi & CRS');
  await change('#calibration-parcel', '2');
  await change('#official-area', '1095.1234');
  await button('Simpan Luas K2');
  assert.equal((await table()).K2.estimated, unlocked.K2.estimated, 'saving secondary area must not recalibrate an unlocked map');
  const comparison = await table();
  await button('Jadikan K2 acuan skala');
  assert.equal((await table()).K2.estimated,1095.1234);
  assert.notEqual((await table()).K1.estimated,1200);
  await button('Lepas acuan skala');
  assert.match(await evaluate(()=>document.querySelector('.scale-readout').textContent),/belum dikalibrasi/);
  await button('Undo'); await button('Undo');
  assert.deepEqual(await table(),comparison);
  const toggleLock = () => evaluate(() => document.querySelector('form .radio-option input').click());
  await change('#calibration-parcel', '1');
  await toggleLock(); await button('Simpan Luas K1');
  await change('#calibration-parcel', '2');
  await toggleLock(); await button('Simpan Luas K2');
  const locked = await table();
  assert.match(locked.K1.lock, /Terkunci/);
  assert.match(locked.K2.lock, /Terkunci/);
  assert.equal(locked.K1.estimated, 1200);
  assert.equal(locked.K1.official, '1.200');
  assert.equal(locked.K2.estimated, 1095.1234);
  await button('Undo');
  assert.deepEqual((await table()).K2.estimated, unlocked.K2.estimated);
  await button('Redo');
  assert.deepEqual(await table(), locked);

  await button('Digitasi Otomatis');
  const before = await polygons();
  const cameraStyle = () => evaluate(() => document.querySelector('.svg-stage').style.cssText);
  const initialCamera = await cameraStyle();
  const [x, y] = await evaluate(() => {
    const viewport = document.querySelector('.editor-viewport');
    viewport.scrollIntoView({ block: 'center' });
    const box = viewport.getBoundingClientRect();
    return [box.left + box.width / 2, box.top + box.height / 2];
  });
  await move('mouseWheel', x, y, { deltaX: 0, deltaY: -180 });
  const zoomed = await until(async () => {
    const style = await cameraStyle();
    return style !== initialCamera && style;
  }, 'zooming polygon editor');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space' });
  await move('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
  await move('mouseMoved', x + 35, y + 25, { button: 'left', buttons: 1 });
  await until(async () => (await cameraStyle()) !== zoomed, 'panning polygon editor');
  await move('mouseReleased', x + 35, y + 25, { button: 'left', clickCount: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space' });
  const viewportWidth = () => evaluate(() => document.querySelector('.editor-viewport').getBoundingClientRect().width);
  const oldWidth = await viewportWidth();
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 850, deviceScaleFactor: 1, mobile: false });
  await until(async () => (await viewportWidth()) !== oldWidth, 'resizing polygon editor');
  assert.deepEqual(await polygons(), before);
  await button('Kalibrasi & CRS');
  assert.deepEqual(await table(), locked);
  await button('Digitasi Otomatis');
  await change(activeSelect, '1');
  dialogAction = 'dismiss';
  await button('Hapus Bidang');
  assert.match(dialogs.at(-1), /Luas K1 terkunci/);
  assert.equal((await polygons()).length, 2);
  dialogAction = 'accept';
  await button('Hapus Bidang');
  assert.equal(await evaluate(() => document.body.innerText.includes('Acuan kalibrasi dihapus')), true);
  await button('Kalibrasi & CRS');
  assert.deepEqual(await table(), { K2: locked.K2 });
  assert.equal(await evaluate(() => !![...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Tetapkan K2 sebagai acuan')), true);
  await button('Digitasi Otomatis');
  await button('Undo');
  assert.equal((await polygons()).length, 2);
  await button('Redo');
  assert.equal((await polygons()).length, 1);

  await button('Export Data');
  await change('#export-format', 'geojson');
  await button('Unduh pilihan');
  async function readExport(suffix, stem = 'hasil_digitasi') {
    const output = join(downloadDir, `${stem}${suffix}`);
    await until(async () => {
      const failure = await evaluate(() => document.querySelector('.error-banner')?.textContent);
      if (failure) throw new Error(failure);
      return stat(output).catch(() => null);
    }, `downloading ${suffix}`);
    return readFile(output);
  }
  const { features } = JSON.parse(await readExport('.geojson'));
  assert.equal(features.length, 1);
  assert.equal(features[0].properties.id, 'K2');
  assert.equal(features[0].properties.luas_resmi_m2, 1095.1234);
  assert.ok(Math.abs(features[0].properties.luas_m2 - 1095.1234) < 1e-7);
  assert.equal(features[0].properties.geo_status, 'local');
  assert.equal(features[0].properties.metode, 'rekonstruksi');
  assert.equal(features[0].properties.crs, 'LOCAL_M');
  assert.ok(Math.abs(geometryArea(features[0].geometry.coordinates[0]) - features[0].properties.luas_m2) < 1e-6);
  await change('#export-format', 'dxf');
  await button('Unduh pilihan');
  const dxf = (await readExport('.dxf')).toString('utf8');
  assert.match(dxf, /PARCEL_K2/);
  assert.doesNotMatch(dxf, /PARCEL_K1|PARCEL_K3/);
  assert.match(dxf, /luas_resmi_m2: 1095\.1234/);
  await change('#export-format', 'shapefile');
  await button('Unduh pilihan');
  const archive = await JSZip.loadAsync(await readExport('_shp.zip'));
  const [tableFile] = archive.file(/\.dbf$/i);
  const dbf = await tableFile.async('nodebuffer');
  assert.equal(dbf.readUInt32LE(4), 1);
  const firstRecord = dbf.subarray(dbf.readUInt16LE(8)).toString('ascii');
  assert.match(firstRecord, /K2/);
  assert.doesNotMatch(firstRecord, /K1|K3/);
  if (process.env.DIGITASI_TEST_BACKEND) {
    await change('#export-format', 'geopackage');
    await button('Unduh pilihan');
    assert.equal((await readExport('.gpkg')).subarray(0, 15).toString(), 'SQLite format 3');
    const { DatabaseSync } = await import('node:sqlite');
    const geopackage = new DatabaseSync(join(downloadDir, 'hasil_digitasi.gpkg'), { readOnly: true });
    try {
      const { table_name } = geopackage.prepare("SELECT table_name FROM gpkg_contents WHERE data_type = 'features'").get();
      const parcels = geopackage.prepare(`SELECT id, luas_m2, geo_status FROM "${table_name.replaceAll('"', '""')}"`).all();
      assert.deepEqual(parcels.map(({ id }) => id), ['K2']);
      assert.equal(parcels[0].geo_status, 'local');
      assert.ok(Math.abs(parcels[0].luas_m2 - features[0].properties.luas_m2) < 1e-9);
    } finally {
      geopackage.close();
    }
  }
  await button('Kalibrasi & CRS');
  await button('Tetapkan K2 sebagai acuan');
  assert.equal((await table()).K2.estimated, 1095.1234);
  assert.equal(await evaluate(() => document.querySelector('.scale-readout').textContent.includes('Acuan K2')), true);
  await button('Digitasi Otomatis');
  await upload(false);
  await button('Kalibrasi & CRS');
  const beforeSmall = traces.length;
  await change('#official-area', '1200');
  await toggleLock(); await button('Simpan Luas K1');
  const triangleRatio = (118 * 117 - 16 * 27) / (2 * 120 * 100);
  await reportPrediction('small-triangle', 'K3', 1200 * triangleRatio, 1200, beforeSmall);
  await change('#calibration-parcel', '3');
  await change('#official-area', '600');
  await toggleLock(); await button('Simpan Luas K3');
  const finalAreas = await table();
  assert.equal(finalAreas.K1.official, '1.200');
  assert.match(finalAreas.K1.lock, /Terkunci/);
  assert.match(finalAreas.K3.lock, /Terkunci/);
  await button('Digitasi Otomatis');
  await change(activeSelect, '3');
  const priorEdit = await polygons();
  const [vx, vy] = await evaluate(() => {
    const ring = document.querySelector('.stage-svg polygon:not(.editor-parcel)');
    ring.closest('.editor-canvas-card').scrollIntoView({ block: 'center' });
    const { x, y } = ring.points.getItem(0).matrixTransform(ring.getScreenCTM());
    return [x, y];
  });
  await move('mousePressed', vx, vy, { button: 'left', buttons: 1, clickCount: 1 });
  await move('mouseMoved', vx + 10, vy + 12, { button: 'left', buttons: 1 });
  await move('mouseReleased', vx + 10, vy + 12, { button: 'left', clickCount: 1 });
  await until(async () => (await polygons()).at(-1).text !== priorEdit.at(-1).text, 'dragging a vertex');
  await button('Kalibrasi & CRS');
  const edited = await table();
  assert.deepEqual(edited.K1, finalAreas.K1);
  assert.deepEqual(edited.K2, finalAreas.K2);
  assert.equal(edited.K3.official, finalAreas.K3.official);
  assert.equal(edited.K3.estimated, 600, 'lock survives an explicit image vertex drag');
  await button('Digitasi Otomatis');
  await button('Undo');
  assert.deepEqual(await polygons(), priorEdit);
  dialogAction = 'accept';
  await vertexClick(0);
  assert.match(dialogs.at(-1), /Luas K3 terkunci/);
  assert.equal((await polygons()).length, 2);
  await button('Undo');
  await button('Kalibrasi & CRS');
  assert.deepEqual(await table(), finalAreas);
  console.log(`Chrome workflow passed. K2: ${unlocked.K2.estimated} m²; GeoJSON: ${features[0].properties.luas_m2} m².`);

  await button('Digitasi Otomatis');
  await choosePhoto(false, true);
  await checkUpload(false, true);
  const original = Object.fromEntries((await polygons()).map(({ id, text }) => [id, text]));
  const shared = (rings) => rings['1'].split(' ').filter((point) => rings['2'].split(' ').includes(point));
  const sharedPoints = shared(original);
  assert.equal(sharedPoints.length, 2, JSON.stringify(original));
  const sharedAreas = await table();
  await change(activeSelect, '1');
  const imageRings = async () => Object.fromEntries((await polygons()).map(({ id, text }) => [id, text]));
  const [a,b] = sharedPoints.map((s) => s.split(',').map(Number));
  for (const [px,py] of [a,[(a[0]+b[0])/2,(a[1]+b[1])/2]]) {
    const [x,y] = await evaluate((px,py) => {
      const svg = document.querySelector('.stage-svg');
      svg.closest('.editor-canvas-card').scrollIntoView({block:'center'});
      const p = new DOMPoint(px,py).matrixTransform(svg.getScreenCTM());
      return [p.x,p.y];
    },px,py);
    await move('mousePressed', x,y,{button:'left',buttons:1,clickCount:1});
    await move('mouseMoved', x+17,y,{button:'left',buttons:1});
    await move('mouseReleased', x+17,y,{button:'left',clickCount:1});
    const moved = await imageRings();
    assert.equal(shared(moved).length,2);
    assert.equal(shared(moved).filter(p=>sharedPoints.includes(p)).length,px===a[0] && py===a[1] ? 1 : 0);
    assert.notEqual(moved['2'],original['2']);
    await button('Undo');
    assert.deepEqual(await imageRings(),original);
  }
  await button('Kalibrasi & CRS');
  await change('#official-area','98'); await toggleLock(); await button('Simpan Luas K1');
  await change('#calibration-parcel','2');
  assert.ok(Math.abs((await table()).K2.estimated-98)>1);
  await change('#official-area','98'); await toggleLock(); await button('Simpan Luas K2');
  const addLength = async (i,value) => {
    await evaluate(()=>{ document.querySelector('.measurement-panel').open = true; });
    await change('select[aria-label="Nomor sisi atau titik"]',String(i));
    await change('.measurement-panel input[name=value]',String(value));
    await button('Terapkan referensi');
  };
  const sideIndex = (id) => {
    const ring=original[id].split(' ');
    return ring.findIndex((p,i)=>sharedPoints.includes(p) && sharedPoints.includes(ring[(i+1)%ring.length]));
  };
  await addLength(sideIndex('2'),14.15);
  const adjusted = await table();
  assert.equal(adjusted.K2.estimated,98); assert.equal(adjusted.K1.estimated,98);
  await change('#calibration-parcel','1');
  assert.match(await evaluate((i)=>document.querySelectorAll('.measurement-panel tbody tr')[i].textContent, sideIndex('1')),/14,15Terverifikasi/);
  await button('Digitasi Otomatis');
  await change(activeSelect,'2'); await button('Gambar ulang');
  for (const p of [[192,66],[279,66],[279,206],[192,206]]) await imageClick(...p);
  await button('Selesai Gambar');
  assert.match(await evaluate(()=>document.querySelector('[role=alert]')?.textContent),/penomoran vertex/);
  await setMode('Geser vertex / sisi');
  assert.deepEqual(await imageRings(),original);
  await button('Kalibrasi & CRS'); await change('#calibration-parcel','1');
  await addLength(sideIndex('1'),14.25);
  assert.match(await evaluate(()=>document.querySelector('[role=alert]')?.textContent),/konflik panjang/);
  await button('Export Data');
  assert.equal(await evaluate(()=>[...document.querySelectorAll('.export-download-actions button')].every(b=>b.disabled)),true);
  await button('Kalibrasi & CRS'); await button('Undo');
  assert.deepEqual(await table(),adjusted);
  await button('Export Data');
  await change('input[placeholder="Contoh: maman"]','Uji ukur');
  await change('#export-format','geojson'); await change('#export-filename','shared_geometry');
  await button('Unduh pilihan');
  const measured = JSON.parse(await readExport('.geojson','shared_geometry'));
  for (const id of ['1','2']) {
    const {geometry,properties} = measured.features.find(f=>f.properties.id===`K${id}`);
    const ring = geometry.coordinates[0], i = sideIndex(id);
    assert.ok(Math.abs(geometryArea(ring)-98)<1e-7);
    assert.ok(Math.abs(Math.hypot(ring[i][0]-ring[i+1][0],ring[i][1]-ring[i+1][1])-14.15)<1e-8);
    assert.equal(properties.metode,'rekonstruksi');
  }
  await button('Digitasi Otomatis');
  assert.deepEqual(await imageRings(),original,'joint reconstruction must leave the image unchanged');
  const previewLengths = await evaluate(()=>[...document.querySelectorAll('.cal-side-chip')].map(el=>el.textContent));
  assert.match(previewLengths[sideIndex('1')],/14,1500 m ✓/);
  await button('Simpan Garis');
  const archiveName = 'peta-bersebelahan';
  const saved = await JSZip.loadAsync(await readExport('.digitasi.zip',archiveName));
  const project = JSON.parse(await saved.file('project.json').async('text'));
  assert.equal(project.settings.observations[0].value,14.15);
  assert.equal(project.measurement.parcels.length,3);
  project.measurement.parcels[0].area = 123456;
  saved.file('project.json',JSON.stringify(project));
  const archivePath = join(downloadDir,'reload.digitasi.zip');
  await writeFile(archivePath,await saved.generateAsync({type:'nodebuffer'}));
  await upload(false);
  const requestCount = await evaluate(()=>window.photoRequests.length);
  const root = (await send('DOM.getDocument')).root;
  const input = await send('DOM.querySelector',{nodeId:root.nodeId,selector:'#open-project'});
  await send('DOM.setFileInputFiles',{nodeId:input.nodeId,files:[archivePath]});
  await until(async ()=>(await table()).K1?.official==='98','reloading saved project');
  assert.deepEqual(await imageRings(),original);
  assert.deepEqual(await table(),adjusted,'recompute, never trust the saved numeric snapshot');
  assert.deepEqual(await evaluate(n=>window.photoRequests.slice(n),requestCount),[['peta-bersebelahan.png','load']]);
  await button('Export Data');
  assert.equal(await evaluate(()=>document.querySelector('input[placeholder="Contoh: maman"]').value),'Uji ukur');
  await change('#export-format','geojson'); await change('#export-filename','shared_reloaded');
  await button('Unduh pilihan');
  assert.deepEqual(JSON.parse(await readExport('.geojson','shared_reloaded')).features,measured.features);
  await button('Digitasi Otomatis');
  await choosePhoto(false,true); await checkUpload(false,true);
  assert.deepEqual(await table(),sharedAreas);
  await button('Kalibrasi & CRS');
  await evaluate(()=>[...document.querySelectorAll('label.radio-option')].find(el=>el.textContent.includes('Isi koordinat titik acuan')).querySelector('input').click());
  const anchorFields = 'section.card .grid-2-col';
  await change(`${anchorFields} > div:first-child input`,'409987.125');
  await change(`${anchorFields} > div:last-child input`,'9200123.5');
  await button('Digitasi Otomatis');
  const [ax,ay] = await evaluate(()=>{
    const ring=document.querySelector('.stage-svg polygon[data-parcel="1"]');
    ring.closest('.editor-canvas-card').scrollIntoView({block:'center'});
    const p=ring.points.getItem(0).matrixTransform(ring.getScreenCTM());
    return [p.x,p.y];
  });
  await move('mousePressed',ax,ay,{button:'left',buttons:1,clickCount:1});
  await move('mouseMoved',ax+18,ay+14,{button:'left',buttons:1});
  await move('mouseReleased',ax+18,ay+14,{button:'left',clickCount:1});
  assert.notEqual((await imageRings())['1'].split(' ')[0],original['1'].split(' ')[0]);
  await button('Export Data'); await change('#export-format','geojson'); await change('#export-filename','placed');
  await button('Unduh semua bidang');
  const placed=JSON.parse(await readExport('.geojson','placed'));
  assert.equal(placed.crs,null);
  assert.equal(placed.features[0].properties.geo_status,'local_placed');
  assert.deepEqual(placed.features[0].geometry.coordinates[0][0],[409987.125,9200123.5]);
  await button('Digitasi Otomatis'); await button('Undo');
  dialogAction='accept'; await button('Hapus Bidang');
  assert.match(dialogs.at(-1),/Penempatan satu titik/);
  await button('Undo');
  assert.deepEqual(await imageRings(),original);
  await choosePhoto(false,true); await checkUpload(false,true);
  console.log('Chrome metric panel, shared vertex/edge edits, conflict, unchanged overlay and project reload passed.');
  await setMode('Tambah vertex');
  for (const index of [0, 1, 2, 3]) {
    const [x, y] = await evaluate((index) => {
      const ring = document.querySelector('.stage-svg polygon[data-parcel="1"]');
      ring.closest('.editor-canvas-card').scrollIntoView({ block: 'center' });
      const a = ring.points.getItem(index * 2);
      const b = ring.points.getItem((index * 2 + 1) % ring.points.numberOfItems);
      const { x, y } = new DOMPoint((a.x + b.x) / 2, (a.y + b.y) / 2).matrixTransform(ring.getScreenCTM());
      return [x, y];
    }, index);
    await move('mousePressed', x, y, { button: 'left', clickCount: 1 });
    await move('mouseReleased', x, y, { button: 'left', clickCount: 1 });
  }
  const manyVertices = (await polygons()).find(({ id }) => id === '1');
  assert.equal(manyVertices.size, 8);
  await change(activeSelect, '2');
  await setMode('Hapus bidang');
  await parcelClick(1);
  assert.deepEqual(await table(), { K2: sharedAreas.K2, K3: sharedAreas.K3 });
  assert.equal(await evaluate((selector) => document.querySelector(selector).value, activeSelect), '2');
  assert.equal((await polygons()).find(({ id }) => id === '2').text, original['2']);
  await button('Undo');
  assert.deepEqual((await polygons()).find(({ id }) => id === '1'), manyVertices);
  await button('Redo');
  assert.equal((await polygons()).some(({ id }) => id === '1'), false);
  console.log('Chrome automatic upload, retry, superseded request, direct removal, and shared boundary passed.');

  await upload(false);
  await drawRectangle(52, 196, 68, 44);
  const fourIds = ['K1', 'K2', 'K3', 'K4'];
  assert.deepEqual(Object.keys(await table()), fourIds);
  const oldK2 = (await polygons()).find(({ id }) => id === '2');

  await button('Kalibrasi & CRS');
  await change('#calibration-parcel', '1');
  await change('#official-area', '1200');
  await toggleLock(); await button('Simpan Luas K1');
  await change('#calibration-parcel', '2');
  await change('#official-area', '999.125');
  await toggleLock(); await button('Simpan Luas K2');
  const beforeReuse = await table();
  await button('Export Data');
  const ownerInput = 'input[placeholder="Contoh: maman"]';
  const owner = () => evaluate((selector) => document.querySelector(selector).value, ownerInput);
  await change(ownerInput, 'Pemilik lama K2');
  await evaluate(() => document.querySelectorAll('.export-parcel-list input')[2].click());

  await button('Digitasi Otomatis');
  dialogAction = 'accept';
  await button('Hapus Bidang');
  await drawRectangle(244, 205, 73, 44);
  const newK2 = (await polygons()).find(({ id }) => id === '2');
  assert.notEqual(newK2.text, oldK2.text);
  assert.deepEqual((await polygons()).map(({ id }) => `K${id}`).sort(), fourIds);
  const afterReuse = await table();
  assert.deepEqual(Object.keys(afterReuse), fourIds);
  for (const id of ['K1', 'K3', 'K4']) assert.deepEqual(afterReuse[id], beforeReuse[id]);
  assert.equal(afterReuse.K2.official, '—');
  assert.equal(afterReuse.K2.lock, '🔓 Tidak terkunci');
  assert.notEqual(afterReuse.K2.estimated, beforeReuse.K2.estimated);
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.stage-svg .editor-vertex text')]
    .map((el) => el.textContent).filter((text) => text.startsWith('K2-'))), ['K2-1', 'K2-2', 'K2-3', 'K2-4']);

  await button('Export Data');
  assert.equal(await owner(), '');
  assert.equal(await evaluate(() => document.querySelectorAll('.export-parcel-list input')[1].checked), false);
  await change(ownerInput, 'Pemilik baru K2');
  await change('#export-format', 'geojson');
  await change('#export-filename', 'nomor_dipakai_ulang');
  await button('Unduh semua bidang');
  const exported = JSON.parse(await readExport('.geojson', 'nomor_dipakai_ulang')).features;
  assert.deepEqual(exported.map(({ properties }) => properties.id), fourIds);
  assert.equal(exported[1].properties.parcel_id, 2);
  assert.equal(exported[1].properties.nama_pemilik, 'Pemilik baru K2');
  assert.equal(exported[1].properties.luas_resmi_m2, undefined);

  await button('Digitasi Otomatis');
  await button('Undo');
  assert.deepEqual(Object.keys(await table()), ['K1', 'K3', 'K4']);
  await button('Undo');
  assert.deepEqual((await polygons()).find(({ id }) => id === '2'), oldK2);
  assert.deepEqual(await table(), beforeReuse);
  await button('Export Data');
  assert.equal(await owner(), 'Pemilik lama K2');
  assert.equal(await evaluate(() => document.querySelectorAll('.export-parcel-list input')[1].checked), true);
  await button('Digitasi Otomatis');
  await button('Redo');
  await button('Redo');
  assert.deepEqual((await polygons()).find(({ id }) => id === '2'), newK2);
  assert.deepEqual(await table(), afterReuse);
  await button('Export Data');
  assert.equal(await owner(), 'Pemilik baru K2');
  await button('Digitasi Otomatis');

  await setMode('Hapus bidang');
  dialogAction = 'accept';
  await parcelClick(1);
  assert.equal((await table()).K2.estimated, afterReuse.K2.estimated);
  await drawRectangle(86, 303, 62, 38);
  assert.deepEqual(Object.keys(await table()), fourIds);
  assert.equal((await table()).K1.official, '—');
  assert.equal((await table()).K2.estimated, afterReuse.K2.estimated);
  assert.equal(await evaluate(() => document.body.innerText.includes('Acuan kalibrasi dihapus')), true);
  const dialogCount = dialogs.length;
  await button('Hapus Bidang');
  assert.equal(dialogs.length, dialogCount, 'the replacement K1 is not the calibration reference');
  await setMode('Hapus bidang');
  for (const id of [2, 3, 4]) await parcelClick(id);
  assert.deepEqual(await table(), {});
  await button('Pilih Bidang');
  await imageClick(110, 98);
  await until(async () => Object.keys(await table()).join() === 'K1', 'restoring numbering through click detection');
  assert.deepEqual(await table(), { K1: { estimated: 750, official: '—', lock: '🔓 Tidak terkunci' } });
  assert.deepEqual(await evaluate(() => [...document.querySelectorAll('.stage-svg .editor-vertex text')]
    .map((el) => el.textContent)), ['K1-1', 'K1-2', 'K1-3', 'K1-4']);
  await button('Kalibrasi & CRS');
  assert.match(await evaluate(() => document.querySelector('.scale-readout').textContent), /belum dikalibrasi/);
  await change('#official-area', '2000');
  await button('Simpan Luas K1');
  await button('Digitasi Otomatis');
  dialogAction = 'accept';
  await button('Hapus Bidang');
  assert.match(dialogs.at(-1), /Kalibrasi direset/);
  assert.deepEqual(await table(), {});
  await button('Undo');
  assert.equal((await table()).K1.estimated, 2000);
  await button('Redo');
  assert.deepEqual(await table(), {});

  for (const x of [135, 241, 350]) {
    await drawRectangle(x, 211, 64, 40);
    assert.deepEqual(Object.keys(await table()), ['K1']);
    assert.equal((await table()).K1.official, '—');
    await button('Hapus Bidang');
    assert.deepEqual(await table(), {});
  }
  await drawRectangle(135, 211, 64, 40);
  await drawRectangle(241, 211, 64, 40);
  await drawRectangle(350, 211, 64, 40);
  await drawRectangle(460, 211, 64, 40);
  assert.deepEqual(Object.keys(await table()), fourIds);
  await upload(false);
  assert.deepEqual((await polygons()).map(({ id }) => Number(id)).sort(), [1, 2, 3]);
  assert.equal(await evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Undo').disabled), true);
  console.log('Chrome parcel numbering passed: gap reuse, full reset, metadata and calibration isolation, history, labels, and export.');

  await checkAdaptivePick();
  await choosePhoto(false, false, 4);
  await until(() => evaluate(() => document.querySelector('.stage-svg')?.viewBox.baseVal.width === 2400), 'loading native-resolution fixture');
  const large = Object.fromEntries((await polygons()).map(({ id, text }) => [id, text.split(' ').map((p) => p.split(',').map(Number))]));
  assert.deepEqual(Object.keys(large), ['1', '2', '3'], 'large-photo map labels must not become parcels');
  const expectedCorners = [[202, 210], [682, 210], [682, 610], [202, 610]];
  assert.equal(large['1'].length, expectedCorners.length);
  for (const [x, y] of expectedCorners) {
    assert.ok(large['1'].some(([u, v]) => Math.hypot(x - u, y - v) < 0.5), JSON.stringify(large['1']));
  }
  await button('Kalibrasi & CRS');
  const beforeLarge = traces.length;
  await change('#official-area', '1252');
  await button('Simpan Luas K1');
  const nativePrediction = (await table()).K2.estimated;
  assert.ok(Math.abs(nativePrediction - 1252 * 121 * 90 / (120 * 100)) <= 0.1, JSON.stringify({ nativePrediction, large }));
  const triangleError = await reportPrediction('large-triangle', 'K3', 1252 * triangleRatio, 1252, beforeLarge);
  assert.ok(triangleError <= 0.1, `Large image triangle error: ${triangleError} m²`);
  console.log('Chrome large-photo native corner localization and calibration passed.');
  if (traceDir) {
    const detector = traces.findLast(({ tag }) => tag === '[digitasi:detector]')?.data;
    assert.equal(detector?.algorithm, 'adaptive-boundary-v1');
    assert.deepEqual(detector.sourceSize, [2400, 1520]);
    assert.ok(detector.workingSize[0] < detector.sourceSize[0]);
    assert.equal(detector.fitRaster, 'original-pixels');
    assert.equal(detector.reusedDetection, false);
    const traceExport = traces.findLast(({ tag }) => tag === '[digitasi:export]')?.data;
    const expectedExport = process.env.DIGITASI_TEST_BACKEND ? 'backend' : 'browser';
    assert.equal(traceExport?.source, expectedExport);
    assert.equal(traceExport.function, expectedExport === 'backend' ? 'export_parcel_batch:measurement-v2' : 'projectParcels');
    const state = await evaluate(async () => ({
      scripts: [...document.scripts].filter(({ src }) => src).map(({ src }) => src),
      serviceWorkers: (await navigator.serviceWorker?.getRegistrations())?.length ?? 0,
      localStorageKeys: Object.keys(localStorage), sessionStorageKeys: Object.keys(sessionStorage),
    }));
    console.log('Runtime audit:', JSON.stringify({ ...state, detector, export: traceExport }));
    const automatic = await saveCalibrationSnapshot('synthetic-auto', 1252);

    await button('Export Data');
    await change('#export-format', 'geojson');
    await change('#export-filename', 'diagnostic_auto');
    await button('Unduh semua bidang');
    const exported = await readExport('.geojson', 'diagnostic_auto');
    const { features } = JSON.parse(exported);
    for (const { id, calculatedAreaM2 } of automatic.parcels) {
      const feature = features.find(({ properties }) => properties.id === id);
      assert.ok(Math.abs(feature.properties.luas_m2 - calculatedAreaM2) < 1e-9);
      assert.ok(Math.abs(geometryArea(feature.geometry.coordinates[0]) - calculatedAreaM2) < 1e-6);
    }
    await writeFile(join(traceDir, 'synthetic-auto.geojson'), exported);
    await change('#export-format', 'dxf');
    await button('Unduh semua bidang');
    await writeFile(join(traceDir, 'synthetic-auto.dxf'), await readExport('.dxf', 'diagnostic_auto'));

    await button('Digitasi Otomatis');
    await change(activeSelect, '1');
    await setMode('Geser vertex / sisi');
    await vertexClick(0);
    assert.equal((await polygons()).find(({ id }) => id === '1').size, 3);
    const edited = await saveCalibrationSnapshot('synthetic-reference-edited', 1252);
    assert.notEqual(edited.areaFactor, automatic.areaFactor);
    const editedReference = edited.parcels.find(({ id }) => id === 'K1');
    assert.equal(edited.areaFactor, 1252 / editedReference.pixelArea);
    assert.deepEqual(edited.parcels.find(({ id }) => id === 'K2').vertices,
      automatic.parcels.find(({ id }) => id === 'K2').vertices);
    await button('Undo');
    assert.deepEqual(await saveCalibrationSnapshot('synthetic-reference-restored', 1252), automatic);

    // Keep the same loaded photo; replace the rings with editor clicks on
    // the known stroke centres. Mouse input is quantized in display pixels.
    dialogAction = 'accept';
    await button('Hapus Bidang');
    await button('Hapus Bidang');
    await button('Hapus Bidang');
    assert.deepEqual(await table(), {});
    await drawRectangle(202, 210, 480, 400);
    await drawRectangle(898, 210, 484, 360);
    await button('Kalibrasi & CRS');
    await change('#calibration-parcel', '1');
    await change('#official-area', '1252');
    await button('Simpan Luas K1');
    const manual = await saveCalibrationSnapshot('synthetic-manual', 1252);
    assert.notEqual(manual.areaFactor, automatic.areaFactor, 'new reference vertices must update the scale');
    const photo = await evaluate(async () => {
      const reader = new FileReader();
      return new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(new Blob([window.originalPhoto], { type: 'image/png' }));
      });
    });
    const panels = [['Otomatis', automatic], ['Manual', manual]].map(([caption, snapshot]) => {
      const rings = snapshot.parcels.filter(({ id }) => id === 'K1' || id === 'K2');
      const outlines = rings.map(({ vertices }) => `<polygon points="${vertices.map((p) => p.join(',')).join(' ')}"/>`).join('');
      return `<figure><figcaption>${caption}</figcaption><div><svg viewBox="0 0 2400 1520">${outlines}</svg></div></figure>`;
    }).join('\n');
    await writeFile(join(traceDir, 'synthetic-overlay.html'), `<!doctype html><html lang="id"><meta charset="utf-8"><title>Uji batas bidang</title>
<style>body{font:16px system-ui}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,420px),1fr))}figure{margin:1rem}figure div{background:url('${photo}') center / 100% 100%}svg{display:block;width:100%}polygon{fill:none;stroke:#0078d7;stroke-width:1;vector-effect:non-scaling-stroke}</style>
<p>Foto sintetis yang sama. Garis biru menunjukkan K1 dan K2 dari editor.</p><main>${panels}</main></html>`);
    await writeFile(join(traceDir, 'runtime.json'), JSON.stringify({ ...state, traces }, null, 2));
  }

  const realPhoto = process.env.DIGITASI_CAD_PHOTO;
  const extraRaster = realPhoto ?? process.env.DIGITASI_TEST_RASTER;
  if (extraRaster) {
    await button('Digitasi Otomatis');
    const previousUrl = await evaluate(() => document.querySelector('.stage-img')?.src);
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    const start = performance.now();
    await send('DOM.setFileInputFiles', { nodeId, files: [resolve(extraRaster)] });
    await until(() => evaluate((previousUrl) => {
      const image = document.querySelector('.stage-img');
      return image?.naturalWidth && image.src !== previousUrl;
    }, previousUrl), 'loading additional fixture');
    await until(async () => (await polygons()).length > 0, 'detecting additional parcels');
    const processingMs = performance.now() - start;
    const rasterPolygons = await polygons();
    console.log('Additional raster vertices:', rasterPolygons.map(({ size }) => size).sort((a, b) => a - b));
    if (process.env.DIGITASI_OVERLAY_PATH) {
      const { width, height } = await evaluate(() => {
        const { width, height } = document.querySelector('.stage-svg').viewBox.baseVal;
        return { width, height };
      });
      const source = await readFile(extraRaster);
      const imageUrl = `data:application/octet-stream;base64,${source.toString('base64')}`;
      const overlay = rasterPolygons.map(({ id, text }) => {
        const [x, y] = text.split(' ')[0].split(',');
        return `<polygon points="${text}"/><text x="${x}" y="${y}">K${id}</text>`;
      }).join('\n');
      await writeFile(process.env.DIGITASI_OVERLAY_PATH, `<!doctype html><meta charset="utf-8"><title>Overlay batas bidang</title>
<style>main{display:grid;width:min(100%,${width}px)}img,svg{grid-area:1/1;width:100%}polygon{fill:none;stroke:#0087dc;stroke-width:1.5;vector-effect:non-scaling-stroke}text{font:16px sans-serif;fill:#0061a4;paint-order:stroke;stroke:white;stroke-width:3px}</style>
<main><img src="${imageUrl}" alt="Foto sumber"/><svg viewBox="0 0 ${width} ${height}">${overlay}</svg></main>`);
    }
    if (realPhoto) {
      await button('Kalibrasi & CRS');
      const ids = new Set(rasterPolygons.map(({ id }) => id));
      const referenceId = process.env.DIGITASI_CAD_REFERENCE_ID;
      const targetId = process.env.DIGITASI_CAD_TARGET_ID;
      assert.ok(ids.has(referenceId) && ids.has(targetId) && referenceId !== targetId,
        'Match the overlay to the CAD before setting DIGITASI_CAD_REFERENCE_ID and DIGITASI_CAD_TARGET_ID to distinct editor numbers.');
      const referenceLabel = `K${referenceId}`;
      const targetLabel = `K${targetId}`;
      const referenceArea = Number(process.env.DIGITASI_CAD_REFERENCE_M2);
      assert.ok(Number.isFinite(referenceArea) && referenceArea > 0, 'Set DIGITASI_CAD_REFERENCE_M2 from the verified document.');
      const since = traces.length;
      await change('#calibration-parcel', referenceId);
      await change('#official-area', String(referenceArea));
      await button(`Simpan Luas ${referenceLabel}`);
      const calibrated = await table();
      assert.equal(calibrated[targetLabel].official, '—');
      const actualTrace = await saveCalibrationSnapshot('cad-auto', referenceArea, referenceLabel, since);
      await button('Export Data');
      await change('#export-format', 'geojson');
      await change('#export-filename', 'evaluasi_cad');
      await button('Unduh semua bidang');
      const dataset = JSON.parse(await readExport('.geojson', 'evaluasi_cad'));
      assert.equal(dataset.crs, null);
      const target = dataset.features.find(({ properties }) => properties.id === targetLabel);
      assert.equal(target.properties.luas_resmi_m2, undefined);
      const predicted = target.properties.luas_m2;
      const truth = Number(process.env.DIGITASI_CAD_TARGET_M2);
      assert.ok(Number.isFinite(truth) && truth > 0, 'Set DIGITASI_CAD_TARGET_M2 for comparison after export.');
      const error = Math.abs(predicted - truth);
      assert.ok(Math.abs(calibrated[targetLabel].estimated - predicted) <= 0.000000501);
      assert.ok(Math.abs(geometryArea(target.geometry.coordinates[0]) - predicted) < 1e-6);
      if (actualTrace) assert.ok(Math.abs(actualTrace.parcels.find(({ id }) => id === targetLabel).calculatedAreaM2 - predicted) < 1e-6);
      if (traceDir) await writeFile(join(traceDir, 'cad-runtime.json'), JSON.stringify(traces, null, 2));
      console.log('CAD comparison:', { referenceLabel, referenceArea, targetLabel, truth, predicted, error,
        relativePct: error / truth * 100, processingMs, vertices: target.geometry.coordinates[0].length - 1 });
      assert.ok(error <= 0.1, `${targetLabel} absolute error: ${error} m² (target ≤0.1 m²)`);
    }
  }
} finally {
  socket.close();
  await fetch(`${debuggerUrl}/json/close/${tab.id}`);
}
