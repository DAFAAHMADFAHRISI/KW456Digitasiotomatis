import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { featureCollection, intersect, polygon } from '@turf/turf';

const bundle = await build({
  stdin: { contents: `
    export { createParcelDetector } from './src/utils/clientVision';
    export { alignDetectedBorders, cleanAutoRing, rasterStrokeSignal, strokeStrength, reconcileDetectedBorder } from './src/utils/autoParcelGeometry';
    export { createSnapIndex } from './src/utils/polygonSnapping';
    export { enhancePhoto } from './src/utils/photoEnhancement';
    export { bridgeDashes } from './src/utils/parcelMasks';
    export { computeCalibratedArea, computePixelArea, closestEdge, isPolygonValid } from './src/utils/digitizingGeometry';`,
  resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { createParcelDetector, alignDetectedBorders, cleanAutoRing, rasterStrokeSignal, strokeStrength, reconcileDetectedBorder, createSnapIndex,
  enhancePhoto, bridgeDashes, computeCalibratedArea, computePixelArea, closestEdge, isPolygonValid } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const baselineDir = process.env.PHOTO_BASELINE_DIR;
const baseline = baselineDir && await build({
  stdin: { contents: `
    export { createParcelDetector } from './src/utils/clientVision';
    export * as enhancement from './src/utils/photoEnhancement';`, resolveDir: baselineDir },
  nodePaths: [fileURLToPath(new URL('../node_modules/', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false,
}).then(({ outputFiles }) => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`));
const baselineFile = process.env.PHOTO_LEGACY_BUNDLE;
const legacy = baselineFile ? (await import(pathToFileURL(resolve(baselineFile)).href)).detectLegacyScan : undefined;
function detectBaseline(scan, signal) {
  const { enhancement } = baseline;
  const { data } = enhancement.enhancePhoto ? enhancement.enhancePhoto(scan) : enhancement.createEnhancer(scan)(enhancement.DEFAULT_PHOTO_SETTINGS);
  return baseline.createParcelDetector({ ...scan, data }, scan.data, signal)().rings;
}

test('one click recovers a weak, concave neighbor without editing the existing parcel', (t) => {
  const left = rectangle(45, 52, 174, 282);
  const right = [[174, 52], [371, 52], [413, 117], [358, 158], [408, 207], [380, 282], [174, 282]];
  const segments = (ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]);
  const shared = imageRings([left])[0];
  const click = [286.5, 140.5];
  const outline = segments(right).slice(0, -1);
  const label = [line(102, 109, 116, 109), line(116, 109, 116, 123), line(102, 123, 116, 123)];
  const options = [
    { name: 'weak ink', lines: outline, depth: 7, stage: 'local' },
    { name: 'weak ink with a short break', lines: [...outline.slice(1), line(174, 52, 260, 52), line(269, 52, 371, 52)], depth: 6, stage: 'gap-repair' },
    { name: 'thick blurred ink', lines: outline, depth: 26, width: 8, softness: 2.2, stage: 'multiscale' },
  ];
  for (const { name, stage, ...ink } of options) {
    const strong = raster({ lines: [...segments(left), ...label], depth: 125, width: 2.8 });
    const scan = raster(ink);
    for (let i = 0; i < scan.data.length; i++) scan.data[i] = Math.min(scan.data[i], strong.data[i]);
    const existing = [...shared].reverse();
    const beforeStarted = performance.now();
    const previous = baseline && baseline.createParcelDetector(scan)(click, [existing]);
    const beforeMs = baseline ? performance.now() - beforeStarted : undefined;
    const start = performance.now();
    const detect = createParcelDetector(scan);
    const result = detect(click, [existing], true);
    const actual = result.rings[0];
    const expected = imageRings([right])[0];
    const areaError = actual && Math.abs(computePixelArea(actual) - computePixelArea(expected)) * (1252 / computePixelArea(shared));
    const boundaryPx = actual && boundaryError(actual, expected);
    t.diagnostic(JSON.stringify({ name, previous: previous?.rings.length, beforeMs, stage: result.attempts?.at(-1)?.stage,
      ms: performance.now() - start, vertices: actual?.length, areaError, boundaryPx, attempts: result.attempts }));
    assert.ok(actual, name);
    assert.equal(actual.length, right.length, name);
    assert.ok(boundaryPx < 0.12, name);
    assert.ok(areaError <= 0.1, `${name}: ${areaError} m²`);
    assert.equal(intersection(actual, shared), 0, name);
    assert.equal(actual.filter((p) => existing.includes(p)).length, 2, name);
    assert.deepEqual(existing, [...shared].reverse());
    assert.equal(detect([100, 100], [existing]).failure, 'duplicate', name);
    assert.equal(result.attempts.at(-1).stage, stage, name);
  }
});

test('click failures distinguish duplicates, real overlap, and an unsupported opening', () => {
  const room = rectangle(60, 60, 400, 280);
  const outline = room.map((p, i) => [p, room[(i + 1) % room.length]]);
  const detect = createParcelDetector(raster({ lines: outline }));
  const seed = [150, 130];
  assert.equal(detect(seed, imageRings([room])).failure, 'duplicate');
  const cross = imageRings([rectangle(240, 44, 310, 320)]);
  const overlap = detect(seed, cross, true);
  assert.equal(overlap.failure, 'overlap');
  assert.ok(overlap.attempts[0].overlap);
  const open = createParcelDetector(raster({ lines: [...outline.slice(0, 3), line(60, 60, 60, 90), line(60, 135, 60, 280)] }));
  const result = open(seed, [], true);
  assert.equal(result.failure, 'open-boundary');
  assert.ok(result.attempts.some(({ leaks }) => leaks > 0));
  assert.ok(!result.rings.length);
});

test('a small shared-edge overlap snaps to a reversed existing ring', (t) => {
  const left = rectangle(60, 60, 230, 280);
  const right = rectangle(230, 60, 400, 280);
  const lines = [left, right].flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
  const scan = raster({ lines, width: 3.8 });
  const existing = imageRings([rectangle(60, 60, 230.4, 280)])[0].reverse();
  const snapshot = structuredClone(existing);
  const click = [310, 130];
  const previous = baseline && baseline.createParcelDetector(scan)(click, [existing]);
  const actual = createParcelDetector(scan)(click, [existing], true);
  t.diagnostic(JSON.stringify({ name: 'reversed neighbor', previous: previous?.rings.length, attempts: actual.attempts }));
  assert.equal(actual.attempts.at(-1).stage, 'standard');
  assert.equal(actual.rings[0].length, 4);
  assert.equal(actual.rings[0].filter((p) => existing.includes(p)).length, 2);
  assert.equal(intersection(actual.rings[0], existing), 0);
  assert.deepEqual(existing, snapshot);
});

test('dense directional linking repairs a short oblique interruption without filling a longer one', () => {
  const w = 100, h = 70, mask = new Uint8Array(w * h);
  const at = (x) => (12 + Math.round(x * 0.5)) * w + x;
  for (let x = 12; x <= 88; x++) {
    if ((x < 34 || x > 39) && (x < 56 || x > 70)) mask[at(x)] = 1;
  }
  const linked = bridgeDashes(mask, w, h, 9, true);
  assert.equal(bridgeDashes(mask, w, h, 9)[at(37)], 0);
  assert.equal(linked[at(37)], 1);
  assert.equal(linked[at(62)], 0);
  assert.equal(mask[at(37)], 0);
});

const line = (x1, y1, x2, y2) => [[x1, y1], [x2, y2]];
const grid = [line(70, 60, 400, 60), line(400, 60, 400, 295), line(400, 295, 70, 295), line(70, 295, 70, 60),
  line(225, 60, 225, 295), line(70, 166, 225, 166), line(225, 194, 400, 194)];
const rectangle = (l, t, r, b) => [[l, t], [r, t], [r, b], [l, b]];
// Fixture ink is sampled at integer raster indices. The editor image starts
// at the outer pixel edge, half a pixel before the first sample centre.
const imageRings = (rings) => rings.map((ring) => ring.map(([x, y]) => [x + 0.5, y + 0.5]));
const reference = imageRings([rectangle(70, 60, 225, 166), rectangle(70, 166, 225, 295),
  rectangle(225, 60, 400, 194), rectangle(225, 194, 400, 295)]);

function distanceToLine([ax, ay], [bx, by], x, y) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function raster({ paper = 230, depth = 166, width = 2.8, softness = 0.4, shadow = false, noise = false, seed = 2026,
  lines = grid, yellow = false, w = 480, h = 360 } = {}) {
  const intensity = new Float32Array(w * h);
  const labels = noise ? [line(100, 100, 110, 100), line(100, 107, 110, 107), line(100, 114, 110, 114), line(110, 100, 110, 114),
    line(270, 245, 270, 254), line(270, 254, 284, 254), line(284, 254, 284, 245), line(270, 245, 284, 245)] : [];
  for (const [a, b] of [...lines, ...labels]) {
    const margin = width / 2 + softness;
    for (let y = Math.floor(Math.min(a[1], b[1]) - margin); y <= Math.ceil(Math.max(a[1], b[1]) + margin); y++) {
      for (let x = Math.floor(Math.min(a[0], b[0]) - margin); x <= Math.ceil(Math.max(a[0], b[0]) + margin); x++) {
        const d = distanceToLine(a, b, x, y);
        intensity[y * w + x] = Math.max(intensity[y * w + x], Math.max(0, Math.min(1, (width / 2 + softness - d) / softness)));
      }
    }
  }
  const data = new Uint8ClampedArray(w * h * 4);
  let random = seed;
  for (let i = 0; i < w * h; i++) {
    const x = i % w, y = Math.floor(i / w);
    random = (Math.imul(1664525, random) + 1013904223) >>> 0;
    const shaded = shadow ? Math.min(102, Math.max(0, (x - 170 + 0.44 * y) * 0.85)) + (x + y > 475 ? 26 : 0) : 0;
    const jitter = noise ? (random / 4294967296 < 0.017 ? -48 - random % 50 : random % 7 - 3) : 0;
    const v = paper - shaded - intensity[i] * depth + jitter;
    data[4 * i] = v;
    data[4 * i + 1] = v - (yellow ? intensity[i] * 25 : 0);
    data[4 * i + 2] = v - (yellow ? intensity[i] * 125 : 0);
    data[4 * i + 3] = 255;
  }
  return { data, w, h, originalWidth: w, originalHeight: h };
}

function intersection(a, b) {
  const hit = intersect(featureCollection([polygon([[...a, a[0]]]), polygon([[...b, b[0]]])]));
  if (!hit) return 0;
  const rings = hit.geometry.type === 'Polygon' ? [hit.geometry.coordinates] : hit.geometry.coordinates;
  return rings.reduce((sum, part) => sum + part.reduce((area, ring, i) => area + (i ? -1 : 1) * computePixelArea(ring), 0), 0);
}

function boundaryError(actual, expected) {
  let sum = 0, count = 0;
  for (const [from, to] of [[actual, expected], [expected, actual]]) {
    for (let i = 0; i < from.length; i++) {
      const [x, y] = from[i], [u, v] = from[(i + 1) % from.length];
      const steps = Math.max(1, Math.ceil(Math.hypot(u - x, v - y) / 4));
      for (let step = 0; step < steps; step++) {
        const portion = (step + 0.5) / steps;
        sum += closestEdge(to, [x + (u - x) * portion, y + (v - y) * portion]).distance;
        count++;
      }
    }
  }
  return sum / count;
}

function areaAccuracy(rings, expected, trueFactor = 0.1) {
  const matched = expected.map((target) => rings.reduce((best, ring) => {
    const hit = intersection(ring, target);
    const iou = hit / (computePixelArea(ring) + computePixelArea(target) - hit);
    return iou > best.iou ? { iou, ring } : best;
  }, { iou: 0.75 }));
  const missed = matched.filter(({ ring }) => !ring).length;
  if (!matched[0].ring) return { missed, missingReference: true };
  const factor = trueFactor * computePixelArea(expected[0]) / computePixelArea(matched[0].ring);
  const errors = matched.slice(1).flatMap(({ ring }, i) => {
    if (!ring) return [];
    const truth = computePixelArea(expected[i + 1]) * trueFactor;
    const predicted = computePixelArea(ring) * factor;
    return [{ parcel: i + 2, truth, predicted, absolute: Math.abs(predicted - truth), relative: Math.abs(predicted - truth) / truth * 100 }];
  });
  if (!errors.length) return { missed, errors };
  return {
    missed, vertices: matched.map(({ ring }) => ring?.length ?? null), errors,
    mae: errors.reduce((sum, { absolute }) => sum + absolute, 0) / errors.length,
    max: Math.max(...errors.map(({ absolute }) => absolute)),
    within5: errors.filter(({ absolute }) => absolute <= 5).length,
    within2: errors.filter(({ absolute }) => absolute <= 2).length,
    within1: errors.filter(({ absolute }) => absolute <= 1).length,
    rmse: Math.sqrt(errors.reduce((sum, { absolute }) => sum + absolute ** 2, 0) / errors.length),
    iou: matched.reduce((sum, { iou, ring }) => sum + (ring ? iou : 0), 0) / (matched.length - missed),
    boundaryPx: matched.reduce((sum, { ring }, i) => sum + (ring ? boundaryError(ring, expected[i]) : 0), 0) / (matched.length - missed),
  };
}

function measure(rings, expected, ms) {
  let overlap = 0, matched = 0, error = 0, sharedGap = 0;
  const used = new Set();
  for (const [i, ring] of rings.entries()) {
    for (const other of rings.slice(0, i)) overlap += intersection(ring, other);
    let best = 0, match;
    for (const [j, target] of expected.entries()) {
      if (used.has(j)) continue;
      const hit = intersection(ring, target);
      const iou = hit / (computePixelArea(ring) + computePixelArea(target) - hit);
      if (iou > best) { best = iou; match = j; }
    }
    if (best < 0.75) continue;
    used.add(match);
    matched++;
    error += boundaryError(ring, expected[match]);
  }
  if (expected === reference && used.size === 4) {
    for (const p of [[225.5, 95.5], [225.5, 178.5], [225.5, 266.5], [130.5, 166.5], [320.5, 194.5]]) {
      const distances = rings.map((ring) => closestEdge(ring, p).distance).sort((a, b) => a - b);
      sharedGap = Math.max(sharedGap, distances[0] + distances[1]);
    }
  }
  return { count: rings.length, matched, false: rings.length - matched, missed: expected.length - matched,
    vertices: rings.reduce((sum, ring) => sum + ring.length, 0), invalid: rings.filter((ring) => !isPolygonValid(ring)).length,
    error: matched ? +(error / matched).toFixed(2) : null, overlap: +overlap.toFixed(4), sharedGap: +sharedGap.toFixed(3), ms: +ms.toFixed(1) };
}

const cases = {
  normal: {}, dark: { paper: 105, depth: 14 }, bright: { paper: 254, depth: 11 }, lowContrast: { depth: 8 },
  shadow: { depth: 24, shadow: true }, thin: { width: 1, depth: 48 }, adjacent: { width: 3.8 },
  textNoise: { depth: 24, noise: true }, blur: { width: 2.5, softness: 2.8, depth: 10 }, yellow: { paper: 244, depth: 14, yellow: true },
};

for (const [name, options] of Object.entries(cases)) {
  test(`annotated raster: ${name}`, (t) => {
    const scan = raster(options);
    let started = performance.now();
    const enhanced = enhancePhoto(scan);
    const previewMs = performance.now() - started;
    if (name === 'normal') assert.equal(enhanced.data, scan.data, 'preserve already clear photos');
    started = performance.now();
    const result = createParcelDetector({ ...scan, data: enhanced.data }, scan.data)();
    const after = measure(result.rings, reference, performance.now() - started);
    started = performance.now();
    const before = measure(createParcelDetector(scan)().rings, reference, performance.now() - started);
    started = performance.now();
    let old;
    if (legacy) {
      try { old = measure(legacy(scan.data, scan.w, scan.h).map(({ points }) => points), reference, performance.now() - started); }
      catch (error) { old = { error: error.message }; }
    }
    if (baselineFile || process.env.PHOTO_TEST_METRICS) {
      const start = performance.now();
      const baselineRings = baseline && detectBaseline(scan);
      const baselineMs = baseline && +(performance.now() - start).toFixed(1);
      console.log(JSON.stringify({ name, operations: enhanced.operations, previewMs: +previewMs.toFixed(1), old, autoOff: before, after,
        area: areaAccuracy(result.rings, reference), baseline: baselineRings && { ...areaAccuracy(baselineRings, reference), ms: baselineMs } }));
    }
    assert.equal(after.invalid, 0, name);
    assert.equal(after.overlap, 0, name);
    assert.equal(after.matched, 4, name);
    assert.equal(after.false, 0, name);
    assert.ok(after.vertices <= 20 && after.error < 2 && after.sharedGap <= 2, JSON.stringify(after));
    assert.ok(areaAccuracy(result.rings, reference).max <= 0.1, name);
    if (['dark', 'bright', 'lowContrast', 'blur'].includes(name)) assert.ok(after.matched >= before.matched);
    if (name === 'normal') t.diagnostic('Auto Enhance preserved the source pixels.');
  });
}

test('short gaps are repaired; a long unsupported edge yields no parcel', () => {
  const straight = [grid[0], grid[1], grid[2], grid[3], line(225, 60, 225, 168), line(225, 178, 225, 295)];
  const scan = raster({ lines: straight });
  assert.equal(createParcelDetector(scan)().rings.length, 2);
  const open = raster({ lines: [grid[0], grid[1], grid[2], line(70, 60, 70, 131), line(70, 225, 70, 295)] });
  const uncertain = createParcelDetector(open)();
  assert.equal(uncertain.rings.length, 0);
});

test('two independently inked parallel borders stay separate', () => {
  const expected = [rectangle(60, 55, 213, 290), rectangle(216, 55, 400, 290)];
  const lines = expected.flatMap((ring) => ring.map((point, i) => [point, ring[(i + 1) % ring.length]]));
  const result = createParcelDetector(raster({ width: 1, lines }))();
  const metrics = measure(result.rings, imageRings(expected), 0);
  assert.equal(metrics.matched, 2);
  assert.equal(metrics.overlap, 0);
  assert.equal(metrics.error, 0);
});

test('a dense grid keeps all 24 parcels and exact shared edges', () => {
  const xs = [40, 106, 172, 238, 304, 370, 436], ys = [35, 105, 175, 245, 315];
  const expected = ys.slice(1).flatMap((bottom, y) => xs.slice(1).map((right, x) => rectangle(xs[x], ys[y], right, bottom)));
  const lines = [...xs.map((x) => line(x, 35, x, 315)), ...ys.map((y) => line(40, y, 436, y))];
  const result = createParcelDetector(raster({ lines, width: 1 }))();
  const metrics = measure(result.rings, imageRings(expected), 0);
  assert.equal(metrics.matched, 24);
  assert.equal(metrics.false, 0);
  assert.equal(metrics.vertices, 96);
  assert.equal(metrics.overlap, 0);
  assert.equal(metrics.error, 0);
});

test('automatic enhancement feeds the detector; original coordinates survive large photos', () => {
  const scan = { ...raster({ depth: 8 }), originalWidth: 4321, originalHeight: 3242 };
  const original = createParcelDetector(scan)();
  const tuned = enhancePhoto(scan);
  const detector = createParcelDetector({ ...scan, data: tuned.data }, scan.data);
  const result = detector();
  assert.ok(result.rings.length > original.rings.length);
  assert.equal(result.rings.length, 4);
  assert.equal(detector([800, 900]).rings.length, 1);
  const target = reference.map((ring) => ring.map(([x, y]) => [x * scan.originalWidth / scan.w, y * scan.originalHeight / scan.h]));
  assert.equal(measure(result.rings, target, 0).matched, 4);
  assert.equal(measure(result.rings, target, 0).overlap, 0);
});

test('large photo fits native pixels and maps corners to the editor without a half-pixel shift', (t) => {
  const scale = 4;
  const expected = [rectangle(212.15, 193.8, 577.85, 699.35),
    [[577.85, 193.8], [1210.55, 219.2], [1165.1, 682.7], [577.85, 699.35]],
    [[1318.25, 310.55], [1726.65, 386.1], [1408.65, 917.8]]];
  const lines = expected.flatMap((ring, j) => ring.flatMap((p, i) => j === 1 && i === 3 ? [] : [[p, ring[(i + 1) % ring.length]]]));
  const source = raster({ w: 1920, h: 1440, width: 8, softness: 1.6, lines });
  const { data, w, h } = source;
  const working = new Uint8ClampedArray(data.length / scale ** 2);
  for (let y = 0; y < h / scale; y++) {
    for (let x = 0; x < w / scale; x++) {
      let sum = 0;
      for (let row = 0; row < scale; row++) {
        for (let col = 0; col < scale; col++) sum += data[4 * ((y * scale + row) * w + x * scale + col)];
      }
      const i = 4 * (y * w / scale + x);
      working.set([sum / scale ** 2, sum / scale ** 2, sum / scale ** 2, 255], i);
    }
  }
  const signal = rasterStrokeSignal((x, y, highlighted) => {
    const i = 4 * (y * w + x);
    return strokeStrength(data[i], data[i + 1], data[i + 2], highlighted);
  }, w, h);
  const scan = { ...source, data: working, w: w / scale, h: h / scale };
  const enhanced = { ...scan, data: enhancePhoto(scan).data };
  const workingOnly = createParcelDetector(enhanced, working)().rings;
  const detector = createParcelDetector(enhanced, working, signal);
  const { rings } = detector();
  const targets = imageRings(expected);
  const summary = (result) => ({
    ...areaAccuracy(result, targets, 1252 / computePixelArea(targets[0])),
    maxCornerPx: Math.max(...targets.flatMap((ring) => ring.map(([x, y]) =>
      Math.min(...result.flatMap((found) => found.map(([u, v]) => Math.hypot(x - u, y - v))))))),
  });
  const before = summary(workingOnly), after = summary(rings);
  const previous = baseline && summary(detectBaseline(scan, signal));
  t.diagnostic(JSON.stringify({ before, after, previous }));
  assert.deepEqual(after.vertices, [4, 4, 3]);
  assert.ok(after.boundaryPx < before.boundaryPx && after.maxCornerPx < before.maxCornerPx);
  assert.ok(after.boundaryPx < 0.25 && after.maxCornerPx < 0.65 && after.max <= 0.01);
  assert.equal(intersection(rings[0], rings[1]), 0);
  assert.equal(rings[0].filter((p) => rings[1].some((q) => p[0] === q[0] && p[1] === q[1])).length, 2);
  const existing = structuredClone(rings[0]);
  const picked = detector([700, 400], [existing]).rings[0];
  assert.deepEqual(existing, rings[0]);
  assert.equal(intersection(picked, existing), 0);
  assert.equal(picked.filter((p) => existing.some((q) => p[0] === q[0] && p[1] === q[1])).length, 2);
});

test('scale-aware quality analysis recognizes faint strokes in a large working raster', () => {
  const scale = 3;
  const scaled = (ring) => ring.map(([x, y]) => [x * scale, y * scale]);
  const scan = { ...raster({ w: 1440, h: 1080, width: 10, depth: 8, lines: grid.map(scaled) }), originalWidth: 4800, originalHeight: 3600 };
  const enhanced = enhancePhoto(scan);
  assert.ok(enhanced.operations.includes('Kontras'));
  const result = createParcelDetector({ ...scan, data: enhanced.data }, scan.data)();
  assert.equal(result.rings.length, 4);
});

test('sloping blurred borders, a T junction, and a corner are preserved', () => {
  const a = [89, 45], b = [417, 146], c = [386, 277], d = [49, 219];
  const p = [172, 71], q = [117, 231], r = [248, 94], s = [206, 246];
  const u = [404, 207], v = [342, 192], z = [316, 265];
  const segmented = [[a, b], [b, c], [c, d], [d, a], [p, [149, 139]], [[144, 153], q], [r, s], [u, v], [v, z]];
  const expected = imageRings([[a, p, q, d], [p, r, s, q], [r, b, u, v, z, s], [v, u, c, z]]);
  const scan = raster({ paper: 232, depth: 12, width: 2.5, softness: 1.6, lines: segmented });
  const adjusted = enhancePhoto(scan);
  const actual = createParcelDetector({ ...scan, data: adjusted.data }, scan.data)();
  const metrics = measure(actual.rings, expected, 0);
  if (baseline) {
    console.log('T junction', measure(detectBaseline(scan), expected, 0), metrics);
  }
  assert.equal(metrics.matched, 4, JSON.stringify({ metrics, actual, operations: adjusted.operations }));
  assert.equal(metrics.overlap, 0);
  assert.equal(metrics.invalid, 0);
  assert.ok(metrics.vertices <= 22 && metrics.error < 2, JSON.stringify(metrics));
});

test('subpixel corners improve held-out area prediction across unequal parcels', () => {
  const expected = [rectangle(36.24, 46.78, 120.64, 164.12), rectangle(162.48, 58.16, 294.36, 155.71),
    [[324.36, 101.68], [434.75, 201.31], [325.74, 244.62]],
    [[65.22, 208.63], [188.75, 219.29], [173.17, 322.62], [98.52, 308.74], [61.31, 267.24]]];
  const lines = expected.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
  const scan = raster({ lines, width: 2.5, softness: 1.28, depth: 53 });
  for (const testScan of [scan, raster({ lines, paper: 239, width: 4.2, softness: 2.05, depth: 16, yellow: true })]) {
    const start = performance.now();
    const enhanced = enhancePhoto(testScan);
    const rings = createParcelDetector({ ...testScan, data: enhanced.data }, testScan.data)().rings;
    const ms = performance.now() - start;
    assert.equal(rings.length, expected.length);
    const targets = imageRings(expected);
    const after = areaAccuracy(rings, targets);
    assert.deepEqual(after.vertices, [4, 4, 3, 5], JSON.stringify({ after, rings }));
    if (baseline || process.env.PHOTO_TEST_METRICS) {
      const startBaseline = performance.now();
      const previous = baseline && detectBaseline(testScan);
      console.log('Held-out areas', JSON.stringify({ before: previous && { ...areaAccuracy(previous, targets), ms: performance.now() - startBaseline },
        after: { ...after, ms }, verticesPx: { reference: targets[0], previous: previous?.[0], detected: rings[0] } }));
    }
    assert.ok(after.max <= 0.1, JSON.stringify({ after, rings }));
  }
});

test('subpixel precision on fractional lines with different blur and ink contrast', (t) => {
  const development = [rectangle(35.27, 45.42, 119.81, 160.38),
    rectangle(167.68, 59.46, 293.33, 152.72), [[330.6, 81.35], [435.84, 186.14], [343.91, 225.4]],
    [[69.47, 209.88], [184.79, 221.27], [176.26, 314.68], [98.8, 312.06], [61.08, 268.97]]];
  const validation = [[[40.63, 44.16], [142.91, 63.3], [128.73, 157.64], [32.25, 144.68]],
    rectangle(174.14, 58.8, 280.49, 150.03), [[333.82, 47.97], [435.41, 167.77], [320.6, 179.31]],
    [[60.22, 200.13], [237.18, 211.71], [219.57, 300.19], [121.63, 317.94], [68.94, 284.5]]];
  // A different geometry from the diagnostic fixtures used during tuning.
  const holdout = [rectangle(39.16, 37.84, 143.57, 153.19),
    [[184.13, 71.36], [277.58, 49.46], [309.11, 137.78], [211.48, 160.37]],
    [[367.8, 67.2], [444.2, 191.6], [338.7, 160.8]],
    [[62.71, 203.19], [215.36, 231.49], [204.61, 313.72], [115.77, 321.04], [51.6, 279.22]]];
  const fixtures = [
    ['development-thin', development, { width: 1.75, softness: 1.6, depth: 95 }],
    ['development-wide', development, { width: 6.8, softness: 1.9, depth: 75 }],
    ['validation-blurred', validation, { width: 2.9, softness: 2.45, depth: 29, shadow: true }],
    ['validation-noisy', validation, { width: 3.6, softness: 1.75, depth: 54, noise: true }],
    ['validation-yellow', validation, { width: 3.2, softness: 1.1, depth: 15, yellow: true }],
    ['holdout-mixed-orientation', holdout, { width: 2.62, softness: 1.52, depth: 63 }],
  ];
  for (const [name, expected, options] of fixtures) {
    const lines = expected.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
    const scan = raster({ ...options, lines });
    const started = performance.now();
    const enhanced = enhancePhoto(scan);
    const { rings } = createParcelDetector({ ...scan, data: enhanced.data }, scan.data)();
    const ms = performance.now() - started;
    const targets = imageRings(expected);
    const knownScale = 1252 / computePixelArea(targets[0]);
    const actual = areaAccuracy(rings, targets, knownScale);
    const topology = measure(rings, targets, ms);
    if (baseline || process.env.PHOTO_TEST_METRICS) {
      const start = performance.now();
      const previous = baseline && detectBaseline(scan);
      const before = previous && { ms: performance.now() - start, ...areaAccuracy(previous, targets, knownScale) };
      t.diagnostic(JSON.stringify({ precision: name, referenceM2: 1252, truthsM2: targets.slice(1).map((ring) => computePixelArea(ring) * knownScale),
        before, after: { ms, ...actual } }));
    }
    assert.equal(topology.matched, targets.length, name);
    assert.equal(topology.false + topology.invalid + topology.overlap, 0, name);
    assert.deepEqual(actual.vertices, [4, 4, 3, 5], name);
    assert.ok(actual.max <= 0.1 && actual.boundaryPx < 0.1, JSON.stringify({ name, actual }));
  }
});

test('a supported shallow bend is not a redundant contour vertex', () => {
  const outline = [[48, 74], [217, 49], [413, 72], [408, 271], [53, 265]];
  const lines = outline.map((p, i) => [p, outline[(i + 1) % outline.length]]);
  const scan = raster({ lines, width: 3.6, softness: 1.75, depth: 54 });
  const { rings } = createParcelDetector({ ...scan, data: enhancePhoto(scan).data }, scan.data)();
  assert.equal(rings.length, 1);
  assert.equal(rings[0].length, 5);
  assert.ok(rings[0].some(([x, y]) => Math.hypot(x - 217.5, y - 49.5) < 0.1));
});

test('independent noise realizations: measure prediction spread on a different drawing', (t) => {
  const drawing = [[[42.17, 51.19], [141.63, 41.75], [149.33, 152.48], [31.26, 139.74]],
    [[191.68, 48.96], [304.11, 66.03], [282.91, 159.84], [173.54, 132.41]],
    [[360.35, 41.52], [437.49, 145.95], [327.83, 167.22]],
    [[59.11, 208.51], [222.63, 194.21], [263.37, 264.86], [169.56, 322.22], [47.36, 302.67]]];
  const lines = drawing.flatMap((r) => r.map((p, i) => [p, r[(i + 1) % r.length]]));
  const targets = imageRings(drawing), factor = 1252 / computePixelArea(targets[0]);
  const regression = [17, 41, 83, 157, 311, 617];
  const holdout = [991, 1543, 2221, 3079, 4999, 6997];
  for (const seed of [...regression, ...holdout]) {
    const scan = raster({ lines, depth: 54, width: 3.6, softness: 1.75, noise: true, seed });
    const result = createParcelDetector({ ...scan, data: enhancePhoto(scan).data }, scan.data)();
    const after = areaAccuracy(result.rings, targets, factor);
    const before = baseline && areaAccuracy(detectBaseline(scan), targets, factor);
    t.diagnostic(JSON.stringify({ noiseSeed: seed, holdout: holdout.includes(seed), referenceM2: 1252, before, after }));
    const topology = measure(result.rings, targets, 0);
    assert.equal(topology.missed + topology.false + topology.invalid + topology.overlap, 0, `seed ${seed}`);
    assert.deepEqual(after.vertices, [4, 4, 3, 5], `seed ${seed}`);
    assert.ok(after.boundaryPx < 0.1, `seed ${seed}`);
    if (regression.includes(seed)) assert.ok(after.max <= 0.1, `seed ${seed}: ${after.max} m²`);
  }
});

test('two complete sides agree on one supported line without privileging either parcel', () => {
  const left = rectangle(20, 30, 99.5, 100);
  const right = rectangle(100.5, 30, 180, 100);
  const ink = new Uint8Array(200 * 130);
  for (let y = 30; y <= 100; y++) ink[y * 200 + 100] = 1;
  for (const [a, b] of [[left, right], [right, left]]) {
    const index = createSnapIndex([{ id: 0, pixel_points: b }]);
    const shared = reconcileDetectedBorder(a, [b], index, ink, 200, () => true);
    assert.ok(shared);
    assert.equal(intersection(shared.first, shared.second), 0);
    for (const ring of [shared.first, shared.second]) {
      assert.equal(ring.length, 4);
      assert.deepEqual(ring.filter(([x]) => x === 100).map(([, y]) => y).sort((x, y) => x - y), [30, 100]);
    }
  }
});

test('partial shared border intersects its flanking lines and rejects unsupported changes', () => {
  const left = rectangle(20, 10, 100, 120);
  const right = [[101, 35], [160, 55], [160, 100], [101, 75]];
  const ink = new Uint8Array(200 * 130);
  for (let y = 10; y <= 120; y++) ink[y * 200 + 100] = 1;
  const index = createSnapIndex([{ id: 0, pixel_points: left }]);
  const snapped = alignDetectedBorders(right, index, ink, 200, () => true);
  assert.deepEqual(snapped, [[100, 35 - 20 / 59], right[1], right[2], [100, 75 - 25 / 59]]);
  assert.equal(intersection(left, snapped), 0);
  assert.equal(alignDetectedBorders(right, index, ink, 200, () => false), right);
});

test('area sensitivity follows perpendicular displacement and edge length in both parcels', (t) => {
  const k1 = rectangle(0, 0, 120, 100), k2 = rectangle(120, 0, 225, 100);
  const knownArea = 1252;
  const predict = (reference, target) => knownArea * computePixelArea(target) / computePixelArea(reference);
  const baselineArea = predict(k1, k2);
  const samples = [0.05, 0.1, 0.25, 0.5, 1].map((shift) => {
    const movedK1 = rectangle(0, 0, 120 + shift, 100);
    const movedK2 = rectangle(120 + shift, 0, 225, 100);
    const shared = baselineArea - predict(movedK1, movedK2);
    assert.ok(Math.abs(shared - knownArea * shift * 225 / (120 * (120 + shift))) < 1e-10);
    const vertex = k2.map(([x, y], i) => [x + (i === 1 ? shift : 0), y]);
    return { shift, sharedM2: shared, k2VertexM2: predict(k1, vertex) - baselineArea };
  });
  t.diagnostic(JSON.stringify(samples));
});

test('area error budget isolates edge, corner, simplification, transform and serialization effects', (t) => {
  const reference = rectangle(0, 0, 120, 100);
  const target = rectangle(120, 0, 225, 100);
  const scale = 1252 / computePixelArea(reference);
  const sample = (ring) => computeCalibratedArea(ring, scale);
  const before = sample(target);
  // Each perturbation starts from the same oracle. The components illustrate
  // sensitivity; they are not additive estimates for a photographed parcel.
  const edgeM2 = Math.abs(sample(rectangle(120, 0, 225.05, 100)) - before);
  const cornerM2 = Math.abs(sample([[120, 0], [225.05, 0], [225, 100], [120, 100]]) - before);
  const collinear = [[120, 0], [225, 0], [225, 100], [175, 100], [120, 100]];
  const almostCollinear = [[120, 0], [225, 0], [225, 100], [175, 100.04], [120, 100]];
  const simplified = cleanAutoRing(collinear, 1.25, 12);
  assert.deepEqual(simplified, target);
  const simplificationM2 = Math.abs(sample(cleanAutoRing(almostCollinear, 1.25, 12)) - sample(almostCollinear));
  const metre = Math.sqrt(scale);
  const projected = target.map(([x, y]) => [281700.13 + x * metre, 705000.72 - y * metre]);
  const transformM2 = Math.abs(computePixelArea(projected) - before);
  // Use the exported floating-point coordinates, not the area attribute.
  const parsed = JSON.parse(JSON.stringify(projected));
  const closed = [...parsed, parsed[0]];
  const serializedM2 = Math.abs(computePixelArea(closed) - computePixelArea(projected));
  t.diagnostic(JSON.stringify({ controlledBudgetM2: { edgeAt005Px: edgeM2, cornerAt005Px: cornerM2,
    simplificationM2, transformM2, serializedM2 } }));
  assert.ok(edgeM2 <= 0.75 && cornerM2 <= 0.5 && simplificationM2 <= 0.25);
  assert.ok(transformM2 < 1e-6 && serializedM2 < 1e-6);
});

test('multiple known areas can measure scale consistency but cannot remove perspective', (t) => {
  const world = [rectangle(40, 42, 145, 130), rectangle(302, 62, 420, 166),
    rectangle(45, 195, 175, 307), rectangle(220, 195, 347, 301)];
  const truth = world.map((ring) => computePixelArea(ring) * 0.1);
  for (const perspective of [0, 0.00065]) {
    const expected = world.map((ring) => ring.map(([x, y]) => [x / (1 + perspective * x), y / (1 + perspective * x)]));
    const lines = expected.flatMap((ring) => ring.map((p, i) => [p, ring[(i + 1) % ring.length]]));
    const scan = raster({ lines, depth: 48, softness: 1.1 });
    const data = enhancePhoto(scan).data;
    const { rings } = createParcelDetector({ ...scan, data }, scan.data)();
    assert.equal(measure(rings, expected, 0).matched, 4);
    const matched = imageRings(expected).map((target) => rings.reduce((best, ring) => intersection(ring, target) > intersection(best, target) ? ring : best));
    const detectedAreas = matched.map(computePixelArea);
    const [a, b, ...holdouts] = detectedAreas;
    // A single affine map rescales both parcel areas by the same determinant.
    const affineAreas = matched.map((ring) => computePixelArea(ring.map(([x, y]) =>
      [900 + 1.8 * x + 0.35 * y, 500 - 0.2 * x + 1.1 * y])));
    for (let i = 1; i < affineAreas.length; i++) {
      assert.ok(Math.abs(affineAreas[i] / affineAreas[0] - detectedAreas[i] / a) < 1e-12);
    }
    const first = truth[0] / a;
    const twoReferences = (a * truth[0] + b * truth[1]) / (a * a + b * b);
    const errors = (factor) => holdouts.map((area, i) => Math.abs(factor * area - truth[i + 2]));
    const firstErrors = errors(first), bothErrors = errors(twoReferences);
    // Only this generated fixture supplies the known inverse homography.
    // Apply it to the detected vertices to separate fit error from distortion.
    const rectified = matched.map((ring) => computePixelArea(ring.map(([x, y]) => {
      const factor = 1 - perspective * (x - 0.5);
      return [(x - 0.5) / factor, (y - 0.5) / factor];
    })));
    const rectifiedErrors = rectified.slice(2).map((area, i) => Math.abs(truth[0] / rectified[0] * area - truth[i + 2]));
    t.diagnostic(JSON.stringify({ perspective, first, second: truth[1] / b,
      singleReferenceErrorsM2: firstErrors, twoReferenceErrorsM2: bothErrors, knownHomographyErrorsM2: rectifiedErrors }));
    assert.ok(rectifiedErrors.every((error) => error < 5));
    if (!perspective) {
      assert.ok([...firstErrors, ...bothErrors].every((error) => error < 5));
    } else {
      assert.ok(Math.max(...firstErrors) > 5 && Math.max(...bothErrors) > 5);
    }
  }
});

test('text-like closed loops and unsupported marks do not qualify as parcels', () => {
  const oval = Array.from({ length: 28 }, (_, i) => [180 + 24 * Math.cos(i * Math.PI / 14), 95 + 37 * Math.sin(i * Math.PI / 14)]);
  const marks = oval.map((p, i) => [p, oval[(i + 1) % oval.length]]);
  const scan = raster({ lines: [...marks, line(245, 75, 365, 75), line(365, 75, 365, 242), line(365, 242, 245, 242),
    line(245, 75, 245, 135), line(245, 174, 245, 242)], depth: 58, noise: true });
  const enhanced = enhancePhoto(scan);
  const result = createParcelDetector({ ...scan, data: enhanced.data }, scan.data);
  assert.equal(result().rings.length, 0, JSON.stringify(result().rings));
  assert.equal(result([180, 95]).rings.length, 0, JSON.stringify(result([180, 95]).rings));
  if (baseline) {
    console.log('Unsupported marks:', detectBaseline(scan).length, '→', result().rings.length);
  }
});
