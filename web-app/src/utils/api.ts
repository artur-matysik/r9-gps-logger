import { parseTelemetryFile } from './telemetryParser';
import type { TrackPoint } from './telemetryParser';

export interface SessionMeta {
  id: string;
  original_filename: string;
  start_time: string;
  end_time: string;
  track_name: string | null;
  rider_name: string | null;
  bike_name: string | null;
  best_lap_time: number | null;
  lap_count: number;
  total_distance?: number;
  notes?: string | null;
  created_at: string;
}

export async function uploadSession(file: File, metadata: { rider_name?: string, bike_name?: string, track_name?: string, force?: boolean } = {}): Promise<SessionMeta> {
  const formData = new FormData();
  formData.append('file', file);
  if (metadata.rider_name) formData.append('rider_name', metadata.rider_name);
  if (metadata.bike_name) formData.append('bike_name', metadata.bike_name);
  if (metadata.track_name) formData.append('track_name', metadata.track_name);
  if (metadata.force) formData.append('force', 'true');

  const res = await fetch('/api/sessions/upload', {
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

export async function fetchSessions(filters: { rider_name?: string, track_name?: string, date?: string } = {}): Promise<SessionMeta[]> {
  const cleanFilters: any = {};
  if (filters.rider_name) cleanFilters.rider_name = filters.rider_name;
  if (filters.track_name) cleanFilters.track_name = filters.track_name;
  if (filters.date) cleanFilters.date = filters.date;
  
  const query = new URLSearchParams(cleanFilters).toString();
  const res = await fetch(`/api/sessions?${query}`);
  if (!res.ok) throw new Error('Failed to fetch sessions');
  return res.json();
}



export async function fetchSessionData(id: string): Promise<TrackPoint[]> {
  const res = await fetch(`/api/sessions/${id}/data`);
  if (!res.ok) throw new Error('Failed to fetch session data');
  
  const rawText = await res.text();
  
  // Since we need a File object for the parser, we mock one
  const file = new File([rawText], id, { type: 'text/plain' });
  return await parseTelemetryFile(file);
}

export async function deleteSession(id: string): Promise<void> {
  const res = await fetch(`/api/sessions/${id}`, { method: 'DELETE' });
  if (!res.ok) throw new Error('Failed to delete session');
}

export async function updateSession(id: string, updates: Partial<SessionMeta>): Promise<SessionMeta> {
  const res = await fetch(`/api/sessions/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates)
  });
  if (!res.ok) throw new Error('Failed to update session');
  return res.json();
}
