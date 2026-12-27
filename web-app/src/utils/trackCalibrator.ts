import type { SavedTrack, GateLine, TrackTurn } from './trackManager';
import type { TrackPoint } from './telemetryParser';
import { detectLaps, generateGateLine } from './lapTimer';
import type { GateDef } from './lapTimer';

export interface CalibrationOptions {
  /** Shift entire track rigidly to match GPS trajectory cloud (fixes satellite tile offset) */
  globalShift: boolean;
  /** Re-center S/F and turn entry/exit gates onto the mean racing line and align bearings perpendicular */
  alignGates: boolean;
  /** Snap turn apex pins to the tightest inner cornering envelope from logged passes */
  snapApexes: boolean;
  /** Maximum global shift search radius in meters (default: 20m) */
  maxGlobalShiftMeters?: number;
}

export interface TurnCalibrationDetail {
  turnId: string;
  turnNumber: number;
  name: string;
  passCount: number;
  entryShiftMeters: number;
  apexShiftMeters: number;
  exitShiftMeters: number;
  aligned: boolean;
}

export interface CalibrationReport {
  pointsUsed: number;
  globalShiftMeters: number;
  globalShiftBearingDeg: number;
  globalShiftCompass: string;
  globalShiftLat: number;
  globalShiftLng: number;
  sfAligned: boolean;
  sfShiftMeters: number;
  sfNewBearing: number;
  turnsTotal: number;
  turnsAligned: number;
  lapsBefore: number;
  lapsAfter: number;
  perTurnDetails: TurnCalibrationDetail[];
}

export interface CalibrationResult {
  calibratedTrack: SavedTrack;
  report: CalibrationReport;
}

interface LocalPoint {
  x: number; // East meters
  y: number; // North meters
  lat: number;
  lng: number;
  speedKmH: number;
  timeMs: number;
  headingDeg: number; // 0 = North, 90 = East
  curvature: number;  // signed rad/m (+ = right turn, - = left turn)
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const METERS_PER_DEG_LAT = 111320;

function createLocalProjection(refLat: number, refLng: number) {
  const cosLat = Math.cos(refLat * DEG_TO_RAD);
  const metersPerDegLng = METERS_PER_DEG_LAT * cosLat;

  return {
    toXY(lng: number, lat: number): { x: number; y: number } {
      return {
        x: (lng - refLng) * metersPerDegLng,
        y: (lat - refLat) * METERS_PER_DEG_LAT,
      };
    },
    toLngLat(x: number, y: number): [number, number] {
      return [
        refLng + x / metersPerDegLng,
        refLat + y / METERS_PER_DEG_LAT,
      ];
    },
  };
}

function normalizeAngle360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function angleDiffDeg(a: number, b: number): number {
  let d = ((a - b + 540) % 360) - 180;
  if (d < -180) d += 360;
  return d;
}

function circularMeanDeg(angles: number[]): number {
  if (angles.length === 0) return 0;
  let sinSum = 0;
  let cosSum = 0;
  for (const a of angles) {
    sinSum += Math.sin(a * DEG_TO_RAD);
    cosSum += Math.cos(a * DEG_TO_RAD);
  }
  return normalizeAngle360(Math.atan2(sinSum, cosSum) * RAD_TO_DEG);
}

function bearingToCompass(deg: number): string {
  const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  const idx = Math.round(normalizeAngle360(deg) / 45) % 8;
  return dirs[idx];
}

function countRegularLaps(track: SavedTrack, points: TrackPoint[]): number {
  if (points.length < 10) return 0;
  const sfGate: GateDef = {
    id: 'sf',
    line: generateGateLine(
      track.startFinish.centerLngLat,
      track.startFinish.bearing,
      track.startFinish.widthMeters
    ),
    bearing: track.startFinish.bearing,
    widthMeters: track.startFinish.widthMeters,
  };

  // Split into individual sessions on large time gaps (> 2 min) or backward timestamp jumps
  // so multi-session calibrations sum true per-session laps without creating fake gap laps.
  const chunks: TrackPoint[][] = [];
  let current: TrackPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!(p.time instanceof Date) || isNaN(p.time.getTime())) continue;
    if (current.length > 0) {
      const dt = p.time.getTime() - current[current.length - 1].time.getTime();
      if (dt < 0 || dt > 120000) {
        if (current.length >= 10) chunks.push(current);
        current = [p];
        continue;
      }
    }
    current.push(p);
  }
  if (current.length >= 10) chunks.push(current);

  let totalRegular = 0;
  for (const chunk of chunks) {
    const laps = detectLaps(chunk, sfGate);
    totalRegular += laps.filter(l => l.lapType === 'regular' && l.lapNumber > 0).length;
  }
  return totalRegular;
}

/**
 * Converts raw TrackPoints into a local flat-Earth meter trajectory with
 * computed headings and smoothed signed curvature.
 */
function buildLocalTrajectory(
  rawPoints: TrackPoint[],
  proj: ReturnType<typeof createLocalProjection>
): LocalPoint[] {
  // Filter to valid moving points (>= 15 km/h excludes stationary pit/paddock drift)
  const valid = rawPoints.filter(
    p =>
      p.time instanceof Date &&
      !isNaN(p.time.getTime()) &&
      isFinite(p.lat) &&
      isFinite(p.lng) &&
      (p.speedKmH ?? 0) >= 15
  );
  if (valid.length < 5) return [];

  const pts: LocalPoint[] = valid.map(p => {
    const { x, y } = proj.toXY(p.lng, p.lat);
    return {
      x,
      y,
      lat: p.lat,
      lng: p.lng,
      speedKmH: p.speedKmH || 0,
      timeMs: p.time.getTime(),
      headingDeg: 0,
      curvature: 0,
    };
  });

  // Compute headings (0 = North, 90 = East)
  for (let i = 0; i < pts.length; i++) {
    const prev = pts[Math.max(0, i - 1)];
    const next = pts[Math.min(pts.length - 1, i + 1)];
    const dx = next.x - prev.x;
    const dy = next.y - prev.y;
    if (dx * dx + dy * dy > 0.01) {
      pts[i].headingDeg = normalizeAngle360(Math.atan2(dx, dy) * RAD_TO_DEG);
    } else if (i > 0) {
      pts[i].headingDeg = pts[i - 1].headingDeg;
    }
  }

  // Compute smoothed signed curvature (+ = turning right / clockwise, - = turning left / CCW)
  const WINDOW = 3;
  for (let i = WINDOW; i < pts.length - WINDOW; i++) {
    const pA = pts[i - WINDOW];
    const pB = pts[i + WINDOW];
    // Skip across time gaps (> 3 seconds) or session boundaries
    const dt = pB.timeMs - pA.timeMs;
    if (dt < 0 || dt > 3000) continue;
    const dist = Math.hypot(pB.x - pA.x, pB.y - pA.y);
    if (dist < 2) continue;
    const dHeading = angleDiffDeg(pB.headingDeg, pA.headingDeg);
    pts[i].curvature = (dHeading * DEG_TO_RAD) / dist;
  }

  return pts;
}

/**
 * Downsamples local trajectory spatially (~2.5m spacing) for fast global offset search.
 */
function buildSpatialCloud(pts: LocalPoint[], minSpacingM = 2.5, maxPoints = 2000): { x: number; y: number }[] {
  if (pts.length === 0) return [];
  const cloud: { x: number; y: number }[] = [{ x: pts[0].x, y: pts[0].y }];
  let lastX = pts[0].x;
  let lastY = pts[0].y;
  const minSq = minSpacingM * minSpacingM;

  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - lastX;
    const dy = pts[i].y - lastY;
    if (dx * dx + dy * dy >= minSq) {
      cloud.push({ x: pts[i].x, y: pts[i].y });
      lastX = pts[i].x;
      lastY = pts[i].y;
    }
  }

  if (cloud.length <= maxPoints) return cloud;
  const stride = Math.ceil(cloud.length / maxPoints);
  return cloud.filter((_, idx) => idx % stride === 0);
}

/**
 * Step 1: Finds the optimal global 2D translation (dx, dy in meters) that aligns
 * the track's anchor points (S/F + turn gates + apexes) onto the logged GPS cloud.
 */
function findGlobalShift(
  anchors: { x: number; y: number; weight: number }[],
  cloud: { x: number; y: number }[],
  maxShiftM: number
): { dx: number; dy: number } {
  if (anchors.length === 0 || cloud.length === 0) return { dx: 0, dy: 0 };

  const TRUNC_SQ = 25 * 25; // cap per-anchor cost at 25m^2 so outliers don't pull the fit

  const scoreShift = (dx: number, dy: number): number => {
    let total = 0;
    for (let a = 0; a < anchors.length; a++) {
      const ax = anchors[a].x + dx;
      const ay = anchors[a].y + dy;
      let minSq = TRUNC_SQ;
      for (let c = 0; c < cloud.length; c++) {
        const ddx = cloud[c].x - ax;
        const ddy = cloud[c].y - ay;
        const dSq = ddx * ddx + ddy * ddy;
        if (dSq < minSq) minSq = dSq;
      }
      total += minSq * anchors[a].weight;
    }
    // Tiny regularization favoring smaller shifts when scores are tied
    return total + 0.001 * (dx * dx + dy * dy);
  };

  // Coarse grid search: 2m step
  let bestDx = 0;
  let bestDy = 0;
  let bestScore = scoreShift(0, 0);

  const coarseStep = 2.0;
  for (let dx = -maxShiftM; dx <= maxShiftM; dx += coarseStep) {
    for (let dy = -maxShiftM; dy <= maxShiftM; dy += coarseStep) {
      if (dx * dx + dy * dy > maxShiftM * maxShiftM) continue;
      const s = scoreShift(dx, dy);
      if (s < bestScore) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Fine grid search around coarse optimum: 0.25m step
  const fineRadius = 2.25;
  const fineStep = 0.25;
  const centerDx = bestDx;
  const centerDy = bestDy;
  for (let dx = centerDx - fineRadius; dx <= centerDx + fineRadius; dx += fineStep) {
    for (let dy = centerDy - fineRadius; dy <= centerDy + fineRadius; dy += fineStep) {
      const s = scoreShift(dx, dy);
      if (s < bestScore) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  return { dx: bestDx, dy: bestDy };
}

/**
 * Step 2: Re-centers a gate onto the mean trajectory crossing point and sets its
 * bearing to the median travel direction (so generateGateLine draws it perpendicular).
 */
function alignGateToTrajectory(
  gate: GateLine,
  pts: LocalPoint[],
  proj: ReturnType<typeof createLocalProjection>,
  searchRadiusM = 18
): { gate: GateLine; passCount: number; shiftMeters: number; aligned: boolean } {
  const { x: gx, y: gy } = proj.toXY(gate.centerLngLat[0], gate.centerLngLat[1]);
  const rSq = searchRadiusM * searchRadiusM;

  // Group contiguous runs of points within searchRadiusM as distinct passes
  const runs: LocalPoint[][] = [];
  let currentRun: LocalPoint[] = [];

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dSq = (p.x - gx) * (p.x - gx) + (p.y - gy) * (p.y - gy);
    if (dSq <= rSq) {
      if (
        currentRun.length > 0 &&
        Math.abs(p.timeMs - currentRun[currentRun.length - 1].timeMs) > 4000
      ) {
        runs.push(currentRun);
        currentRun = [p];
      } else {
        currentRun.push(p);
      }
    } else if (currentRun.length > 0) {
      runs.push(currentRun);
      currentRun = [];
    }
  }
  if (currentRun.length > 0) runs.push(currentRun);

  if (runs.length === 0) {
    return { gate, passCount: 0, shiftMeters: 0, aligned: false };
  }

  // For each pass, pick the single point closest to the gate center
  const closestPts: LocalPoint[] = runs.map(run => {
    let best = run[0];
    let bestD = Infinity;
    for (const p of run) {
      const d = (p.x - gx) * (p.x - gx) + (p.y - gy) * (p.y - gy);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    return best;
  });

  // Anchor travel direction on the pass closest to the gate center so parallel
  // opposite-direction track segments (e.g. hairpin return straights) are rejected.
  const sortedByDist = [...closestPts].sort(
    (a, b) =>
      (a.x - gx) * (a.x - gx) + (a.y - gy) * (a.y - gy) -
      ((b.x - gx) * (b.x - gx) + (b.y - gy) * (b.y - gy))
  );
  const anchorHeading = sortedByDist[0].headingDeg;
  let validPasses = closestPts.filter(
    p => Math.abs(angleDiffDeg(p.headingDeg, anchorHeading)) <= 65
  );
  if (validPasses.length === 0) validPasses = closestPts;

  // Filter out very slow out/in-lap passes if we have enough normal-speed passes
  if (validPasses.length >= 3) {
    const sortedSpeeds = [...validPasses].map(p => p.speedKmH).sort((a, b) => a - b);
    const medianSpeed = sortedSpeeds[Math.floor(sortedSpeeds.length / 2)];
    const fastPasses = validPasses.filter(p => p.speedKmH >= medianSpeed * 0.45);
    if (fastPasses.length >= 2) validPasses = fastPasses;
  }

  // Compute mean position & circular mean heading
  const meanX = validPasses.reduce((s, p) => s + p.x, 0) / validPasses.length;
  const meanY = validPasses.reduce((s, p) => s + p.y, 0) / validPasses.length;
  const meanHeading = Math.round(circularMeanDeg(validPasses.map(p => p.headingDeg))) % 360;

  const shiftMeters = Math.hypot(meanX - gx, meanY - gy);
  const newCenter = proj.toLngLat(meanX, meanY);

  return {
    gate: {
      ...gate,
      centerLngLat: newCenter,
      bearing: meanHeading,
    },
    passCount: validPasses.length,
    shiftMeters,
    aligned: true,
  };
}

/**
 * Extracts per-pass sub-trajectories between a turn's entry gate and exit gate.
 */
function extractTurnPasses(
  turn: TrackTurn,
  pts: LocalPoint[],
  proj: ReturnType<typeof createLocalProjection>
): LocalPoint[][] {
  const entryXY = proj.toXY(turn.entryGate.centerLngLat[0], turn.entryGate.centerLngLat[1]);
  const exitXY = proj.toXY(turn.exitGate.centerLngLat[0], turn.exitGate.centerLngLat[1]);
  const entryRad = Math.max(turn.entryGate.widthMeters * 0.75, 14);
  const exitRad = Math.max(turn.exitGate.widthMeters * 0.75, 14);

  const passes: LocalPoint[][] = [];
  let inTurnStartIdx = -1;

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const dEntry = Math.hypot(p.x - entryXY.x, p.y - entryXY.y);
    const dExit = Math.hypot(p.x - exitXY.x, p.y - exitXY.y);

    if (inTurnStartIdx === -1) {
      if (
        dEntry <= entryRad &&
        Math.abs(angleDiffDeg(p.headingDeg, turn.entryGate.bearing)) <= 75
      ) {
        inTurnStartIdx = i;
      }
    } else {
      // Abort if time gap, backward jump, or turn duration exceeds 25 seconds
      const elapsed = p.timeMs - pts[inTurnStartIdx].timeMs;
      if (elapsed < 0 || elapsed > 25000) {
        inTurnStartIdx = -1;
        continue;
      }
      if (
        i - inTurnStartIdx >= 4 &&
        dExit <= exitRad &&
        Math.abs(angleDiffDeg(p.headingDeg, turn.exitGate.bearing)) <= 75
      ) {
        passes.push(pts.slice(inTurnStartIdx, i + 1));
        inTurnStartIdx = -1;
      }
    }
  }

  return passes;
}

/**
 * Step 3: Snaps a turn's apex pin to the tightest inner-curb line observed across
 * all passes through the turn (combining curvature peak, min-speed, and inner envelope).
 */
function snapTurnApex(
  turn: TrackTurn,
  passes: LocalPoint[][],
  proj: ReturnType<typeof createLocalProjection>
): { apexLngLat: [number, number]; shiftMeters: number; aligned: boolean } {
  const oldXY = proj.toXY(turn.apex.centerLngLat[0], turn.apex.centerLngLat[1]);
  if (passes.length === 0) {
    return { apexLngLat: turn.apex.centerLngLat, shiftMeters: 0, aligned: false };
  }

  const isRight = turn.direction === 'right';
  const sign = isRight ? 1 : -1;

  // For each pass, find the apex point (within middle 15%-85% of pass)
  // prioritizing peak curvature in the turn's direction + low speed
  const passApexes: { x: number; y: number; headingDeg: number; passTimeMs: number }[] = [];

  for (const pass of passes) {
    if (pass.length < 5) continue;
    const startIdx = Math.max(1, Math.floor(pass.length * 0.15));
    const endIdx = Math.min(pass.length - 2, Math.ceil(pass.length * 0.85));
    if (endIdx <= startIdx) continue;

    let maxCurv = 0;
    let minSpd = Infinity;
    let maxSpd = 0;
    for (let i = startIdx; i <= endIdx; i++) {
      const c = Math.max(0, pass[i].curvature * sign);
      if (c > maxCurv) maxCurv = c;
      if (pass[i].speedKmH < minSpd) minSpd = pass[i].speedKmH;
      if (pass[i].speedKmH > maxSpd) maxSpd = pass[i].speedKmH;
    }

    let bestPt = pass[Math.floor((startIdx + endIdx) / 2)];
    let bestScore = -Infinity;
    const spdRange = Math.max(1, maxSpd - minSpd);

    for (let i = startIdx; i <= endIdx; i++) {
      const p = pass[i];
      const curvNorm = maxCurv > 1e-4 ? Math.max(0, p.curvature * sign) / maxCurv : 0;
      const slowNorm = 1 - (p.speedKmH - minSpd) / spdRange;
      // Weight curvature strongly (0.65) and minimum speed (0.35)
      const score = curvNorm * 0.65 + slowNorm * 0.35;
      if (score > bestScore) {
        bestScore = score;
        bestPt = p;
      }
    }

    passApexes.push({
      x: bestPt.x,
      y: bestPt.y,
      headingDeg: bestPt.headingDeg,
      passTimeMs: pass[pass.length - 1].timeMs - pass[0].timeMs,
    });
  }

  if (passApexes.length === 0) {
    return { apexLngLat: turn.apex.centerLngLat, shiftMeters: 0, aligned: false };
  }

  // Compute mean apex and local inward normal (perpendicular right for right turn, left for left turn)
  const meanX = passApexes.reduce((s, p) => s + p.x, 0) / passApexes.length;
  const meanY = passApexes.reduce((s, p) => s + p.y, 0) / passApexes.length;
  const meanHeadingRad = circularMeanDeg(passApexes.map(p => p.headingDeg)) * DEG_TO_RAD;

  // Forward unit vector: (sin(h), cos(h)). Right normal: (cos(h), -sin(h)). Left normal: (-cos(h), sin(h)).
  const inX = isRight ? Math.cos(meanHeadingRad) : -Math.cos(meanHeadingRad);
  const inY = isRight ? -Math.sin(meanHeadingRad) : Math.sin(meanHeadingRad);

  // Rank passes by how far "inside" (toward the inner curb) their apex is
  const ranked = passApexes
    .map(p => ({
      ...p,
      inwardProj: (p.x - meanX) * inX + (p.y - meanY) * inY,
    }))
    .sort((a, b) => b.inwardProj - a.inwardProj);

  // Use the innermost ~25% of passes (at least 1, at most 3) to avoid a single GPS glitch outlier
  const topCount = Math.min(3, Math.max(1, Math.ceil(ranked.length * 0.25)));
  const innerSlice = ranked.slice(0, topCount);

  const apexX = innerSlice.reduce((s, p) => s + p.x, 0) / innerSlice.length;
  const apexY = innerSlice.reduce((s, p) => s + p.y, 0) / innerSlice.length;

  const shiftMeters = Math.hypot(apexX - oldXY.x, apexY - oldXY.y);
  const newLngLat = proj.toLngLat(apexX, apexY);

  return {
    apexLngLat: newLngLat,
    shiftMeters,
    aligned: true,
  };
}

/**
 * Calibrates a SavedTrack definition against recorded GPS telemetry points.
 */
export function calibrateTrackFromPoints(
  track: SavedTrack,
  rawPoints: TrackPoint[],
  options: CalibrationOptions = {
    globalShift: true,
    alignGates: true,
    snapApexes: true,
  }
): CalibrationResult {
  const refLng = track.startFinish.centerLngLat[0];
  const refLat = track.startFinish.centerLngLat[1];
  const proj = createLocalProjection(refLat, refLng);

  const lapsBefore = countRegularLaps(track, rawPoints);
  const localPts = buildLocalTrajectory(rawPoints, proj);

  if (localPts.length < 20) {
    return {
      calibratedTrack: track,
      report: {
        pointsUsed: localPts.length,
        globalShiftMeters: 0,
        globalShiftBearingDeg: 0,
        globalShiftCompass: 'N',
        globalShiftLat: 0,
        globalShiftLng: 0,
        sfAligned: false,
        sfShiftMeters: 0,
        sfNewBearing: track.startFinish.bearing,
        turnsTotal: track.turns.length,
        turnsAligned: 0,
        lapsBefore,
        lapsAfter: lapsBefore,
        perTurnDetails: [],
      },
    };
  }

  // Deep-clone track geometry so original is never mutated
  let workingTrack: SavedTrack = {
    ...track,
    startFinish: {
      ...track.startFinish,
      centerLngLat: [...track.startFinish.centerLngLat] as [number, number],
    },
    turns: track.turns.map(t => ({
      ...t,
      entryGate: {
        ...t.entryGate,
        centerLngLat: [...t.entryGate.centerLngLat] as [number, number],
      },
      exitGate: {
        ...t.exitGate,
        centerLngLat: [...t.exitGate.centerLngLat] as [number, number],
      },
      apex: {
        ...t.apex,
        centerLngLat: [...t.apex.centerLngLat] as [number, number],
      },
    })),
  };

  // --- STEP 1: GLOBAL RIGID SHIFT ---
  let globalDx = 0;
  let globalDy = 0;
  let globalShiftLat = 0;
  let globalShiftLng = 0;

  if (options.globalShift) {
    const anchors: { x: number; y: number; weight: number }[] = [];
    const sfXY = proj.toXY(workingTrack.startFinish.centerLngLat[0], workingTrack.startFinish.centerLngLat[1]);
    anchors.push({ ...sfXY, weight: 2.0 });

    for (const t of workingTrack.turns) {
      if (t.enabled === false) continue;
      anchors.push({ ...proj.toXY(t.entryGate.centerLngLat[0], t.entryGate.centerLngLat[1]), weight: 1.0 });
      anchors.push({ ...proj.toXY(t.exitGate.centerLngLat[0], t.exitGate.centerLngLat[1]), weight: 1.0 });
      anchors.push({ ...proj.toXY(t.apex.centerLngLat[0], t.apex.centerLngLat[1]), weight: 1.2 });
    }

    const cloud = buildSpatialCloud(localPts, 2.5, 2000);
    const maxShift = options.maxGlobalShiftMeters ?? 20;
    const shift = findGlobalShift(anchors, cloud, maxShift);
    globalDx = shift.dx;
    globalDy = shift.dy;

    const shiftedOrigin = proj.toLngLat(globalDx, globalDy);
    globalShiftLng = shiftedOrigin[0] - refLng;
    globalShiftLat = shiftedOrigin[1] - refLat;

    const applyShift = (lngLat: [number, number]): [number, number] => [
      lngLat[0] + globalShiftLng,
      lngLat[1] + globalShiftLat,
    ];

    workingTrack.startFinish.centerLngLat = applyShift(workingTrack.startFinish.centerLngLat);
    workingTrack.turns = workingTrack.turns.map(t => ({
      ...t,
      entryGate: { ...t.entryGate, centerLngLat: applyShift(t.entryGate.centerLngLat) },
      exitGate: { ...t.exitGate, centerLngLat: applyShift(t.exitGate.centerLngLat) },
      apex: { ...t.apex, centerLngLat: applyShift(t.apex.centerLngLat) },
    }));
  }

  const globalShiftMeters = Math.hypot(globalDx, globalDy);
  const globalShiftBearingDeg = globalShiftMeters > 0.05
    ? Math.round(normalizeAngle360(Math.atan2(globalDx, globalDy) * RAD_TO_DEG))
    : 0;

  // --- STEP 2: ALIGN START/FINISH GATE ---
  let sfAligned = false;
  let sfShiftMeters = 0;

  if (options.alignGates) {
    const sfRes = alignGateToTrajectory(workingTrack.startFinish, localPts, proj, 20);
    workingTrack.startFinish = sfRes.gate;
    sfAligned = sfRes.aligned;
    sfShiftMeters = sfRes.shiftMeters;
  }

  // --- STEP 3: ALIGN TURN GATES & SNAP APEXES ---
  const perTurnDetails: TurnCalibrationDetail[] = [];
  let turnsAligned = 0;

  workingTrack.turns = workingTrack.turns.map(turn => {
    let updatedTurn = { ...turn };
    let entryShift = 0;
    let exitShift = 0;
    let apexShift = 0;
    let gateAligned = false;
    let apexAligned = false;

    if (options.alignGates) {
      const eRes = alignGateToTrajectory(updatedTurn.entryGate, localPts, proj, 18);
      const xRes = alignGateToTrajectory(updatedTurn.exitGate, localPts, proj, 18);
      updatedTurn.entryGate = eRes.gate;
      updatedTurn.exitGate = xRes.gate;
      entryShift = eRes.shiftMeters;
      exitShift = xRes.shiftMeters;
      gateAligned = eRes.aligned || xRes.aligned;
    }

    const passes = extractTurnPasses(updatedTurn, localPts, proj);

    if (options.snapApexes && passes.length > 0) {
      const aRes = snapTurnApex(updatedTurn, passes, proj);
      // Guard against wild jumps (> 25m) caused by chicanes or mis-matched passes
      if (aRes.aligned && aRes.shiftMeters <= 25) {
        updatedTurn.apex = {
          ...updatedTurn.apex,
          centerLngLat: aRes.apexLngLat,
        };
        apexShift = aRes.shiftMeters;
        apexAligned = true;
      }
    }

    const aligned = gateAligned || apexAligned;
    if (aligned) turnsAligned++;

    perTurnDetails.push({
      turnId: updatedTurn.id,
      turnNumber: updatedTurn.turnNumber,
      name: updatedTurn.name,
      passCount: passes.length,
      entryShiftMeters: entryShift,
      apexShiftMeters: apexShift,
      exitShiftMeters: exitShift,
      aligned,
    });

    return updatedTurn;
  });

  const lapsAfter = countRegularLaps(workingTrack, rawPoints);

  return {
    calibratedTrack: workingTrack,
    report: {
      pointsUsed: localPts.length,
      globalShiftMeters,
      globalShiftBearingDeg,
      globalShiftCompass: bearingToCompass(globalShiftBearingDeg),
      globalShiftLat,
      globalShiftLng,
      sfAligned,
      sfShiftMeters,
      sfNewBearing: workingTrack.startFinish.bearing,
      turnsTotal: workingTrack.turns.length,
      turnsAligned,
      lapsBefore,
      lapsAfter,
      perTurnDetails,
    },
  };
}
