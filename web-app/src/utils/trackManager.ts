import * as turf from '@turf/turf';
import { API_BASE } from './api';

export type TurnDirection = 'left' | 'right';

export interface GateLine {
  centerLngLat: [number, number]; // [lng, lat]
  bearing: number;                // 0 - 359 degrees
  widthMeters: number;            // standard track gate width (default 20m)
}

export interface TrackSector {
  id: string;
  name: string;                   // e.g. "Sector 1", "Sector 2"
  order: number;                  // 1, 2, 3...
  turnId: string;                 // The turn this sector boundary aligns to
  boundary: 'entry' | 'exit';     // Whether sector ends at turn entry or exit gate
}

export interface TrackApex {
  centerLngLat: [number, number]; // [lng, lat] on the curb / apex clipping point
  curbPosition: 'inside_left' | 'inside_right';
  targetRadiusMeters?: number;
  notes?: string;
}

export interface TrackTurn {
  id: string;
  turnNumber: number;             // 1, 2, 3...
  name: string;                   // e.g. "Turn 1"
  direction: TurnDirection;       // 'left' | 'right'
  enabled?: boolean;              // Whether turn is active in analysis and navigation (default: true)
  entryGate: GateLine;            // Gate line marking entry to the turn
  exitGate: GateLine;             // Gate line marking exit from the turn
  apex: TrackApex;                // Defined apex location
}

export interface ReferencePoint {
  lat: number;
  lng: number;
  speedKmH?: number;
  distanceMeters?: number;
  timeMs?: number; // Elapsed milliseconds from start of reference lap
}

export interface ReferenceLine {
  id: string;
  name: string;                   // e.g. "Ideal Line", "Fastest Lap"
  bikeId?: string | null;         // Associated bike ID
  bikeName?: string | null;       // Associated bike display name (e.g. "Yamaha R9"), or null for general/all bikes
  sessionId?: string;             // Source session ID if created from a session lap
  lapNumber?: number;             // Source lap number
  lapTimeMs?: number;
  createdAt: string;
  points: ReferencePoint[];       // Ordered coordinates / points along the track
}

export interface SavedTrack {
  id: string;
  name: string;
  startFinish: GateLine;
  sectors: TrackSector[];
  turns: TrackTurn[];
  referenceLine?: ReferenceLine | null;
  referenceLines?: ReferenceLine[]; // Separation by bike
  mapOffset?: { lat: number; lng: number };
}

const STORAGE_KEY = 'r9_saved_tracks';

/**
 * Normalizes any loaded track data to ensure standard full track schema.
 */
export function normalizeTrack(data: any): SavedTrack {
  const startFinish: GateLine = data.startFinish || {
    centerLngLat: data.centerLngLat || [0, 0],
    bearing: data.bearing || 0,
    widthMeters: data.widthMeters || 20
  };

  const turns: TrackTurn[] = Array.isArray(data.turns)
    ? data.turns.map((t: any, idx: number) => ({
        id: t.id || `turn_${idx + 1}`,
        turnNumber: t.turnNumber ?? idx + 1,
        name: t.name || `Turn ${t.turnNumber ?? idx + 1}`,
        direction: t.direction || 'right',
        enabled: t.enabled !== false,
        entryGate: t.entryGate ? {
          centerLngLat: t.entryGate.centerLngLat || [0, 0],
          bearing: t.entryGate.bearing || 0,
          widthMeters: t.entryGate.widthMeters || 20
        } : { centerLngLat: [0, 0], bearing: 0, widthMeters: 20 },
        exitGate: t.exitGate ? {
          centerLngLat: t.exitGate.centerLngLat || [0, 0],
          bearing: t.exitGate.bearing || 0,
          widthMeters: t.exitGate.widthMeters || 20
        } : { centerLngLat: [0, 0], bearing: 0, widthMeters: 20 },
        apex: t.apex || { centerLngLat: [0, 0], curbPosition: 'inside_right' }
      }))
    : [];

  const sectors: TrackSector[] = Array.isArray(data.sectors)
    ? data.sectors.map((s: any, idx: number) => ({
        id: s.id || `sector_${idx + 1}`,
        name: s.name || `Sector ${idx + 1}`,
        order: s.order ?? idx + 1,
        turnId: s.turnId || (turns[idx]?.id || ''),
        boundary: s.boundary || 'exit'
      }))
    : [];

  const referenceLines: ReferenceLine[] = Array.isArray(data.referenceLines)
    ? data.referenceLines
    : (data.referenceLine ? [data.referenceLine] : []);

  return {
    id: data.id || Date.now().toString(),
    name: data.name || 'Unnamed Track',
    startFinish: {
      ...startFinish,
      widthMeters: startFinish.widthMeters || 20
    },
    sectors,
    turns,
    referenceLine: data.referenceLine || (referenceLines.length > 0 ? referenceLines[0] : null),
    referenceLines,
    mapOffset: data.mapOffset || { lat: 0, lng: 0 }
  };
}

export function getEffectiveReferenceLine(track: SavedTrack | null, bikeName?: string | null, bikeId?: string | null): ReferenceLine | null {
  if (!track) return null;
  const lines = (track.referenceLines && track.referenceLines.length > 0)
    ? track.referenceLines
    : (track.referenceLine ? [track.referenceLine] : []);
  if (lines.length === 0) return null;

  if (bikeId && bikeId.trim()) {
    const idMatch = lines.find(r => r.bikeId && r.bikeId === bikeId);
    if (idMatch) return idMatch;
  }

  if (bikeName && bikeName.trim()) {
    const match = lines.find(r => r.bikeName && r.bikeName.toLowerCase() === bikeName.toLowerCase());
    if (match) return match;
  }

  // Fallback to unassigned bike or first available
  const unassigned = lines.find(r => !r.bikeId && !r.bikeName);
  return unassigned || lines[0] || null;
}

export function setTrackReferenceLine(track: SavedTrack, refLine: ReferenceLine): SavedTrack {
  const existingLines = (track.referenceLines && track.referenceLines.length > 0)
    ? [...track.referenceLines]
    : (track.referenceLine ? [{ ...track.referenceLine }] : []);

  const targetBikeId = (refLine.bikeId || '').trim();
  const targetBikeName = (refLine.bikeName || '').trim().toLowerCase();
  const idx = existingLines.findIndex(r => {
    if (targetBikeId && r.bikeId) {
      return r.bikeId === targetBikeId;
    }
    return (r.bikeName || '').trim().toLowerCase() === targetBikeName;
  });
  if (idx !== -1) {
    existingLines[idx] = refLine;
  } else {
    existingLines.push(refLine);
  }

  return {
    ...track,
    referenceLine: refLine,
    referenceLines: existingLines
  };
}

export function removeTrackReferenceLine(track: SavedTrack, refLineId: string): SavedTrack {
  const existingLines = (track.referenceLines && track.referenceLines.length > 0)
    ? track.referenceLines
    : (track.referenceLine ? [track.referenceLine] : []);
  const updatedLines = existingLines.filter(r => r.id !== refLineId);
  return {
    ...track,
    referenceLine: updatedLines[0] || null,
    referenceLines: updatedLines
  };
}

export function getSavedTracks(): SavedTrack[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(normalizeTrack) : [];
  } catch (e) {
    return [];
  }
}

export async function fetchRemoteTracks(): Promise<SavedTrack[]> {
  try {
    const res = await fetch(`${API_BASE}/tracks`);
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data)) {
        const normalized = data.map(normalizeTrack);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
        return normalized;
      }
    }
  } catch (e) {
    // Backend offline; fall back to localStorage
  }
  return getSavedTracks();
}

export async function persistTracks(tracks: SavedTrack[]): Promise<boolean> {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tracks));
  try {
    const res = await fetch(`${API_BASE}/tracks`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(tracks)
    });
    if (!res.ok) {
      console.error(`Failed to persist tracks to backend: HTTP ${res.status} ${res.statusText}`);
      return false;
    }
    return true;
  } catch (e) {
    console.error('Failed to persist tracks to backend:', e);
    return false;
  }
}

export function saveTrack(track: Omit<SavedTrack, 'id'>): SavedTrack {
  const tracks = getSavedTracks();
  const newTrack: SavedTrack = normalizeTrack({
    ...track,
    id: Date.now().toString()
  });
  tracks.push(newTrack);
  persistTracks(tracks);
  return newTrack;
}

export function editTrack(track: SavedTrack): SavedTrack {
  const tracks = getSavedTracks();
  const index = tracks.findIndex(t => t.id === track.id);
  const normalized = normalizeTrack(track);
  if (index !== -1) {
    tracks[index] = normalized;
  } else {
    tracks.push(normalized);
  }
  persistTracks(tracks);
  return normalized;
}

export function deleteTrack(id: string) {
  const tracks = getSavedTracks();
  const filtered = tracks.filter(t => t.id !== id);
  persistTracks(filtered);
}

export const TRACK_EXPORT_FORMAT = 'r9-track';
export const TRACK_EXPORT_VERSION = 1;

/**
 * Downloads the complete track definition (start/finish gate, sectors, turns,
 * reference lines, map offset) as a versioned JSON file.
 */
export function exportTrackToFile(track: SavedTrack): void {
  const payload = {
    format: TRACK_EXPORT_FORMAT,
    version: TRACK_EXPORT_VERSION,
    exportedAt: new Date().toISOString(),
    track: normalizeTrack(track)
  };
  const slug = track.name.trim().replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'track';
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slug}.track.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Parses and validates a track definition file produced by `exportTrackToFile`.
 * Also accepts a bare SavedTrack JSON object. Throws a descriptive Error on invalid input.
 */
export async function parseTrackFile(file: File): Promise<SavedTrack> {
  let data: any;
  try {
    data = JSON.parse(await file.text());
  } catch {
    throw new Error('File is not valid JSON.');
  }

  let raw: any = data;
  if (data && typeof data === 'object' && 'format' in data) {
    if (data.format !== TRACK_EXPORT_FORMAT) {
      throw new Error(`Unsupported file format "${data.format}".`);
    }
    if (typeof data.version !== 'number' || data.version > TRACK_EXPORT_VERSION) {
      throw new Error(`Unsupported track file version ${data.version}. Please update the app.`);
    }
    raw = data.track;
  }

  if (!raw || typeof raw !== 'object') {
    throw new Error('File does not contain a track definition.');
  }
  const center = raw.startFinish?.centerLngLat ?? raw.centerLngLat;
  const validCenter = Array.isArray(center) && center.length === 2 && center.every((n: unknown) => typeof n === 'number' && isFinite(n));
  if (!validCenter) {
    throw new Error('Track definition is missing a valid start/finish gate.');
  }

  return normalizeTrack(raw);
}

/**
 * Checks if a given coordinate is within searchRadiusKm of any saved track.
 */
export function findNearbyTrack(lngLat: [number, number], searchRadiusKm = 5): SavedTrack | null {
  const tracks = getSavedTracks();
  if (tracks.length === 0) return null;

  const point = turf.point(lngLat);

  for (const track of tracks) {
    const trackPoint = turf.point(track.startFinish.centerLngLat);
    const distance = turf.distance(point, trackPoint, { units: 'kilometers' });
    if (distance <= searchRadiusKm) {
      return track;
    }
  }

  return null;
}
