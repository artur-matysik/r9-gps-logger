import { parseTelemetryFile } from './telemetryParser';
import type { TrackPoint } from './telemetryParser';
import { getCachedSessionPoints, cacheSessionPoints, invalidateSessionCache } from './sessionCache';

export const API_BASE = `${(import.meta.env.BASE_URL || '/').replace(/\/$/, '')}/api`;

export interface ProfileEntity {
  id: string;
  name: string;
  isDefault: boolean;
}

export interface SessionMeta {
  id: string;
  original_filename: string;
  start_time: string;
  end_time: string;
  track_name: string | null;
  rider_id?: string | null;
  rider_name: string | null;
  bike_id?: string | null;
  bike_name: string | null;
  best_lap_time: number | null;
  lap_count: number;
  total_distance?: number;
  notes?: string | null;
  created_at: string;
}

export async function uploadSession(
  file: File,
  metadata: { rider_id?: string; rider_name?: string; bike_id?: string; bike_name?: string; track_name?: string; force?: boolean } = {}
): Promise<SessionMeta> {
  const formData = new FormData();
  formData.append('file', file);
  if (metadata.rider_id) formData.append('rider_id', metadata.rider_id);
  if (metadata.rider_name) formData.append('rider_name', metadata.rider_name);
  if (metadata.bike_id) formData.append('bike_id', metadata.bike_id);
  if (metadata.bike_name) formData.append('bike_name', metadata.bike_name);
  if (metadata.track_name) formData.append('track_name', metadata.track_name);
  if (metadata.force) formData.append('force', 'true');

  const res = await fetch(`${API_BASE}/sessions/upload`, {
    method: 'POST',
    body: formData,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    if (res.status === 409) {
      throw { status: 409, message: data.error, existingSession: data.existingSession };
    }
    throw new Error(data.error || 'Failed to upload session');
  }

  return res.json();
}

export async function fetchSessions(
  filters: { rider_id?: string; rider_name?: string; bike_id?: string; bike_name?: string; track_name?: string; date?: string } = {}
): Promise<SessionMeta[]> {
  const cleanFilters: any = {};
  if (filters.rider_id) cleanFilters.rider_id = filters.rider_id;
  if (filters.rider_name) cleanFilters.rider_name = filters.rider_name;
  if (filters.bike_id) cleanFilters.bike_id = filters.bike_id;
  if (filters.bike_name) cleanFilters.bike_name = filters.bike_name;
  if (filters.track_name) cleanFilters.track_name = filters.track_name;
  if (filters.date) cleanFilters.date = filters.date;
  
  const query = new URLSearchParams(cleanFilters).toString();
  const res = await fetch(`${API_BASE}/sessions?${query}`);
  if (!res.ok) throw new Error('Failed to fetch sessions');
  return res.json();
}

/**
 * Fetches session track points with client-side IndexedDB caching and direct JSON decoding.
 */
export async function fetchSessionData(id: string): Promise<TrackPoint[]> {
  // 1. Check client-side IndexedDB cache
  const cachedPoints = await getCachedSessionPoints(id);
  if (cachedPoints && cachedPoints.length > 0) {
    return cachedPoints;
  }

  // 2. Fetch from backend
  const res = await fetch(`${API_BASE}/sessions/${id}/data`);
  if (!res.ok) throw new Error('Failed to fetch session data');

  const contentType = res.headers.get('content-type') || '';
  let points: TrackPoint[];

  if (contentType.includes('application/json')) {
    const jsonPoints: any[] = await res.json();
    points = jsonPoints.map(p => ({
      time: new Date(p.time),
      lat: p.lat,
      lng: p.lng,
      speedKmH: p.speedKmH,
      altitude: p.altitude,
      heading: p.heading,
      satellites: p.satellites,
    }));
  } else {
    // Fallback for legacy text files if any
    const rawText = await res.text();
    const file = new File([rawText], id, { type: 'text/plain' });
    points = await parseTelemetryFile(file);
  }

  // 3. Cache points in IndexedDB
  await cacheSessionPoints(id, points);
  return points;
}

export async function deleteSession(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/sessions/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete session');
  await invalidateSessionCache(id);
}

export async function updateSession(id: string, updates: Partial<SessionMeta>): Promise<SessionMeta> {
  const res = await fetch(`${API_BASE}/sessions/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates)
  });
  if (!res.ok) throw new Error('Failed to update session');
  return res.json();
}

export function getSessionExportUrl(id: string, format: 'vbo' | 'raw' = 'vbo'): string {
  return `${API_BASE}/sessions/${id}/export?format=${format}`;
}
