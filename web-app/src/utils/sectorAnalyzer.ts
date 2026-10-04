import * as turf from '@turf/turf';
import type { TrackPoint } from './telemetryParser';
import type { Lap } from './lapTimer';
import { generateGateLine } from './lapTimer';
import type { SavedTrack, GateLine } from './trackManager';

export interface SectorMetric {
  sectorIndex: number;          // 0, 1, ...
  sectorNumber: number;         // 1, 2, ...
  name: string;                 // e.g. "Sector 1"
  description: string;          // e.g. "S/F to Turn 2 Entry"
  durationMs: number | null;
  entrySpeedKmH: number;
  exitSpeedKmH: number;
  minSpeedKmH: number;
  maxSpeedKmH: number;
  avgSpeedKmH: number;
  startGate: GateLine;
  endGate: GateLine;
  points: TrackPoint[];
}

export function getTrackSectorGateLines(track: SavedTrack): GateLine[] {
  const gates: GateLine[] = [];
  // Gate 0: S/F Gate
  gates.push(track.startFinish);

  // Split gates from sectors
  (track.sectors || []).forEach(sec => {
    const turn = (track.turns || []).find(t => t.id === sec.turnId);
    if (!turn) return;
    const gate = sec.boundary === 'entry' ? turn.entryGate : turn.exitGate;
    if (gate) {
      gates.push(gate);
    }
  });

  return gates;
}

export function analyzeLapSectors(lap: Lap, track: SavedTrack): SectorMetric[] {
  if (!lap || !lap.points || lap.points.length < 2) return [];

  const splitGateDefs: { name: string; desc: string; gate: GateLine }[] = [];
  
  // Gate 0: S/F
  splitGateDefs.push({
    name: 'S/F',
    desc: 'Start/Finish Line',
    gate: track.startFinish
  });

  // Split gates
  (track.sectors || []).forEach((sec, idx) => {
    const turn = (track.turns || []).find(t => t.id === sec.turnId);
    if (turn) {
      const gate = sec.boundary === 'entry' ? turn.entryGate : turn.exitGate;
      if (gate) {
        splitGateDefs.push({
          name: `Split ${idx + 1}`,
          desc: `T${turn.turnNumber} ${sec.boundary === 'entry' ? 'Entry' : 'Exit'}`,
          gate
        });
      }
    }
  });

  const totalSectors = splitGateDefs.length; // e.g. if 2 split gates, splitGateDefs has 3 gates (S/F, S1, S2). There are 3 sectors.
  if (totalSectors < 1) return [];

  const results: SectorMetric[] = [];

  // Find split points inside lap
  // Gate boundaries:
  // Sector 0: splitGateDefs[0] to splitGateDefs[1] (or back to splitGateDefs[0] if no splits)
  // Sector k: splitGateDefs[k] to splitGateDefs[k+1]
  // Sector last: splitGateDefs[last] to splitGateDefs[0] (S/F)

  // Find crossing indices for each split gate
  const gateCrossings: { index: number; speed: number; time: Date }[] = [];
  gateCrossings.push({ index: 0, speed: lap.points[0].speedKmH, time: lap.points[0].time });

  let searchStartIndex = 1;
  for (let g = 1; g < splitGateDefs.length; g++) {
    const gateGeom = generateGateLine(
      splitGateDefs[g].gate.centerLngLat,
      splitGateDefs[g].gate.bearing,
      splitGateDefs[g].gate.widthMeters
    );

    let found = false;
    for (let i = searchStartIndex; i < lap.points.length; i++) {
      const prev = lap.points[i - 1];
      const curr = lap.points[i];
      const seg = turf.lineString([[prev.lng, prev.lat], [curr.lng, curr.lat]]);
      const inter = turf.lineIntersect(seg, gateGeom);

      if (inter.features.length > 0) {
        const ptPrev = turf.point([prev.lng, prev.lat]);
        const ptCurr = turf.point([curr.lng, curr.lat]);
        const ptInter = inter.features[0];
        const dTot = turf.distance(ptPrev, ptCurr);
        const dInter = turf.distance(ptPrev, ptInter);
        const ratio = dTot > 0 ? Math.min(Math.max(dInter / dTot, 0), 1) : 0;
        const timeMs = prev.time.getTime() + ratio * (curr.time.getTime() - prev.time.getTime());
        const speed = prev.speedKmH + ratio * (curr.speedKmH - prev.speedKmH);

        gateCrossings.push({ index: i, speed, time: new Date(timeMs) });
        searchStartIndex = i + 1;
        found = true;
        break;
      }
    }

    if (!found) {
      // Estimate based on index fraction
      const approxIdx = Math.floor((g / splitGateDefs.length) * lap.points.length);
      gateCrossings.push({
        index: approxIdx,
        speed: lap.points[approxIdx]?.speedKmH || 0,
        time: lap.points[approxIdx]?.time || lap.points[0].time
      });
    }
  }

  // End of lap crossing
  const lastPt = lap.points[lap.points.length - 1];
  gateCrossings.push({
    index: lap.points.length - 1,
    speed: lastPt.speedKmH,
    time: lastPt.time
  });

  // Now construct each sector metric
  for (let s = 0; s < splitGateDefs.length; s++) {
    const startCross = gateCrossings[s];
    const endCross = gateCrossings[s + 1] || gateCrossings[gateCrossings.length - 1];

    const startGate = splitGateDefs[s].gate;
    const endGate = s + 1 < splitGateDefs.length ? splitGateDefs[s + 1].gate : splitGateDefs[0].gate;

    const sectorPts = lap.points.slice(Math.max(0, startCross.index - 1), Math.min(lap.points.length, endCross.index + 1));
    const pts = sectorPts.length > 0 ? sectorPts : [lap.points[startCross.index]];
    const speeds = pts.map(p => p.speedKmH);

    const minSpeed = speeds.length > 0 ? Math.min(...speeds) : 0;
    const maxSpeed = speeds.length > 0 ? Math.max(...speeds) : 0;
    const avgSpeed = speeds.length > 0 ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;

    const sectorName = `Sector ${s + 1}`;
    const startDesc = splitGateDefs[s].desc;
    const endDesc = s + 1 < splitGateDefs.length ? splitGateDefs[s + 1].desc : 'Start/Finish Line';
    const description = `${startDesc} → ${endDesc}`;

    const duration = lap.sectorTimesMs && lap.sectorTimesMs[s] !== undefined 
      ? lap.sectorTimesMs[s] 
      : Math.max(0, endCross.time.getTime() - startCross.time.getTime());

    results.push({
      sectorIndex: s,
      sectorNumber: s + 1,
      name: sectorName,
      description,
      durationMs: duration,
      entrySpeedKmH: startCross.speed,
      exitSpeedKmH: endCross.speed,
      minSpeedKmH: minSpeed,
      maxSpeedKmH: maxSpeed,
      avgSpeedKmH: avgSpeed,
      startGate,
      endGate,
      points: pts
    });
  }

  return results;
}
