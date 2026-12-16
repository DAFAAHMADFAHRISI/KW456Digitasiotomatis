import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { featureCollection, intersect, polygon } from '@turf/turf';

const bundle = await build({
  stdin: { contents: `
    export { createParcelDetector } from './src/utils/clientVision';
    export { enhancePhoto } from './src/utils/photoEnhancement';
    export { computePixelArea, closestEdge, isPolygonValid } from './src/utils/digitizingGeometry';`,
  resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
  bundle: true, format: 'esm', platform: 'node', write: false,
});
const { createParcelDetector, enhancePhoto, computePixelArea, closestEdge, isPolygonValid } =
  await import(`data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString('base64')}`);
const baselineDir = process.env.PHOTO_BASELINE_DIR;
const baseline = baselineDir && await build({
  stdin: { contents: `
    export { createParcelDetector } from './src/utils/clientVision';
    export { createEnhancer, DEFAULT_PHOTO_SETTINGS } from './src/utils/photoEnhancement';`, resolveDir: baselineDir },
  nodePaths: [fileURLToPath(new URL('../node_modules/', import.meta.url))], bundle: true, format: 'esm', platform: 'node', write: false,
}).then(({ outputFiles }) => import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`));
const baselineFile = process.env.PHOTO_LEGACY_BUNDLE;
const legacy = baselineFile ? (await import(pathToFileURL(resolve(baselineFile)).href)).detectLegacyScan : undefined;

const line = (x1, y1, x2, y2) => [[x1, y1], [x2, y2]];
const grid = [line(70, 60, 400, 60), line(400, 60, 400, 295), line(400, 295, 70, 295), line(70, 295, 70, 60),
  line(225, 60, 225, 295), line(70, 166, 225, 166), line(225, 194, 400, 194)];
const rectangle = (l, t, r, b) => [[l, t], [r, t], [r, b], [l, b]];
const reference = [rectangle(70, 60, 225, 166), rectangle(70, 166, 225, 295), rectangle(225, 60, 400, 194), rectangle(225, 194, 400, 295)];

function distanceToLine([ax, ay], [bx, by], x, y) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(x - ax - t * dx, y - ay - t * dy);
}

function raster({ paper = 230, depth = 166, width = 2.8, softness = 0.4, shadow = false, noise = false,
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
  let random = 2026;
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

function areaAccuracy(rings, expected) {
  const matched = expected.map((target) => rings.reduce((best, ring) => {
    const hit = intersection(ring, target);
    const iou = hit / (computePixelArea(ring) + computePixelArea(target) - hit);
    return iou > best.iou ? { iou, ring } : best;
  }, { iou: 0 }));
  const trueFactor = 1089 / computePixelArea(expected[1]);
  const factor = trueFactor * computePixelArea(expected[0]) / computePixelArea(matched[0].ring);
  const errors = matched.slice(1).map(({ ring }, i) => {
    const truth = computePixelArea(expected[i + 1]) * trueFactor;
    const predicted = computePixelArea(ring) * factor;
    return { truth, predicted, absolute: Math.abs(predicted - truth), relative: Math.abs(predicted - truth) / truth * 100 };
  });
  return { vertices: matched.map(({ ring }) => ring.length), errors,
    mae: errors.reduce((sum, { absolute }) => sum + absolute, 0) / errors.length,
    rmse: Math.sqrt(errors.reduce((sum, { absolute }) => sum + absolute ** 2, 0) / errors.length),
    iou: matched.reduce((sum, { iou }) => sum + iou, 0) / matched.length,
    boundaryPx: matched.reduce((sum, { ring }, i) => sum + boundaryError(ring, expected[i]), 0) / matched.length };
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
    for (const p of [[225, 95], [225, 178], [225, 266], [130, 166], [320, 194]]) {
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
      console.log(JSON.stringify({ name, operations: enhanced.operations, previewMs: +previewMs.toFixed(1), old, autoOff: before, after }));
    }
    assert.equal(after.invalid, 0, name);
    assert.equal(after.overlap, 0, name);
    assert.equal(after.matched, 4, name);
    assert.equal(after.false, 0, name);
    assert.ok(after.vertices <= 20 && after.error < 2 && after.sharedGap <= 2, JSON.stringify(after));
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
  const metrics = measure(result.rings, expected, 0);
  assert.equal(metrics.matched, 2);
  assert.equal(metrics.overlap, 0);
  assert.equal(metrics.error, 0);
});

test('a dense grid keeps all 24 parcels and exact shared edges', () => {
  const xs = [40, 106, 172, 238, 304, 370, 436], ys = [35, 105, 175, 245, 315];
  const expected = ys.slice(1).flatMap((bottom, y) => xs.slice(1).map((right, x) => rectangle(xs[x], ys[y], right, bottom)));
  const lines = [...xs.map((x) => line(x, 35, x, 315)), ...ys.map((y) => line(40, y, 436, y))];
  const result = createParcelDetector(raster({ lines, width: 1 }))();
  const metrics = measure(result.rings, expected, 0);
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
  const target = reference.map((ring) => ring.map(([x, y]) => [(x + 0.5) * scan.originalWidth / scan.w - 0.5, (y + 0.5) * scan.originalHeight / scan.h - 0.5]));
  assert.equal(measure(result.rings, target, 0).matched, 4);
  assert.equal(measure(result.rings, target, 0).overlap, 0);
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
  const expected = [[a, p, q, d], [p, r, s, q], [r, b, u, v, z, s], [v, u, c, z]];
  const scan = raster({ paper: 232, depth: 12, width: 2.5, softness: 1.6, lines: segmented });
  const adjusted = enhancePhoto(scan);
  const actual = createParcelDetector({ ...scan, data: adjusted.data }, scan.data)();
  const metrics = measure(actual.rings, expected, 0);
  if (baseline) {
    const data = baseline.createEnhancer(scan)(baseline.DEFAULT_PHOTO_SETTINGS).data;
    console.log('T junction', measure(baseline.createParcelDetector({ ...scan, data }, scan.data)().rings, expected, 0), metrics);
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
  const enhanced = enhancePhoto(scan);
  const rings = createParcelDetector({ ...scan, data: enhanced.data }, scan.data)().rings;
  assert.equal(rings.length, expected.length);
  const after = areaAccuracy(rings, expected);
  assert.deepEqual(after.vertices, [4, 4, 3, 5]);
  assert.ok(after.errors.every(({ absolute }) => absolute < 5), JSON.stringify(after));
  if (baseline || process.env.PHOTO_TEST_METRICS) {
    const data = baseline && baseline.createEnhancer(scan)(baseline.DEFAULT_PHOTO_SETTINGS).data;
    console.log('Held-out areas', JSON.stringify({ before: data && areaAccuracy(baseline.createParcelDetector({ ...scan, data }, scan.data)().rings, expected), after }));
  }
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
    const detectedAreas = expected.map((target) => {
      const best = rings.reduce((best, ring) => intersection(ring, target) > intersection(best, target) ? ring : best);
      return computePixelArea(best);
    });
    const [a, b, ...holdouts] = detectedAreas;
    const first = truth[0] / a;
    const twoReferences = (a * truth[0] + b * truth[1]) / (a * a + b * b);
    const errors = (factor) => holdouts.map((area, i) => Math.abs(factor * area - truth[i + 2]));
    const firstErrors = errors(first), bothErrors = errors(twoReferences);
    t.diagnostic(JSON.stringify({ perspective, first, second: truth[1] / b,
      singleReferenceErrorsM2: firstErrors, twoReferenceErrorsM2: bothErrors }));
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
    const data = baseline.createEnhancer(scan)(baseline.DEFAULT_PHOTO_SETTINGS).data;
    console.log('Unsupported marks:', baseline.createParcelDetector({ ...scan, data }, scan.data)().rings.length, '→', result().rings.length);
  }
});
