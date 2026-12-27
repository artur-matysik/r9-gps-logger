import type { SavedTrack, ReferenceLine } from './trackManager';
import type { TrackPoint } from './telemetryParser';

export interface SessionDriftAlignment {
  /** Which trajectory was rigidly shifted to eliminate cross-day GPS drift */
  target: 'none' | 'reference' | 'session';
  dLat: number;
  dLng: number;
  driftMeters: number;
  dEastMeters: number;
  dNorthMeters: number;
}

const DEG_TO_RAD = Math.PI / 180;
const METERS_PER_DEG_LAT = 111320;

interface XY {
  x: number;
  y: number;
}

function downsampleSpatial(pts: XY[], targetCount = 180): XY[] {
  if (pts.length <= targetCount) return pts;
  // First thin spatially so stationary or slow sections don't dominate
  const out: XY[] = [pts[0]];
  let last = pts[0];
  let totalLen = 0;
  for (let i = 1; i < pts.length; i++) {
    totalLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const minStep = Math.max(8, totalLen / targetCount);
  const minStepSq = minStep * minStep;

  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i].x - last.x;
    const dy = pts[i].y - last.y;
    if (dx * dx + dy * dy >= minStepSq) {
      out.push(pts[i]);
      last = pts[i];
      if (out.length >= targetCount * 1.5) break;
    }
  }
  if (out.length <= targetCount) return out;
  const stride = Math.ceil(out.length / targetCount);
  return out.filter((_, idx) => idx % stride === 0);
}

/**
 * Mean truncated squared distance from `fromPts` (shifted by dx, dy) to nearest point in `toPts`.
 */
function meanTruncatedDistSq(fromPts: XY[], toPts: XY[], dx: number, dy: number, truncSq = 100): number {
  let sum = 0;
  for (let i = 0; i < fromPts.length; i++) {
    const fx = fromPts[i].x + dx;
    const fy = fromPts[i].y + dy;
    let minSq = truncSq;
    for (let j = 0; j < toPts.length; j++) {
      const ddx = toPts[j].x - fx;
      const ddy = toPts[j].y - fy;
      const dSq = ddx * ddx + ddy * ddy;
      if (dSq < minSq) minSq = dSq;
    }
    sum += minSq;
  }
  return fromPts.length > 0 ? sum / fromPts.length : truncSq;
}

/**
 * Computes the single rigid 2D translation (dx, dy) that eliminates cross-day
 * GPS ephemeris drift between the active session and the reference line, while
 * 100% preserving real corner-by-corner racing-line differences.
 *
 * Automatically keeps whichever trajectory sits closer to the calibrated track
 * gates fixed, and rigidly shifts the other to match it.
 */
export function computeSessionDriftAlignment(
  sessionPoints: TrackPoint[],
  referenceLine: ReferenceLine | null | undefined,
  track: SavedTrack | null | undefined,
  maxDriftMeters = 8
): SessionDriftAlignment {
  const NONE: SessionDriftAlignment = {
    target: 'none',
    dLat: 0,
    dLng: 0,
    driftMeters: 0,
    dEastMeters: 0,
    dNorthMeters: 0,
  };

  if (!referenceLine || !referenceLine.points || referenceLine.points.length < 20) {
    return NONE;
  }

  const movingSession = sessionPoints.filter(
    p => isFinite(p.lat) && isFinite(p.lng) && (p.speedKmH ?? 0) >= 20
  );
  if (movingSession.length < 30) return NONE;

  const refLat = referenceLine.points[0].lat;
  const refLng = referenceLine.points[0].lng;
  const cosLat = Math.cos(refLat * DEG_TO_RAD);
  const metersPerDegLng = METERS_PER_DEG_LAT * cosLat;

  const toXY = (lat: number, lng: number): XY => ({
    x: (lng - refLng) * metersPerDegLng,
    y: (lat - refLat) * METERS_PER_DEG_LAT,
  });

  const sessXY = downsampleSpatial(movingSession.map(p => toXY(p.lat, p.lng)), 180);
  const refXY = downsampleSpatial(referenceLine.points.map(p => toXY(p.lat, p.lng)), 180);

  if (sessXY.length < 15 || refXY.length < 15) return NONE;

  // Coarse grid search: shifts moving refXY onto sessXY
  let bestDx = 0;
  let bestDy = 0;
  let bestScore = meanTruncatedDistSq(refXY, sessXY, 0, 0);

  const coarseStep = 1.0;
  const maxSq = maxDriftMeters * maxDriftMeters;
  for (let dx = -maxDriftMeters; dx <= maxDriftMeters; dx += coarseStep) {
    for (let dy = -maxDriftMeters; dy <= maxDriftMeters; dy += coarseStep) {
      if (dx * dx + dy * dy > maxSq) continue;
      const s = meanTruncatedDistSq(refXY, sessXY, dx, dy) + 0.0005 * (dx * dx + dy * dy);
      if (s < bestScore) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  // Fine grid search: 0.15m resolution around coarse optimum
  const centerDx = bestDx;
  const centerDy = bestDy;
  const fineRadius = 1.05;
  const fineStep = 0.15;
  for (let dx = centerDx - fineRadius; dx <= centerDx + fineRadius; dx += fineStep) {
    for (let dy = centerDy - fineRadius; dy <= centerDy + fineRadius; dy += fineStep) {
      const s = meanTruncatedDistSq(refXY, sessXY, dx, dy) + 0.0005 * (dx * dx + dy * dy);
      if (s < bestScore) {
        bestScore = s;
        bestDx = dx;
        bestDy = dy;
      }
    }
  }

  const driftMeters = Math.hypot(bestDx, bestDy);
  if (driftMeters < 0.25) return NONE;

  // Decide whether to shift the reference line onto the active session (default)
  // or shift the active session onto the reference line, based on which one sits
  // closer to the calibrated track gates/apexes.
  let shiftTarget: 'reference' | 'session' = 'reference';

  if (track && track.turns && track.turns.length >= 2) {
    const anchors: XY[] = [
      toXY(track.startFinish.centerLngLat[1], track.startFinish.centerLngLat[0]),
    ];
    for (const t of track.turns) {
      if (t.enabled === false) continue;
      if (t.entryGate?.centerLngLat) anchors.push(toXY(t.entryGate.centerLngLat[1], t.entryGate.centerLngLat[0]));
      if (t.exitGate?.centerLngLat) anchors.push(toXY(t.exitGate.centerLngLat[1], t.exitGate.centerLngLat[0]));
      if (t.apex?.centerLngLat) anchors.push(toXY(t.apex.centerLngLat[1], t.apex.centerLngLat[0]));
    }

    const sessErr = meanTruncatedDistSq(anchors, sessXY, 0, 0, 400);
    const refErr = meanTruncatedDistSq(anchors, refXY, 0, 0, 400);
    if (refErr + 0.5 < sessErr) {
      shiftTarget = 'session';
    }
  }

  const finalDx = shiftTarget === 'reference' ? bestDx : -bestDx;
  const finalDy = shiftTarget === 'reference' ? bestDy : -bestDy;

  return {
    target: shiftTarget,
    dLat: finalDy / METERS_PER_DEG_LAT,
    dLng: finalDx / metersPerDegLng,
    driftMeters: Math.round(driftMeters * 100) / 100,
    dEastMeters: Math.round(finalDx * 100) / 100,
    dNorthMeters: Math.round(finalDy * 100) / 100,
  };
}

/**
 * Rigidly aligns `otherPoints` (from another day/session) onto `basePoints`
 * to eliminate cross-day GPS ephemeris drift before combining multiple sessions
 * for track calibration or satellite alignment.
 */
export function alignSessionPointsToBase(
  basePoints: TrackPoint[],
  otherPoints: TrackPoint[],
  maxDriftMeters = 8
): TrackPoint[] {
  if (basePoints.length < 30 || otherPoints.length < 30) return otherPoints;
  const pseudoRef: ReferenceLine = {
    id: 'other',
    name: 'other',
    createdAt: '',
    points: otherPoints
      .filter(p => isFinite(p.lat) && isFinite(p.lng) && (p.speedKmH ?? 0) >= 20)
      .map(p => ({ lat: p.lat, lng: p.lng, speedKmH: p.speedKmH })),
  };
  if (pseudoRef.points.length < 20) return otherPoints;

  const res = computeSessionDriftAlignment(basePoints, pseudoRef, null, maxDriftMeters);
  if (res.target !== 'reference' || res.driftMeters < 0.25) return otherPoints;

  return otherPoints.map(p => ({
    ...p,
    lat: p.lat + res.dLat,
    lng: p.lng + res.dLng,
  }));
}
