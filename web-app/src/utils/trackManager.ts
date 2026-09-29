import * as turf from '@turf/turf';

export interface Sector {
  id: string;
  name: string;
  centerLngLat: [number, number];
  bearing: number;
  widthMeters: number;
}

export interface SavedTrack {
  id: string;
  name: string;
  centerLngLat: [number, number];
  bearing: number;
  widthMeters: number;
  sectors: Sector[];
  mapOffset?: { lat: number; lng: number };
}

const STORAGE_KEY = 'r9_saved_tracks';

export function getSavedTracks(): SavedTrack[] {
  try {
    const data = localStorage.getItem(STORAGE_KEY);
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

export function saveTrack(track: Omit<SavedTrack, 'id'>): SavedTrack {
  const tracks = getSavedTracks();
  const newTrack: SavedTrack = {
    ...track,
    id: Date.now().toString(),
    sectors: track.sectors || []
  };
  tracks.push(newTrack);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(tracks));
  return newTrack;
}

export function editTrack(track: SavedTrack): SavedTrack {
  const tracks = getSavedTracks();
  const index = tracks.findIndex(t => t.id === track.id);
  if (index !== -1) {
    tracks[index] = track;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(tracks));
  }
  return track;
}

export function deleteTrack(id: string) {
  const tracks = getSavedTracks();
  const filtered = tracks.filter(t => t.id !== id);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(filtered));
}

/**
 * Checks if a given coordinate is within X kilometers of any saved track.
 */
export function findNearbyTrack(lngLat: [number, number], searchRadiusKm = 5): SavedTrack | null {
  const tracks = getSavedTracks();
  if (tracks.length === 0) return null;

  const point = turf.point(lngLat);

  for (const track of tracks) {
    const trackPoint = turf.point(track.centerLngLat);
    const distance = turf.distance(point, trackPoint, { units: 'kilometers' });
    if (distance <= searchRadiusKm) {
      return track;
    }
  }

  return null;
}
