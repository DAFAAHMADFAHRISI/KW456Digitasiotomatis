// Run with Node 22+ against Vite and Chrome started with --remote-debugging-port=9331.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const debuggerUrl = process.env.CHROME_DEBUG_URL ?? 'http://127.0.0.1:9331';
const appUrl = process.env.DIGITASI_TEST_URL ?? 'http://127.0.0.1:5173';
const tab = await fetch(`${debuggerUrl}/json/new?about:blank`, { method: 'PUT' }).then((response) => response.json());
const socket = new WebSocket(tab.webSocketDebuggerUrl);
const pending = new Map();
const downloadDir = await mkdtemp(join(tmpdir(), 'parcel-browser-'));
let sequence = 0;
let dialogAction;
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
    void send('Page.handleJavaScriptDialog', { accept: action === 'accept' }).then(() => {
      assert.match(params.message, /luas.+terkunci/i);
      assert.ok(action, 'unexpected dialog');
    });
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
  throw new Error(message);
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
  text: element.getAttribute('points'), size: element.points.numberOfItems,
})));
const table = () => evaluate(() => Object.fromEntries([...document.querySelectorAll('.data-table tbody tr')].map((row) => {
  const [id, estimated, official, , lock] = [...row.cells].map((cell) => cell.textContent.trim());
  return [id, { estimated: Number(estimated.replaceAll('.', '').replace(',', '.')), official, lock }];
})));
const activeSelect = '.editor-controls-stack select';
const move = (type, x, y, extra = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...extra });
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

async function upload(faint) {
  await evaluate(async (faint) => {
    const canvas = document.createElement('canvas');
    canvas.width = 600; canvas.height = 380;
    const context = canvas.getContext('2d');
    context.fillStyle = faint ? '#e6e6e6' : '#fafafa';
    context.fillRect(0, 0, 600, 380);
    context.strokeStyle = faint ? '#dedede' : '#242424';
    context.lineWidth = 3;
    context.strokeRect(50.5, 52.5, 120, 100);
    context.strokeRect(224.5, 52.5, 121, 90);
    context.beginPath();
    context.moveTo(417.5, 56.5); context.lineTo(535.5, 72.5); context.lineTo(444.5, 173.5); context.closePath();
    context.stroke();
    context.font = '49px Arial';
    context.strokeText('80', 145, 290);
    context.beginPath();
    context.moveTo(400, 243); context.lineTo(530, 243); context.lineTo(530, 328); context.lineTo(420, 328);
    context.stroke();
    const file = new File([await new Promise((resolve) => canvas.toBlob(resolve))], faint ? 'peta-pudar.png' : 'peta-jelas.png', { type: 'image/png' });
    window.originalPhoto = await file.arrayBuffer();
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector('input[type=file]');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, faint);
  await until(() => evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Convert Foto' && !b.disabled)), 'processing upload');
  assert.equal(await evaluate(() => /Kualitas foto|Auto Enhance|Reset Pengaturan/i.test(document.body.innerText)), false);
  await button('Convert Foto');
  await until(() => evaluate(() => document.querySelector('.stage-img')?.naturalWidth), 'loading editor raster');
  assert.equal(await evaluate(() => [...document.querySelectorAll('.stage-svg text')].some((node) => node.textContent === '?')), false);
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 4, 4]);
  assert.equal(await evaluate(async () => {
    const uploaded = new Uint8Array(window.originalPhoto);
    const displayed = new Uint8Array(await fetch(document.querySelector('.stage-img').src).then((response) => response.arrayBuffer()));
    return uploaded.length === displayed.length && uploaded.every((value, i) => displayed[i] === value);
  }), !faint);
}

try {
  await send('Page.enable');
  await send('Page.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 950, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: appUrl });
  await until(() => evaluate(() => document.querySelector('input[type=file]') !== null), 'starting app');
  await upload(true);

  await vertexClick(0);
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 3, 4]);
  await vertexClick(0);
  assert.equal((await polygons()).length, 2);
  await button('Undo');
  assert.equal((await polygons()).length, 3);
  await button('Undo');
  assert.deepEqual((await polygons()).map(({ size }) => size).sort(), [3, 4, 4]);
  await change(activeSelect, '3');
  await button('Hapus Bidang');
  await button('Kalibrasi & CRS');
  assert.deepEqual(Object.keys(await table()), ['K1', 'K2']);

  await change('#official-area', '1200');
  await button('Simpan Luas K1');
  const unlocked = await table();
  assert.ok(Math.abs(unlocked.K2.estimated - 1089) < 5);
  await change('#calibration-parcel', '2');
  await change('#official-area', '1095.1234');
  await button('Simpan Luas K2');
  assert.equal((await table()).K2.estimated, unlocked.K2.estimated, 'saving secondary area must not recalibrate an unlocked map');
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
  assert.equal((await polygons()).length, 2);
  dialogAction = 'accept';
  await button('Hapus Bidang');
  await button('Kalibrasi & CRS');
  assert.deepEqual(await table(), { K2: locked.K2 });
  await button('Digitasi Otomatis');
  await button('Undo');
  assert.equal((await polygons()).length, 2);
  await button('Redo');
  assert.equal((await polygons()).length, 1);

  await button('Export Data');
  await change('#export-format', 'geojson');
  await button('Unduh pilihan');
  async function readExport(extension) {
    const output = join(downloadDir, `hasil_digitasi.${extension}`);
    await until(async () => {
      const failure = await evaluate(() => document.querySelector('.error-banner')?.textContent);
      if (failure) throw new Error(failure);
      return stat(output).catch(() => null);
    }, `downloading ${extension}`);
    return readFile(output, 'utf8');
  }
  const { features } = JSON.parse(await readExport('geojson'));
  assert.equal(features.length, 1);
  assert.equal(features[0].properties.id, 'K2');
  assert.equal(features[0].properties.luas_resmi_m2, 1095.1234);
  assert.ok(Math.abs(features[0].properties.luas_m2 - 1089) < 5);
  await change('#export-format', 'dxf');
  await button('Unduh pilihan');
  const dxf = await readExport('dxf');
  assert.match(dxf, /PARCEL_K2/);
  assert.doesNotMatch(dxf, /PARCEL_K1|PARCEL_K3/);
  assert.match(dxf, /luas_resmi_m2: 1095\.1234/);
  await button('Digitasi Otomatis');
  await upload(false);
  await button('Kalibrasi & CRS');
  await change('#official-area', '1200');
  await toggleLock(); await button('Simpan Luas K1');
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
  assert.notEqual(edited.K3.estimated, finalAreas.K3.estimated);
  await button('Digitasi Otomatis');
  await button('Undo');
  assert.deepEqual(await polygons(), priorEdit);
  dialogAction = 'accept';
  await vertexClick(0);
  assert.equal((await polygons()).length, 2);
  await button('Undo');
  await button('Kalibrasi & CRS');
  assert.deepEqual(await table(), finalAreas);
  console.log(`Chrome workflow passed. K2: ${unlocked.K2.estimated} m²; GeoJSON: ${features[0].properties.luas_m2} m².`);
  if (process.env.DIGITASI_TEST_RASTER) {
    await button('Digitasi Otomatis');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [resolve(process.env.DIGITASI_TEST_RASTER)] });
    await until(() => evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent === 'Convert Foto' && !b.disabled)), 'processing additional fixture');
    await button('Convert Foto');
    await until(() => evaluate(() => document.querySelector('.stage-img')?.naturalWidth), 'loading additional fixture');
    console.log('Additional raster vertices:', (await polygons()).map(({ size }) => size).sort((a, b) => a - b));
  }
} finally {
  socket.close();
  await fetch(`${debuggerUrl}/json/close/${tab.id}`);
}
