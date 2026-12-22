import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const bundle = await build({ stdin: { contents: `
  export * from './src/utils/measurements';
  export * from './src/utils/measurementTopology';
  export * from './src/utils/browserExport';
  export * from './src/utils/clientCad';`, resolveDir: fileURLToPath(new URL('../', import.meta.url)) },
  bundle: true, platform: 'node', format: 'cjs', write: false });
const mod = { exports: {} };
new Function('module', 'exports', 'require', bundle.outputFiles[0].text)(mod, mod.exports, createRequire(import.meta.url));
const { measure, buildMesh, moveSharedCorners, EMPTY_SETTINGS, exportMeasurement, exportInBrowser, readMetricDxf } = mod.exports;
const dir = process.env.DIGITASI_BENCH_DIR;
const close = (actual, target, tol = 1e-7) => assert.ok(Math.abs(actual-target) <= tol, `${actual} != ${target} ± ${tol}`);
const sources = (rings) => rings.map((pixel_points, i) => ({ id: i+1, pixel_points }));
const edges = (ring) => ring.map(([x,y],i) => {
  const [u,v] = ring[(i+1)%ring.length]; return Math.hypot(x-u,y-v);
});
const area = (ring) => Math.abs(ring.reduce((sum,[x,y],i) => {
  const [u,v] = ring[(i+1)%ring.length]; return sum + x*v-y*u;
},0))/2;
const lengths = (sides) => sides.flatMap((list,i) => list.flatMap((value,at) => value === null ? [] :
  [{ kind:'length', value, at, parcel:i+1, source:'fixture CAD' }]));
// Intentionally distorted synthetic drawing, not an observation of the user's document.
const image = sources([[[0,0],[69,0],[69,142],[0,142]],[[69,0],[145,0],[145,145],[69,142]]]);
const mesh = buildMesh(image);
const settings = (value, locks = {}, observations = []) => ({ ...EMPTY_SETTINGS, areas:{1:value,...locks}, locks, observations,
  calibration:{ parcelId:1, areaFactor:value/area(image[0].pixel_points) } });
const run = (state) => measure(mesh,state,[0,0]);
const known = [[7,14,7,14],[8,Math.sqrt(200),6,14]];
const supplied = [[6.92,14.15,6.90,14.20],[7.59,14.48,7.54,14.15]];
const states = {
  before:EMPTY_SETTINGS, A:settings(98), B:settings(98,{2:98}), C:settings(98,{2:98},lengths(known)),
  // A separate sensitivity experiment: K1 S3 is withheld, never relaxed by the solver.
  C_partial:settings(98,{2:98},lengths([[supplied[0][0],supplied[0][1],null,supplied[0][3]],supplied[1]])),
  D:settings(147),
};
function payload(result, state, format, parcels = image) {
  return { parcels:parcels.map(({id,pixel_points}) => ({ parcel_id:id,k_id:`K${id}`,pixel_points,attributes:{},
    official_area_m2:state.areas[id],measurement:exportMeasurement(result.parcels.get(id),state.locks[id]!==undefined||id===state.calibration?.parcelId) })),
    reference_pixel:[0,0],meters_per_pixel:result.scale,area_scale_factor:result.areaFactor,anchor_x:null,anchor_y:null,
    projected_crs:'EPSG:23836',georeferenced:false,export_format:format };
}
function shared(result) {
  const left = result.parcels.get(1), right = result.parcels.get(2);
  assert.deepEqual([left.nodes[1],left.nodes[2]],[right.nodes[0],right.nodes[3]]);
  assert.deepEqual([left.points[1],left.points[2]],[right.points[0],right.points[3]]);
  assert.equal(left.points.length,4); assert.equal(right.points.length,4);
}
test('A. one reference predicts the image area ratio, never the withheld truth', () => {
  const r = run(states.A), actual = r.parcels.get(2).area;
  close(r.areaFactor,98/9798,1e-15); close(r.scale,Math.sqrt(98/9798),1e-15);
  close(actual,98*area(image[1].pixel_points)/9798);
  assert.ok(actual-98 > 10);
  shared(r);
  const compared = run({...states.A,areas:{1:98,2:98}});
  assert.deepEqual(r,compared,'unlocked comparison cannot leak into estimation');
});
test('B. joint area locks move actual coordinates and preserve image pixels and topology', () => {
  const before = structuredClone(image), r = run(states.B);
  assert.deepEqual(image,before); shared(r);
  for (const p of r.parcels.values()) { close(area(p.points),98); assert.notDeepEqual(p.points,p.baseline); }
  assert.notDeepEqual(r.parcels.get(1).lengths,r.parcels.get(2).lengths);
  assert.ok(r.parcels.get(2).verifiedSides.every(v=>!v));
});
test('C. compatible sides, equal areas, different dimensions; conflicting exact inputs fail closed', () => {
  const r = run(states.C); shared(r);
  for (const p of r.parcels.values()) {
    close(area(p.points),98); edges(p.points).forEach((v,i)=>close(v,known[p.id-1][i]));
  }
  assert.throws(()=>run(settings(98,{2:98},lengths(supplied))),/maksimum 97\.948585/);
  assert.throws(()=>run(settings(98,{2:98},lengths([[null,14],[null,null,null,13]]))),/konflik panjang/);
  const partial = run(states.C_partial);
  for (const p of partial.parcels.values()) {
    close(area(p.points),98);
    edges(p.points).forEach((length, i) => {
      const withheld = p.id === 1 && i === 2;
      assert.equal(p.verifiedSides[i], !withheld);
      if (!withheld) close(length, supplied[p.id-1][i], 1e-9);
    });
  }
  shared(partial);
});
test('D. no accumulation, even after multiple scale changes and independent locks', () => {
  const a = run(states.A), d = run(states.D);
  for (const p of d.parcels.values()) {
    const base = a.parcels.get(p.id);
    close(p.area,1.5*base.area);
    p.lengths.forEach((v,i)=>close(v,Math.sqrt(1.5)*base.lengths[i]));
    p.points.forEach((pt,i)=>pt.forEach((v,j)=>close(v,Math.sqrt(1.5)*base.points[i][j])));
  }
  const mixed = run(settings(147,{2:98})); shared(mixed); close(mixed.parcels.get(2).area,98);
  assert.deepEqual(run(states.A),a);
});
test('changing and releasing the reference respects retained locks and shared evidence is counted once', () => {
  const switched = run({...states.B, calibration:{parcelId:2,areaFactor:1}});
  close(switched.areaFactor,98/area(image[1].pixel_points),1e-15);
  close(switched.parcels.get(2).area,98);
  assert.ok(switched.parcels.get(1).area < 90);
  const released = run({...states.B,calibration:null});
  assert.equal(released.source,'luas terkunci');
  close(released.scale,switched.scale,1e-15);
  assert.throws(()=>run({...states.B,locks:{2:97}}),/Kunci luas K2/);
  const observations = lengths([[7,14]]);
  const first = run({...EMPTY_SETTINGS,observations});
  const repeated = run({...EMPTY_SETTINGS,observations:[...observations,{kind:'length',parcel:2,at:3,value:14,source:'surat'}]});
  assert.equal(repeated.scale,first.scale);
  close(first.scale,(7*69+14*142)/(69**2+142**2),1e-15);
  const viaNeighbor = run(settings(98,{},observations)).parcels.get(2);
  assert.deepEqual(viaNeighbor.verifiedSides,[false,false,false,true]);
  assert.ok(viaNeighbor.sources.includes('fixture CAD'));
  const sameCorner = [1,2].map(parcel=>({kind:'control',parcel,at:parcel===1?1:0,xy:[10,15],source:'surat'}));
  assert.equal(run({...EMPTY_SETTINGS,observations:sameCorner}).hasControlPair,false);
});
test('E. actual DXF bytes and GeoJSON coordinates round-trip, no scale twice or CRS by default', async (t) => {
  const report = {};
  if (dir) await mkdir(dir,{recursive:true});
  for (const [name,state] of Object.entries(states)) {
    const result = run(state), input = payload(result,state,'dxf');
    const cad = await (await exportInBrowser(input)).blob.text();
    const shapes = readMetricDxf(cad);
    assert.equal(shapes.length,2);
    assert.match(cad,/metode:/); assert.doesNotMatch(cad,/EPSG:23836/);
    const geo = JSON.parse(await (await exportInBrowser({...input,export_format:'geojson'})).blob.text());
    assert.equal(geo.crs,null);
    let maxArea = 0, maxEdge = 0;
    for (const [i,shape] of shapes.entries()) {
      const p = result.parcels.get(i+1);
      const exported = geo.features[i];
      assert.equal(shape.layer,`PARCEL_K${i+1}`);
      assert.deepEqual(shape.points,p.points);
      assert.deepEqual(exported.geometry.coordinates[0],[...p.points,p.points[0]]);
      close(exported.properties.luas_m2,p.area);
      maxArea = Math.max(maxArea,Math.abs(area(shape.points)-p.area));
      edges(shape.points).forEach((v,j)=>{ maxEdge=Math.max(maxEdge,Math.abs(v-p.lengths[j])); });
    }
    assert.ok(maxArea<=0.001 && maxEdge<1e-8);
    const single = await exportInBrowser({...input,parcels:input.parcels.slice(1)});
    assert.deepEqual(readMetricDxf(await single.blob.text())[0].points,shapes[1].points);
    report[name] = {...result,parcels:[...result.parcels.values()],maxArea,maxEdge};
    if (dir) {
      await writeFile(join(dir,`${name}.dxf`),cad);
      await writeFile(join(dir,`${name}.json`),JSON.stringify(input));
    }
    t.diagnostic(JSON.stringify({name,scale:result.scale,areaFactor:result.areaFactor,iterations:result.iterations,
      parcels:report[name].parcels.map(({points,area,lengths})=>({points,area,lengths})),maxArea,maxEdge}));
  }
  if (dir) await writeFile(join(dir,'benchmark.json'),JSON.stringify(report,null,2));
  const bad = payload(run(states.B),states.B,'dxf');
  bad.parcels[1].measurement.area += 0.0009;
  await assert.rejects(exportInBrowser(bad),/tidak konsisten/);
  const split = payload(run(states.B),states.B,'geojson');
  const right = split.parcels[1].measurement;
  right.nodes = right.nodes.map(n=>n+10);
  right.points = right.points.map(([x,y])=>[x+1,y]);
  await assert.rejects(exportInBrowser(split),/Simpul batas/);
});
test('T junctions preserve split edge incidence, ring winding, and sliding along the host', async () => {
  const data = sources([[[0,0],[100,0],[100,200],[0,200]],[[100,100],[180,100],[180,0],[100,0]],[[100,100],[180,100],[180,200],[100,200]]]);
  const network = buildMesh(data);
  const state = settings(200,{2:84,3:77});
  const r = measure(network,state,[0,0]);
  const [a,b,c] = [...r.parcels.values()];
  assert.deepEqual(a.points.slice(1,4),[b.points[3],b.points[0],c.points[3]]);
  close(a.lengths[1],b.lengths[3]+c.lengths[3]);
  close(a.area,200); close(b.area,84); close(c.area,77);
  const exported = await exportInBrowser(payload(r,state,'dxf',data));
  assert.equal(readMetricDxf(await exported.blob.text())[0].points.length,5);
  const host = payload(r,state,'geojson',data);
  host.parcels = host.parcels.slice(0,1);
  await exportInBrowser(host);
  const measured = host.parcels[0].measurement;
  measured.points[2][0] += 0.0001;
  measured.area = area(measured.points);
  measured.lengths[1] = edges(measured.points).slice(1,3).reduce((a,b)=>a+b);
  host.parcels[0].official_area_m2 = measured.area;
  await assert.rejects(exportInBrowser(host),/kelurusan/);
  const moved = moveSharedCorners(network,1,[[0,0],[101,0],[101,200],[0,200]]);
  assert.deepEqual(moved.get(2)[0],[101,100]); assert.deepEqual(moved.get(2)[0],moved.get(3)[0]);
});
test('dependent staggered junctions follow a shared drag independent of parcel order', () => {
  const rectangle=(l,t,r,b)=>[[l,t],[r,t],[r,b],[l,b]];
  const data=sources([rectangle(0,0,100,40),rectangle(0,40,100,100),rectangle(100,0,200,60),rectangle(100,60,200,100)]);
  for (const parcels of [data,[...data].reverse()]) {
    const mesh=buildMesh(parcels);
    assert.equal(mesh.junctions.length,2);
    const moved=moveSharedCorners(mesh,1,[[0,0],[110,0],[100,40],[0,40]]);
    assert.deepEqual(moved.get(1)[2],[106,40]);
    assert.deepEqual(moved.get(4)[0],[104,60]);
    const network=buildMesh(parcels.map(({id})=>({id,pixel_points:moved.get(id)})));
    assert.equal(network.junctions.length,2);
    const r=measure(network,{...EMPTY_SETTINGS,mapScale:0.1},[0,0]);
    close([...r.parcels.values()].reduce((a,p)=>a+p.area,0),200);
    assert.throws(()=>moveSharedCorners(mesh,1,[[0,0],[100,0],[101,40],[0,40]]),/Simpang batas/);
  }
});
test('large controls, angles, fixed nodes, equal area and equal length including redundant observations', async () => {
  const refs = [
    {kind:'control',at:0,xy:[410000,9200000]}, {kind:'control',at:1,xy:[410000,9200007]},
    {kind:'fixed',at:2,xy:[410014,9200007]}, {kind:'angle',at:1,value:90},
    {kind:'equalArea',other:2},{kind:'equalLength',at:0,other:2,otherAt:0},
  ].map(o=>({...o,parcel:1,source:'test'}));
  const state = settings(98,{},refs), r = run(state); shared(r);
  close(r.parcels.get(2).area,98); close(r.parcels.get(2).lengths[0],7);
  assert.equal(r.hasControlPair,true);
  const placed = {...payload(r,state,'geojson'),anchor_x:r.origin[0],anchor_y:r.origin[1],georeferenced:true};
  await assert.rejects(exportInBrowser(placed),/dua titik kontrol/);
  const verified = {...placed,control_points:r.controlPoints};
  const geo = JSON.parse(await (await exportInBrowser(verified)).blob.text());
  if (dir) { await mkdir(dir,{recursive:true}); await writeFile(join(dir,'controls.json'),JSON.stringify(verified)); }
  assert.equal(geo.crs.properties.name,'EPSG:23836');
  const ring = geo.features[0].geometry.coordinates[0];
  close(ring[2][0],410014); close(ring[2][1],9200007);
  const bad = [...refs,{...refs[0],xy:[410001,9200000]}];
  assert.throws(()=>run(settings(98,{},bad)),/Konflik/);
});
test('reject self-intersection, overlap, containment and newly intersecting adjustments', () => {
  const a = [[0,0],[20,0],[20,20],[0,20]];
  for(const b of [[[5,5],[15,5],[15,15],[5,15]],[[10,10],[25,10],[25,15],[10,15]],[[5,1],[7,5],[7,1],[5,5]],
    [[10,0],[20,10],[10,20],[0,10]]]) {
    assert.throws(()=>measure(buildMesh(sources([a,b])),EMPTY_SETTINGS,[0,0]));
  }
  const separate = buildMesh(sources([a,[[21,0],[41,0],[41,20],[21,20]]]));
  assert.throws(()=>measure(separate,settings(100,{2:400}),[0,0]),/tumpang tindih/);
});
test('map scale, concave parcels and triangles remain distinct, with no forced right angles', () => {
  const data = sources([[[0,0],[100,0],[100,50],[60,30],[0,60]],[[110,0],[175,10],[150,70]]]);
  const network = buildMesh(data);
  const map = measure(network,{...EMPTY_SETTINGS,mapScale:0.12},[0,0]);
  close(map.parcels.get(1).area,area(data[0].pixel_points)*0.12**2);
  const r = measure(network,settings(120,{2:54.34567}),[0,0]);
  close(r.parcels.get(1).area,120); close(r.parcels.get(2).area,54.34567);
  assert.deepEqual([...r.parcels.values()].map(p=>p.points.length),[5,3]);
});

test('connected grid: independent area equations share all boundary nodes', (t) => {
  const w = 10, h = 10, locks = {};
  const data = sources(Array.from({length:w*h},(_,i)=>{
    const x=i%w*100, y=Math.floor(i/w)*100;
    locks[i+1] = 100 + i%4 - 1.5;
    return [[x,y],[x+100,y],[x+100,y+100],[x,y+100]];
  }));
  const start = performance.now(), network = buildMesh(data);
  const r = measure(network,{...EMPTY_SETTINGS,mapScale:0.1,areas:locks,locks},[0,0]);
  assert.equal(network.pixels.length,(w+1)*(h+1));
  for (const p of r.parcels.values()) {
    close(area(p.points),locks[p.id]);
    if (p.id%w) assert.deepEqual(p.points.slice(1,3),[r.parcels.get(p.id+1).points[0],r.parcels.get(p.id+1).points[3]]);
    if (p.id<=w*(h-1)) assert.deepEqual(p.points.slice(2).reverse(),r.parcels.get(p.id+w).points.slice(0,2));
  }
  t.diagnostic(JSON.stringify({count:w*h,ms:performance.now()-start,iterations:r.iterations,maxArea:Math.max(...r.residuals.map(o=>Math.abs(o.value)))}));
});
