import { CholeskyDecomposition, Matrix, pseudoInverse } from "ml-matrix";
import { signedPixelArea } from "./digitizingGeometry";
import { distance, edgeKey, type Face, type Junction, type XY } from "./measurementTopology";

export type Observation = { parcel: number; source: string } & (
  | { kind: "length" | "angle"; at: number; value: number }
  | { kind: "control" | "fixed"; at: number; xy: XY }
  | { kind: "equalArea"; other: number }
  | { kind: "equalLength"; at: number; other: number; otherAt: number }
);
export type Residual = { label: string; value: number; unit: "m" | "m²" | "°" };
type Gradient = Map<number, number>;
type Equation = { label: string; unit: Residual["unit"]; nodes: number[]; evaluate: (p: XY[], g: Gradient) => number };
const rad = Math.PI / 180;
// Numerical convergence, independent of field measurement uncertainties.
const tolerance = { "m²": 1e-8, m: 1e-9, "°": 1e-8 };
function add(g: Gradient, n: number, x: number, y: number) {
  g.set(2 * n, (g.get(2 * n) ?? 0) + x);
  g.set(2 * n + 1, (g.get(2 * n + 1) ?? 0) + y);
}

function area(face: Face, xy: XY[], g: Gradient, weight = 1) {
  const { nodes, sign } = face, n = nodes.length;
  const ring = nodes.map((k) => xy[k]);
  for (let i = 0; i < n; i++) {
    const a = ring[(i + n - 1) % n], b = ring[(i + 1) % n];
    add(g, nodes[i], weight * sign * (b[1] - a[1]) / 2, weight * sign * (a[0] - b[0]) / 2);
  }
  return weight * sign * signedPixelArea(ring);
}

function length(a: number, b: number, xy: XY[], g: Gradient, weight = 1) {
  const d = distance(xy[a], xy[b]);
  const dx = weight * (xy[b][0] - xy[a][0]) / d, dy = weight * (xy[b][1] - xy[a][1]) / d;
  add(g, a, -dx, -dy);
  add(g, b, dx, dy);
  return weight * d;
}

function interior(a: number, b: number, c: number, sign: number, p: XY[], g: Gradient) {
  function heading(i: number, j: number, weight: number) {
    const x = p[j][0] - p[i][0], y = p[j][1] - p[i][1];
    const k = weight / ((x * x + y * y) * rad);
    add(g, i, y * k, -x * k);
    add(g, j, -y * k, x * k);
    return Math.atan2(y, x);
  }
  const turn = heading(b, c, -sign) - heading(a, b, sign);
  return 180 - sign * Math.atan2(Math.sin(turn), Math.cos(turn)) / rad;
}

function equations(faces: Face[], junctions: Junction[], targets: Record<number, number>, refs: Observation[]) {
  const result: Equation[] = [];
  const known = new Map<string, number>();
  const byId = new Map(faces.map((f) => [f.id, f]));
  const faceOf = (id: number) => {
    const f = byId.get(id);
    if (!f) throw new Error(`Referensi K${id} tidak ditemukan.`);
    return f;
  };
  const corner = (f: Face, i: number) => {
    if (!Number.isInteger(i) || i < 0 || i >= f.corners.length) throw new Error(`Nomor titik K${f.id} tidak valid.`);
    return f.corners[i];
  };
  for (const f of faces) {
    const target = targets[f.id];
    if (target === undefined) continue;
    if (!Number.isFinite(target) || target <= 0) throw new Error(`Luas K${f.id} tidak valid.`);
    result.push({ label: `Luas K${f.id}`, unit: "m²", nodes: f.nodes, evaluate: (p, g) => area(f, p, g) - target });
  }
  for (const ref of refs) {
    const f = faceOf(ref.parcel);
    if (ref.kind === "equalArea") {
      const other = faceOf(ref.other);
      result.push({ label: `Luas K${f.id} = K${other.id}`, unit: "m²", nodes: [...f.nodes, ...other.nodes],
        evaluate: (p, g) => area(f, p, g) + area(other, p, g, -1) });
      continue;
    }
    const i = ref.at, n = f.corners.length;
    const a = corner(f, i), b = corner(f, (i + 1) % n);
    const label = `K${f.id} S${i + 1}`;
    if (ref.kind === "length") {
      if (!Number.isFinite(ref.value) || ref.value <= 0) throw new Error(`${label}: panjang tidak valid.`);
      const key = edgeKey(a, b);
      if (known.has(key) && Math.abs(known.get(key)! - ref.value) > tolerance.m) {
        throw new Error(`${label}: konflik panjang sisi yang sama (${known.get(key)} dan ${ref.value} m).`);
      }
      known.set(key, ref.value);
      result.push({ label, unit: "m", nodes: [a, b], evaluate: (p, g) => length(a, b, p, g) - ref.value });
    } else if (ref.kind === "equalLength") {
      const other = faceOf(ref.other);
      const c = corner(other, ref.otherAt), d = corner(other, (ref.otherAt + 1) % other.corners.length);
      result.push({ label: `${label} = K${other.id} S${ref.otherAt + 1}`, unit: "m", nodes: [a, b, c, d],
        evaluate: (p, g) => length(a, b, p, g) + length(c, d, p, g, -1) });
    } else if (ref.kind === "angle") {
      if (!(ref.value > 0 && ref.value < 360)) throw new Error(`Sudut K${f.id}-${i + 1} tidak valid.`);
      const prev = corner(f, (i + n - 1) % n);
      result.push({ label: `Sudut K${f.id}-${i + 1}`, unit: "°", nodes: [prev, a, b],
        evaluate: (p, g) => interior(prev, a, b, f.sign, p, g) - ref.value });
    } else if (ref.kind === "control" || ref.kind === "fixed") {
      if (ref.xy.length !== 2 || !ref.xy.every(Number.isFinite)) throw new Error("Koordinat kontrol tidak valid.");
      for (const axis of [0, 1]) result.push({ label: `K${f.id}-${i + 1} ${axis ? "Y" : "X"}`, unit: "m", nodes: [a],
        evaluate: (p, g) => { g.set(2 * a + axis, 1); return p[a][axis] - ref.xy[axis]; } });
    } else throw new Error("Jenis referensi tidak dikenal.");
  }
  for (const { id, corners } of faces) {
    const sides = corners.map((a, i) => known.get(edgeKey(a, corners[(i + 1) % corners.length])) ?? 0);
    if (!sides.every(Boolean)) continue;
    const s = sides.reduce((a, b) => a + b, 0) / 2;
    if (sides.some((v) => v >= s)) throw new Error(`K${id}: panjang sisi tidak dapat menutup poligon.`);
    // Heron (triangle) / Brahmagupta upper bound (any simple quadrilateral).
    if (sides.length === 3 || sides.length === 4) {
      const limit = Math.sqrt(sides.reduce((v, x) => v * (s - x), sides.length === 3 ? s : 1));
      if (targets[id] > limit + tolerance["m²"] || (sides.length === 3 && targets[id] < limit - tolerance["m²"])) {
        throw new Error(`Konflik K${id}: sisi tersebut memberi luas ${sides.length === 4 ? "maksimum " : ""}${limit.toFixed(6)} m², acuan ${targets[id]} m².`);
      }
    }
  }
  for (const { a, b, node } of junctions) {
    result.push({ label: `Simpang ${node + 1}`, unit: "m", nodes: [a, b, node], evaluate: (p, g) => {
      // Signed distance to the supporting line. The along-line coordinate is free.
      const d = distance(p[a], p[b]);
      const nx = (p[a][1] - p[b][1]) / d, ny = (p[b][0] - p[a][0]) / d;
      const x = p[node][0] - p[a][0], y = p[node][1] - p[a][1];
      const t = (x * ny - y * nx) / d;
      add(g, node, nx, ny);
      add(g, a, (t - 1) * nx, (t - 1) * ny);
      add(g, b, -t * nx, -t * ny);
      return nx * x + ny * y;
    } });
  }
  return result;
}

/** Soft metric for displacement and changes to oriented edge vectors. Both
 * are relative to the RMS edge length, weighted by observed stroke support.
 * The graph Laplacian couples unconstrained neighbors to moving nodes. */
function whitening(faces: Face[], nodes: number[], index: Map<number, number>, base: XY[]) {
  const h = Matrix.zeros(nodes.length, nodes.length);
  for (const f of faces) {
    const n = f.nodes.length;
    const sumSquares = f.nodes.reduce((s, a, i) => s + distance(base[a], base[f.nodes[(i + 1) % n]]) ** 2, 0);
    const w = f.quality / sumSquares;
    f.nodes.forEach((node, i) => {
      const a = index.get(node)!, b = index.get(f.nodes[(i + 1) % n])!;
      h.set(a, a, h.get(a, a) + 3 * w);
      h.set(a, b, h.get(a, b) - w);
      h.set(b, a, h.get(b, a) - w);
    });
  }
  // H = LLᵀ. Forward-substitution on L gives the whitening transform L⁻ᵀ.
  const l = new CholeskyDecomposition(h).lowerTriangularMatrix;
  const w = Matrix.eye(nodes.length);
  for (let i = 0; i < nodes.length; i++) {
    for (let j = 0; j < i; j++) if (l.get(i, j)) {
      for (let k = 0; k <= j; k++) w.set(i, k, w.get(i, k) - l.get(i, j) * w.get(j, k));
    }
    w.mulRow(i, 1 / l.get(i, i));
  }
  return w.transpose();
}

function evaluate(rows: Equation[], xy: XY[]) {
  let norm = 0, worst = 0;
  const errors = rows.map(({ evaluate, label, unit }) => {
    const gradient: Gradient = new Map();
    const value = evaluate(xy, gradient);
    let sum = 0;
    for (const v of gradient.values()) sum += v * v;
    const scale = Math.sqrt(sum) || 1;
    norm += (value / scale) ** 2;
    worst = Math.max(worst, Math.abs(value) / tolerance[unit]);
    return { label, unit, value, gradient, scale };
  });
  return { errors, norm, worst };
}

/** Solve both projections. On a large independent set of area constraints
 * the dual system has far fewer columns. Accept this faster path only with
 * stable Cholesky pivots and a checked solution of the original equations.
 * Redundant or ill-conditioned ties go directly back to the SVD. */
function project(j: Matrix, rhs: Matrix) {
  if (j.rows >= 24 && j.rows <= j.columns) {
    const jt = j.transpose();
    const factor = new CholeskyDecomposition(j.mmul(jt));
    const diagonal = factor.lowerTriangularMatrix.diag();
    if (factor.isPositiveDefinite() && Math.min(...diagonal) > 1e-5 * Math.max(...diagonal)) {
      const result = jt.mmul(factor.solve(rhs));
      if (j.mmul(result).sub(rhs).norm() <= 1e-11 * rhs.norm()) return result;
    }
  }
  return pseudoInverse(j, 1e-12).mmul(rhs);
}

function solveComponent(faces: Face[], rows: Equation[], xy: XY[]) {
  const initial = evaluate(rows, xy);
  if (initial.worst <= 1) return 0;
  const nodes = [...new Set(faces.flatMap((f) => f.nodes))];
  const index = new Map(nodes.map((node, i) => [node, i]));
  const n = nodes.length;
  const base = nodes.map((node) => xy[node]);
  const w = whitening(faces, nodes, index, xy);
  const valid = () => faces.every((f) => f.sign * signedPixelArea(f.nodes.map((a) => xy[a])) > 0);
  let best = initial, iterations = 0;
  // A cyclic quadrilateral at its maximum area has a rank-deficient
  // first-order model. Try both small shear directions if that step stalls.
  for (const shear of [0, 0.01, -0.01]) {
    nodes.forEach((node, i) => { xy[node] = [base[i][0] + shear * (base[i][1] - base[0][1]), base[i][1]]; });
    let state = evaluate(rows, xy);
    for (let iter = 0; iter < 80 && Number.isFinite(state.norm); iter++) {
      if (state.worst <= 1) return iterations;
      iterations++;
      // Equality-constrained SQP: min ||Lᵀ(x + step - base)||² subject
      // to J step = -residual. Truncated SVD handles redundant field ties.
      const j = Matrix.zeros(rows.length, 2 * n), rhs = Matrix.zeros(rows.length, 2);
      state.errors.forEach(({ value, gradient, scale }, r) => {
        let shift = 0;
        for (const [column, derivative] of gradient) {
          const node = Math.floor(column / 2), k = index.get(node)!, axis = column % 2;
          const g = derivative / scale;
          shift += g * (xy[node][axis] - base[k][axis]);
          for (let t = k; t < n; t++) j.set(r, axis * n + t, j.get(r, axis * n + t) + g * w.get(k, t));
        }
        rhs.set(r, 0, shift - value / scale);
        rhs.set(r, 1, -value / scale);
      });
      const solution = project(j, rhs);
      const dx = w.mmul(solution.subMatrix(0, n - 1, 0, 1));
      const dy = w.mmul(solution.subMatrix(n, 2 * n - 1, 0, 1));
      const before = nodes.map((k) => xy[k]);
      let improved = false;
      // Backtrack for inversion/overshoot. Column 1 is a pure feasibility
      // restoration step if the minimum-deformation projection stalls.
      for (const col of [0, 1]) {
        for (let step = 1; step >= 1 / 1024; step /= 2) {
          nodes.forEach((node, i) => {
            const origin = col === 0 ? base[i] : before[i];
            xy[node] = [before[i][0] + step * (origin[0] - before[i][0] + dx.get(i, col)),
              before[i][1] + step * (origin[1] - before[i][1] + dy.get(i, col))];
          });
          if (!valid()) continue;
          const trial = evaluate(rows, xy);
          if (trial.worst <= 1 || trial.norm < state.norm * (1 - 1e-6)) {
            state = trial;
            if (state.norm < best.norm) best = state;
            improved = true;
            break;
          }
        }
        if (improved) break;
      }
      if (!improved) break;
    }
    if (state.worst <= 1) return iterations;
  }
  const problem = best.errors.sort((a, b) => Math.abs(b.value / b.scale) - Math.abs(a.value / a.scale))[0];
  throw new Error(`Konflik atau solusi belum konvergen: ${problem.label}, residual ${problem.value.toPrecision(5)} ${problem.unit}. Periksa referensi dan batas.`);
}

export function adjustNetwork(faces: Face[], junctions: Junction[], xy: XY[], targets: Record<number, number>, refs: Observation[]) {
  const rows = equations(faces, junctions, targets, refs);
  // Skip factorization altogether for global-only and already feasible networks.
  let iterations = 0;
  if (evaluate(rows, xy).worst > 1) {
    const parent = xy.map((_, i) => i);
    function root(i: number) {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    }
    for (const { nodes } of [...faces, ...rows]) for (const node of nodes) parent[root(node)] = root(nodes[0]);
    const groups = new Map<number, { faces: Face[]; rows: Equation[] }>();
    for (const face of faces) {
      const key = root(face.nodes[0]);
      if (!groups.has(key)) groups.set(key, { faces: [], rows: [] });
      groups.get(key)!.faces.push(face);
    }
    for (const row of rows) groups.get(root(row.nodes[0]))!.rows.push(row);
    for (const group of groups.values()) iterations += solveComponent(group.faces, group.rows, xy);
  }
  const final = evaluate(rows, xy);
  if (!(final.worst <= 1)) throw new Error("Penyesuaian tidak memenuhi seluruh referensi.");
  const residuals: Residual[] = final.errors.map(({ label, value, unit }) => ({ label, value, unit }));
  return { residuals, iterations };
}
