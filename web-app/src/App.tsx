import { useState, useRef, useMemo, useEffect } from 'react';
import { Upload, Timer, X, AlertTriangle } from 'lucide-react';
import * as turf from '@turf/turf';
import type { TrackPoint } from './utils/telemetryParser';
import { detectLaps, generateGateLine, formatLapTime } from './utils/lapTimer';
import type { Lap, GateDef } from './utils/lapTimer';
import { findNearbyTrack, saveTrack, editTrack, normalizeTrack, getEffectiveReferenceLine, fetchRemoteTracks, persistTracks, getSavedTracks } from './utils/trackManager';
import type { SavedTrack, ReferenceLine } from './utils/trackManager';
import { computeSessionDriftAlignment } from './utils/sessionDriftAligner';
import { analyzeLapTurns } from './utils/turnAnalyzer';
import { analyzeLapSectors } from './utils/sectorAnalyzer';

import TrackMap from './components/TrackMap';
import TelemetryChart from './components/TelemetryChart';
import TrackEditor from './components/TrackEditor';
import ConfigPanel from './components/ConfigPanel';
import SessionSidebar from './components/SessionSidebar';
import StatisticsTab from './components/StatisticsTab';
import TurnDashboard from './components/TurnDashboard';
import SectorDashboard from './components/SectorDashboard';
import { uploadSession, fetchSessionData, fetchSessions, updateSession, deleteSession, API_BASE } from './utils/api';
import type { SessionMeta } from './utils/api';
import type { DisplayOptions } from './utils/displayOptions';
import { loadDisplayOptions, saveDisplayOptions } from './utils/displayOptions';

export default function App() {
  const [trackPoints, setTrackPoints] = useState<TrackPoint[]>([]);
  const [laps, setLaps] = useState<Lap[]>([]);
  const [selectedLap, setSelectedLap] = useState<number | null>(null);
  const [currentTime, setCurrentTime] = useState<Date | null>(null);
  const [activeTrack, setActiveTrack] = useState<SavedTrack | null>(null);
  const [duplicateUpload, setDuplicateUpload] = useState<{ file: File, existing: any } | null>(null);
  
  // Track Editor state
  const [isEditing, setIsEditing] = useState(false);
  const [tempTrack, setTempTrack] = useState<SavedTrack | null>(null);
  const [editorTab, setEditorTab] = useState<'sf' | 'sectors' | 'turns' | 'refLine' | 'calibrate'>('sf');
  const [editingTarget, setEditingTarget] = useState<{
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  }>({ type: 'startFinish' });

  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const [mapFocusKey, setMapFocusKey] = useState<string>('init');
  const [showTrackLayout, setShowTrackLayout] = useState<boolean>(false);

  // Tabs & Navigation
  const [activeTab, setActiveTab] = useState<'laps' | 'turns' | 'sectors' | 'stats' | 'config'>('laps');
  const [focusScope, setFocusScope] = useState<'day' | 'session' | 'lap'>('session');
  const [selectedSectorNumber, setSelectedSectorNumber] = useState<number>(1);
  const [refreshTrigger, setRefreshTrigger] = useState(0);

  // Display Options
  const [displayOptions, setDisplayOptions] = useState<DisplayOptions>(loadDisplayOptions);

  const handleUpdateDisplayOptions = (patch: Partial<DisplayOptions>) => {
    setDisplayOptions(prev => {
      const updated = { ...prev, ...patch };
      saveDisplayOptions(updated);
      return updated;
    });
  };

  const [allSessionsList, setAllSessionsList] = useState<SessionMeta[]>([]);
  const [daySessionsData, setDaySessionsData] = useState<{ session: SessionMeta; laps: Lap[]; points: TrackPoint[] }[]>([]);
  const [autoRefLine, setAutoRefLine] = useState<ReferenceLine | null>(null);
  const [recalcProgress, setRecalcProgress] = useState<string | null>(null);

  const [zoomWindow, setZoomWindow] = useState<[number, number] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const initialAutoLoadDone = useRef(false);

  // Aggregate sibling sessions for the active date (for "Entire Day" focus)
  useEffect(() => {
    const loadDaySessions = async () => {
      if (!currentSessionId || allSessionsList.length === 0) {
        setDaySessionsData([]);
        return;
      }

      const activeSession = allSessionsList.find(s => s.id === currentSessionId);
      if (!activeSession || !activeSession.start_time) {
        setDaySessionsData([]);
        return;
      }

      const pad = (n: number) => n.toString().padStart(2, '0');
      const d = new Date(activeSession.start_time);
      const targetDate = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

      const matched = allSessionsList.filter(s => {
        if (!s.start_time) return false;
        const sd = new Date(s.start_time);
        return `${sd.getFullYear()}-${pad(sd.getMonth() + 1)}-${pad(sd.getDate())}` === targetDate;
      });

      const results: { session: SessionMeta; laps: Lap[]; points: TrackPoint[] }[] = [];

      for (const s of matched) {
        if (s.id === currentSessionId) {
          results.push({ session: s, laps, points: trackPoints });
        } else {
          try {
            const pts = await fetchSessionData(s.id);
            let sLaps: Lap[] = [];
            if (activeTrack) {
              const sfGate: GateDef = {
                id: activeTrack.id,
                bearing: activeTrack.startFinish.bearing,
                line: generateGateLine(activeTrack.startFinish.centerLngLat, activeTrack.startFinish.bearing, activeTrack.startFinish.widthMeters)
              };
              const sectorGates: GateDef[] = (activeTrack.sectors || [])
                .map((sec): GateDef | null => {
                  const turn = (activeTrack.turns || []).find(t => t.id === sec.turnId);
                  if (!turn) return null;
                  const gate = sec.boundary === 'entry' ? turn.entryGate : turn.exitGate;
                  if (!gate) return null;
                  return {
                    id: sec.id,
                    bearing: gate.bearing,
                    widthMeters: gate.widthMeters,
                    line: generateGateLine(gate.centerLngLat, gate.bearing, gate.widthMeters)
                  };
                })
                .filter((g): g is GateDef => g !== null);

              sLaps = detectLaps(pts, sfGate, sectorGates);
            }
            results.push({ session: s, laps: sLaps, points: pts });
          } catch (e) {
            console.error("Failed to load sibling session", s.id, e);
          }
        }
      }

      setDaySessionsData(results);
    };

    loadDaySessions();
  }, [currentSessionId, allSessionsList, laps, activeTrack, trackPoints]);

  const processLaps = async (points: TrackPoint[], track: SavedTrack | null, overrideSessionId?: string, skipBackendUpdate = false) => {
    if (!track) {
      setLaps([]);
      return;
    }

    const sfGate: GateDef = {
      id: track.id,
      bearing: track.startFinish.bearing,
      line: generateGateLine(track.startFinish.centerLngLat, track.startFinish.bearing, track.startFinish.widthMeters)
    };

    const sectorGates: GateDef[] = (track.sectors || [])
      .map((s): GateDef | null => {
        const turn = (track.turns || []).find(t => t.id === s.turnId);
        if (!turn) return null;
        const gate = s.boundary === 'entry' ? turn.entryGate : turn.exitGate;
        if (!gate) return null;
        return {
          id: s.id,
          bearing: gate.bearing,
          widthMeters: gate.widthMeters,
          line: generateGateLine(gate.centerLngLat, gate.bearing, gate.widthMeters)
        };
      })
      .filter((g): g is GateDef => g !== null);

    const detectedLaps = detectLaps(points, sfGate, sectorGates);
    setLaps(detectedLaps);

    // Update backend with new stats if we have a session ID (strictly regular laps, and not while editing/creating a track draft)
    const targetSessionId = overrideSessionId || currentSessionId;
    if (targetSessionId && !isEditing && !skipBackendUpdate) {
      const regularLaps = detectedLaps.filter(
        l => l.lapType !== 'pre-lap' && l.lapType !== 'post-lap' && l.lapNumber > 0 && l.lapTimeMs > 0
      );
      const bestLapTime = regularLaps.length > 0 
        ? Math.min(...regularLaps.map(l => l.lapTimeMs)) 
        : null;

      try {
        await updateSession(targetSessionId, { 
          best_lap_time: bestLapTime,
          lap_count: regularLaps.length,
          track_name: track?.name || undefined
        });
        setRefreshTrigger(prev => prev + 1);
      } catch (e) {
        console.error("Failed to update session stats", e);
      }
    }
  };

  const loadSessionPoints = async (points: TrackPoint[], sessionId?: string) => {
    const prevTrackId = (isEditing && tempTrack ? tempTrack.id : activeTrack?.id) || null;
    const nearbyTrack = points.length > 0
      ? findNearbyTrack([points[0].lng, points[0].lat], 5)
      : null;
    const isSameTrack = Boolean(prevTrackId && nearbyTrack && nearbyTrack.id === prevTrackId);
    const keepEditorOpen = Boolean(isEditing && tempTrack && (isSameTrack || !nearbyTrack));

    setTrackPoints(points);
    setLaps([]);
    setSelectedLap(null);
    setZoomWindow(null);

    if (!keepEditorOpen) {
      setTempTrack(null);
      setIsEditing(false);
    }

    if (!isSameTrack && !keepEditorOpen) {
      setActiveTrack(nearbyTrack);
      setSelectedTurnId(null);
      setMapFocusKey(nearbyTrack ? `track_${nearbyTrack.id}_${Date.now()}` : `file_${Date.now()}`);
    }

    if (points.length > 0) {
      setCurrentTime(points[0].time);

      const trackForLaps = keepEditorOpen && tempTrack ? tempTrack : nearbyTrack;
      if (nearbyTrack && !keepEditorOpen) {
        setActiveTrack(nearbyTrack);
      }
      if (trackForLaps) {
        await processLaps(points, trackForLaps, sessionId);
      }
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      let defaultRider: { id?: string; name?: string } | undefined = undefined;
      let defaultBike: { id?: string; name?: string } | undefined = undefined;
      
      try {
        const configRes = await fetch(`${API_BASE}/config`);
        if (configRes.ok) {
           const cfg = await configRes.json();
           defaultRider = cfg.riders?.find((r: any) => r.isDefault);
           defaultBike = cfg.bikes?.find((b: any) => b.isDefault);
        } else {
           throw new Error('API not ready');
        }
      } catch (e) {
        const local = localStorage.getItem('r9_config');
        if (local) {
          const cfg = JSON.parse(local);
          defaultRider = cfg.riders?.find((r: any) => r.isDefault);
          defaultBike = cfg.bikes?.find((b: any) => b.isDefault);
        }
      }
      
      const sessionMeta = await uploadSession(file, {
        rider_id: defaultRider?.id,
        rider_name: defaultRider?.name,
        bike_id: defaultBike?.id,
        bike_name: defaultBike?.name,
      });
      
      setCurrentSessionId(sessionMeta.id);
      
      // Fetch and load
      const points = await fetchSessionData(sessionMeta.id);
      await loadSessionPoints(points, sessionMeta.id);
      setRefreshTrigger(prev => prev + 1);
    } catch (err: any) {
      if (err.status === 409) {
        setDuplicateUpload({ file, existing: err.existingSession });
      } else {
        console.error("Failed to parse/upload file", err);
        alert("Failed to process the file. Ensure it is a valid format and the backend is running.");
      }
    }
  };

  const handleSelectSession = async (session: SessionMeta) => {
    try {
      setFocusScope('session');
      setSelectedLap(null);
      setCurrentSessionId(session.id);
      const points = await fetchSessionData(session.id);
      await loadSessionPoints(points, session.id);
    } catch (err) {
      console.error(err);
      alert("Failed to load session data.");
    }
  };

  // Load tracks from backend first, then load session list and auto-load most recent session on startup
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      try {
        if (!initialAutoLoadDone.current) {
          await fetchRemoteTracks();
        }
        const sessions = await fetchSessions();
        if (cancelled) return;
        setAllSessionsList(sessions);
        if (!initialAutoLoadDone.current && sessions.length > 0 && !currentSessionId) {
          initialAutoLoadDone.current = true;
          const sorted = [...sessions].sort((a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime());
          if (sorted[0]) {
            handleSelectSession(sorted[0]);
          }
        }
      } catch (err) {
        console.error("Failed to load sessions on startup:", err);
      }
    };
    init();
    return () => { cancelled = true; };
  }, [refreshTrigger]);

  // Recalculate stored lap_count & best_lap_time for all past sessions matching a track after track definition edits
  const recalculateTrackSessions = async (track: SavedTrack) => {
    const candidates = allSessionsList.filter(
      s => !s.track_name || s.track_name.toLowerCase() === track.name.toLowerCase()
    );
    if (candidates.length === 0) return;

    const sfGate: GateDef = {
      id: track.id,
      bearing: track.startFinish.bearing,
      line: generateGateLine(track.startFinish.centerLngLat, track.startFinish.bearing, track.startFinish.widthMeters)
    };
    const sectorGates: GateDef[] = (track.sectors || [])
      .map((s): GateDef | null => {
        const turn = (track.turns || []).find(t => t.id === s.turnId);
        if (!turn) return null;
        const gate = s.boundary === 'entry' ? turn.entryGate : turn.exitGate;
        if (!gate) return null;
        return {
          id: s.id,
          bearing: gate.bearing,
          widthMeters: gate.widthMeters,
          line: generateGateLine(gate.centerLngLat, gate.bearing, gate.widthMeters)
        };
      })
      .filter((g): g is GateDef => g !== null);

    const trackCenterPt = turf.point(track.startFinish.centerLngLat);
    let updatedAny = false;

    for (let i = 0; i < candidates.length; i++) {
      const s = candidates[i];
      setRecalcProgress(`Recalculating ${i + 1}/${candidates.length}...`);
      try {
        const pts = await fetchSessionData(s.id);
        if (!pts || pts.length < 2) continue;

        const sessionStartPt = turf.point([pts[0].lng, pts[0].lat]);
        const distKm = turf.distance(trackCenterPt, sessionStartPt, { units: 'kilometers' });
        if (distKm > 5) continue;

        const detected = detectLaps(pts, sfGate, sectorGates);
        const regularLaps = detected.filter(
          l => l.lapType !== 'pre-lap' && l.lapType !== 'post-lap' && l.lapNumber > 0 && l.lapTimeMs > 0
        );
        const bestLapTime = regularLaps.length > 0
          ? Math.min(...regularLaps.map(l => l.lapTimeMs))
          : null;

        if (
          s.best_lap_time !== bestLapTime ||
          s.lap_count !== regularLaps.length ||
          s.track_name !== track.name
        ) {
          await updateSession(s.id, {
            best_lap_time: bestLapTime,
            lap_count: regularLaps.length,
            track_name: track.name
          });
          updatedAny = true;
        }
      } catch (e) {
        console.error(`Failed to recalculate session ${s.id}:`, e);
      }
    }

    setRecalcProgress(null);
    if (updatedAny) {
      setRefreshTrigger(prev => prev + 1);
    }
  };

  // Immediate incorporation of edited track values into current session
  const handleEditorTrackChange = (updatedTrack: SavedTrack) => {
    setTempTrack(updatedTrack);
    processLaps(trackPoints, updatedTrack, undefined, true);
  };

  const handleMapClick = (lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    
    if (editingTarget.type === 'startFinish') {
      const updated: SavedTrack = {
        ...tempTrack,
        startFinish: { ...tempTrack.startFinish, centerLngLat: [lng, lat] }
      };
      handleEditorTrackChange(updated);
    } else if (editingTarget.type === 'turn' && editingTarget.turnId) {
      const updatedTurns = tempTrack.turns.map(t => {
        if (t.id !== editingTarget.turnId) return t;
        if (editingTarget.element === 'entry') {
          return { ...t, entryGate: { ...t.entryGate, centerLngLat: [lng, lat] as [number, number] } };
        } else if (editingTarget.element === 'exit') {
          return { ...t, exitGate: { ...t.exitGate, centerLngLat: [lng, lat] as [number, number] } };
        } else {
          return { ...t, apex: { ...t.apex, centerLngLat: [lng, lat] as [number, number] } };
        }
      });
      handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
    }
  };

  const handleCenterDrag = (lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updated: SavedTrack = {
      ...tempTrack,
      startFinish: { ...tempTrack.startFinish, centerLngLat: [lng, lat] }
    };
    handleEditorTrackChange(updated);
  };

  const handleTurnGateDrag = (turnId: string, gateType: 'entry' | 'exit', lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updatedTurns = tempTrack.turns.map(t => {
      if (t.id !== turnId) return t;
      return {
        ...t,
        [gateType === 'entry' ? 'entryGate' : 'exitGate']: {
          ...t[gateType === 'entry' ? 'entryGate' : 'exitGate'],
          centerLngLat: [lng, lat] as [number, number]
        }
      };
    });
    handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
  };

  const handleApexDrag = (turnId: string, lat: number, lng: number) => {
    if (!isEditing || !tempTrack) return;
    const updatedTurns = tempTrack.turns.map(t => {
      if (t.id !== turnId) return t;
      return {
        ...t,
        apex: { ...t.apex, centerLngLat: [lng, lat] as [number, number] }
      };
    });
    handleEditorTrackChange({ ...tempTrack, turns: updatedTurns });
  };

  const handleSaveTrack = async () => {
    if (!tempTrack) return;
    
    if (activeTrack && activeTrack.id === tempTrack.id) {
      const updated = editTrack(tempTrack);
      const savedOk = await persistTracks(getSavedTracks());
      setActiveTrack(updated);
      setIsEditing(false);
      setTempTrack(null);
      await processLaps(trackPoints, updated);
      setMapFocusKey('track_' + updated.id + '_' + Date.now());
      if (!savedOk) {
        alert("Track updated locally, but failed to sync to the backend server. Please check backend connectivity.");
      } else {
        alert("Track definition updated! Recalculating past sessions in the background...");
      }
      recalculateTrackSessions(updated);
    } else {
      let trackName = tempTrack.name;
      if (!trackName || trackName === 'New Track' || trackName.trim() === '') {
        const entered = prompt("Enter a name for this track (e.g., Sepang International Circuit):");
        if (!entered) return;
        trackName = entered.trim();
      }
      const newTrack = saveTrack({
        ...tempTrack,
        name: trackName
      });
      const savedOk = await persistTracks(getSavedTracks());
      // Only overwrite activeTrack and current session stats if the saved track is near the loaded session (or no session is loaded)
      const isNearSession = trackPoints.length > 0 && findNearbyTrack([trackPoints[0].lng, trackPoints[0].lat], 5)?.id === newTrack.id;
      if (trackPoints.length === 0 || isNearSession) {
        setActiveTrack(newTrack);
        await processLaps(trackPoints, newTrack);
        setMapFocusKey('track_' + newTrack.id + '_' + Date.now());
      } else if (activeTrack) {
        processLaps(trackPoints, activeTrack, undefined, true);
      }
      setIsEditing(false);
      setTempTrack(null);
      if (!savedOk) {
        alert("Track saved locally, but failed to sync to the backend server.");
      } else {
        alert("Track saved! It will automatically load for future sessions near this location.");
      }
      recalculateTrackSessions(newTrack);
    }
  };

  const handleCancelEdit = () => {
    setIsEditing(false);
    setTempTrack(null);
    if (activeTrack) {
      processLaps(trackPoints, activeTrack);
    } else {
      setLaps([]);
    }
  };

  const enterCreateTrackMode = () => {
    setIsEditing(true);
    const midPoint = trackPoints.length > 0 
      ? trackPoints[Math.floor(trackPoints.length / 2)] 
      : { lng: 0, lat: 0 };

    const draft: SavedTrack = normalizeTrack({
      name: 'New Track',
      startFinish: {
        centerLngLat: [midPoint.lng, midPoint.lat],
        bearing: 0,
        widthMeters: 20
      },
      sectors: [],
      turns: []
    });

    setTempTrack(draft);
    setEditorTab('sf');
    setEditingTarget({ type: 'startFinish' });
    processLaps(trackPoints, draft, undefined, true);
    setMapFocusKey('create_' + draft.id + '_' + Date.now());
  };

  const displayTrack = isEditing ? tempTrack : activeTrack;

  const activeGateDef: GateDef | null = displayTrack ? {
    id: displayTrack.id,
    bearing: displayTrack.startFinish.bearing,
    widthMeters: displayTrack.startFinish.widthMeters,
    line: generateGateLine(displayTrack.startFinish.centerLngLat, displayTrack.startFinish.bearing, displayTrack.startFinish.widthMeters)
  } : null;

  const allDayLaps = useMemo(() => {
    const sorted = [...daySessionsData].sort(
      (a, b) => new Date(a.session.start_time).getTime() - new Date(b.session.start_time).getTime()
    );
    let lapCount = 0;
    let preCount = 0;
    let postCount = 0;
    const combined: Lap[] = [];

    for (let sIdx = 0; sIdx < sorted.length; sIdx++) {
      const d = sorted[sIdx];
      for (const lap of d.laps) {
        if (lap.lapType === 'pre-lap') {
          preCount++;
          const preNum = preCount === 1 ? 0 : -2 * (preCount - 1);
          combined.push({
            ...lap,
            lapNumber: preNum,
            label: sorted.length > 1 ? `Pre-Lap (S${sIdx + 1})` : 'Pre-Lap'
          });
        } else if (lap.lapType === 'post-lap') {
          postCount++;
          const postNum = -(2 * postCount - 1);
          combined.push({
            ...lap,
            lapNumber: postNum,
            label: sorted.length > 1 ? `Post-Lap (S${sIdx + 1})` : 'Post-Lap'
          });
        } else {
          lapCount++;
          combined.push({
            ...lap,
            lapNumber: lapCount,
            label: `Lap ${lapCount}`
          });
        }
      }
    }
    return combined;
  }, [daySessionsData]);

  const allDayPoints = useMemo(() => {
    const pts = daySessionsData.flatMap(d => d.points);
    pts.sort((a, b) => a.time.getTime() - b.time.getTime());
    return pts;
  }, [daySessionsData]);

  const activeLapList = focusScope === 'day' && allDayLaps.length > 0 ? allDayLaps : laps;

  const currentLap = useMemo(() => {
    if (selectedLap !== null) {
      return activeLapList.find(l => l.lapNumber === selectedLap) || null;
    }
    const regularLaps = activeLapList.filter(l => l.lapNumber > 0 && l.lapType !== 'pre-lap' && l.lapType !== 'post-lap');
    const candidateList = regularLaps.length > 0 ? regularLaps : activeLapList;
    return candidateList.length > 0 
      ? candidateList.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), candidateList[0]) 
      : null;
  }, [selectedLap, activeLapList]);

  const visiblePoints = useMemo(() => {
    if (selectedLap !== null) {
      const found = activeLapList.find(l => l.lapNumber === selectedLap);
      return found ? found.points : trackPoints;
    }
    if (focusScope === 'day' && allDayPoints.length > 0) {
      return allDayPoints;
    }
    return trackPoints;
  }, [selectedLap, activeLapList, trackPoints, focusScope, allDayPoints]);

  const activeSession = useMemo(() => {
    return allSessionsList.find(s => s.id === currentSessionId);
  }, [allSessionsList, currentSessionId]);

  const activeBikeName = activeSession?.bike_name || null;
  const activeBikeId = activeSession?.bike_id || null;

  const explicitRefLine = useMemo(() => {
    return getEffectiveReferenceLine(displayTrack, activeBikeName, activeBikeId);
  }, [displayTrack, activeBikeName, activeBikeId]);

  // Default reference line: fastest lap recorded on this track when no explicit reference line is configured
  useEffect(() => {
    if (!displayTrack || explicitRefLine) {
      setAutoRefLine(null);
      return;
    }

    let cancelled = false;

    const buildRefFromLap = (lap: Lap, sessionId?: string, bikeId?: string | null, bikeName?: string | null): ReferenceLine => {
      const lapStartMs = lap.points[0]?.time?.getTime() ?? 0;
      return {
        id: `auto_ref_${displayTrack.id}_${sessionId || 'current'}_${lap.lapNumber}`,
        name: `Fastest Lap (L${lap.lapNumber} - ${formatLapTime(lap.lapTimeMs)})`,
        bikeId: bikeId ?? null,
        bikeName: bikeName ?? null,
        sessionId,
        lapNumber: lap.lapNumber,
        lapTimeMs: lap.lapTimeMs,
        createdAt: new Date().toISOString(),
        points: lap.points.map(p => ({
          lat: p.lat,
          lng: p.lng,
          speedKmH: p.speedKmH,
          timeMs: p.time.getTime() - lapStartMs
        }))
      };
    };

    const resolveFastestTrackLap = async () => {
      const trackSessions = allSessionsList.filter(
        s => s.best_lap_time && s.best_lap_time > 0 && s.track_name && s.track_name.toLowerCase() === displayTrack.name.toLowerCase()
      );

      // Prefer bike-matching sessions if available, otherwise overall fastest on track
      let pool = trackSessions;
      if (activeBikeId || activeBikeName) {
        const bikeMatched = trackSessions.filter(s =>
          (activeBikeId && s.bike_id === activeBikeId) ||
          (activeBikeName && s.bike_name?.toLowerCase() === activeBikeName.toLowerCase())
        );
        if (bikeMatched.length > 0) pool = bikeMatched;
      }

      const fastestSession = pool.length > 0
        ? pool.reduce((best, s) => ((s.best_lap_time || Infinity) < (best.best_lap_time || Infinity) ? s : best), pool[0])
        : null;

      // Also check current session's fastest regular lap in case it hasn't been indexed or is faster
      const currentRegularLaps = laps.filter(
        l => l.lapType !== 'pre-lap' && l.lapType !== 'post-lap' && l.lapNumber > 0 && l.lapTimeMs > 0 && l.points.length > 5
      );
      const currentFastestLap = currentRegularLaps.length > 0
        ? currentRegularLaps.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), currentRegularLaps[0])
        : null;

      if (fastestSession && (!currentFastestLap || (fastestSession.best_lap_time || Infinity) < currentFastestLap.lapTimeMs)) {
        if (fastestSession.id === currentSessionId && currentFastestLap) {
          if (!cancelled) {
            setAutoRefLine(buildRefFromLap(currentFastestLap, currentSessionId, activeBikeId, activeBikeName));
          }
          return;
        }
        try {
          const pts = await fetchSessionData(fastestSession.id);
          if (cancelled || !pts || pts.length < 10) return;
          const sfGate: GateDef = {
            id: displayTrack.id,
            bearing: displayTrack.startFinish.bearing,
            widthMeters: displayTrack.startFinish.widthMeters,
            line: generateGateLine(displayTrack.startFinish.centerLngLat, displayTrack.startFinish.bearing, displayTrack.startFinish.widthMeters)
          };
          const detected = detectLaps(pts, sfGate);
          const valid = detected.filter(
            l => l.lapType !== 'pre-lap' && l.lapType !== 'post-lap' && l.lapNumber > 0 && l.lapTimeMs > 0 && l.points.length > 5
          );
          if (valid.length > 0 && !cancelled) {
            const bestLap = valid.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), valid[0]);
            setAutoRefLine(buildRefFromLap(bestLap, fastestSession.id, fastestSession.bike_id, fastestSession.bike_name));
            return;
          }
        } catch (e) {
          console.error('Failed to auto-extract fastest track lap for default reference:', e);
        }
      }

      if (currentFastestLap && !cancelled) {
        setAutoRefLine(buildRefFromLap(currentFastestLap, currentSessionId || undefined, activeBikeId, activeBikeName));
      } else if (!cancelled) {
        setAutoRefLine(null);
      }
    };

    resolveFastestTrackLap();
    return () => { cancelled = true; };
  }, [displayTrack, explicitRefLine, allSessionsList, activeBikeId, activeBikeName, laps, currentSessionId]);

  const effectiveRefLine = explicitRefLine || autoRefLine;

  const enabledTurns = useMemo(() => {
    return (displayTrack?.turns || []).filter(t => t.enabled !== false);
  }, [displayTrack?.turns]);

  // Ensure selected turn stays on a valid enabled turn when not actively editing track definitions
  useEffect(() => {
    if (isEditing) return;
    if (enabledTurns.length > 0) {
      if (!selectedTurnId || !enabledTurns.some(t => t.id === selectedTurnId)) {
        setSelectedTurnId(enabledTurns[0].id);
      }
    } else {
      setSelectedTurnId(null);
    }
  }, [enabledTurns, selectedTurnId, isEditing]);

  // Turn metrics for the selected lap
  const turnMetrics = useMemo(() => {
    if (!displayTrack || enabledTurns.length === 0 || !currentLap) return [];
    return analyzeLapTurns(currentLap.points, enabledTurns, effectiveRefLine);
  }, [displayTrack, enabledTurns, currentLap, effectiveRefLine]);

  // All passes through turns in this session
  const allSessionTurnMetrics = useMemo(() => {
    if (enabledTurns.length === 0 || laps.length === 0) return [];
    return laps.map(l => ({
      lapNumber: l.lapNumber,
      metrics: analyzeLapTurns(l.points, enabledTurns, effectiveRefLine)
    }));
  }, [enabledTurns, laps, effectiveRefLine]);

  // Sector metrics for current lap
  const currentSectorMetrics = useMemo(() => {
    if (!displayTrack || !currentLap) return [];
    return analyzeLapSectors(currentLap, displayTrack);
  }, [displayTrack, currentLap]);

  // Sector metrics for all laps in session
  const allSessionSectorMetrics = useMemo(() => {
    if (!displayTrack || laps.length === 0) return [];
    return laps.map(l => ({
      lapNumber: l.lapNumber,
      metrics: analyzeLapSectors(l, displayTrack)
    }));
  }, [displayTrack, laps]);

  const activeMapOffset = displayTrack?.mapOffset || { lat: 0, lng: 0 };

  // Rigid cross-session GPS drift elimination between active session & reference line (excluding pre/post laps)
  const driftAlignment = useMemo(() => {
    if (!displayOptions.autoAlignSessionDrift || isEditing || !effectiveRefLine || trackPoints.length < 30) {
      return { target: 'none' as const, dLat: 0, dLng: 0, driftMeters: 0, dEastMeters: 0, dNorthMeters: 0 };
    }
    // Skip if the reference line came from the exact same currently loaded session
    if (effectiveRefLine.sessionId && currentSessionId && effectiveRefLine.sessionId === currentSessionId) {
      return { target: 'none' as const, dLat: 0, dLng: 0, driftMeters: 0, dEastMeters: 0, dNorthMeters: 0 };
    }
    const regularLapPts = laps
      .filter(l => l.lapType === 'regular' && l.lapNumber > 0 && l.points.length > 5)
      .flatMap(l => l.points);
    const alignmentPoints = regularLapPts.length >= 30 ? regularLapPts : trackPoints;
    return computeSessionDriftAlignment(alignmentPoints, effectiveRefLine, displayTrack, 8);
  }, [displayOptions.autoAlignSessionDrift, isEditing, effectiveRefLine, laps, trackPoints, displayTrack, currentSessionId]);

  const mapVisiblePoints = useMemo(() => {
    if (driftAlignment.target !== 'session' || driftAlignment.driftMeters < 0.25) return visiblePoints;
    return visiblePoints.map(p => ({ ...p, lat: p.lat + driftAlignment.dLat, lng: p.lng + driftAlignment.dLng }));
  }, [visiblePoints, driftAlignment]);

  const mapLaps = useMemo(() => {
    if (driftAlignment.target !== 'session' || driftAlignment.driftMeters < 0.25) return activeLapList;
    return activeLapList.map(lap => ({
      ...lap,
      points: lap.points.map(p => ({ ...p, lat: p.lat + driftAlignment.dLat, lng: p.lng + driftAlignment.dLng })),
    }));
  }, [activeLapList, driftAlignment]);

  const mapReferenceLine = useMemo(() => {
    if (!effectiveRefLine) return null;
    if (driftAlignment.target !== 'reference' || driftAlignment.driftMeters < 0.25) return effectiveRefLine;
    return {
      ...effectiveRefLine,
      points: effectiveRefLine.points.map(p => ({
        ...p,
        lat: p.lat + driftAlignment.dLat,
        lng: p.lng + driftAlignment.dLng,
      })),
    };
  }, [effectiveRefLine, driftAlignment]);

  return (
    <div className="flex flex-col h-screen bg-neutral-950 text-white">
      
      {/* Header */}
      <header className="flex flex-col sm:flex-row items-center justify-between p-2.5 sm:p-3 bg-neutral-900 border-b border-neutral-800 gap-2.5 sm:gap-4">
        <input 
          type="file" 
          accept=".txt,.csv,.vbo" 
          className="hidden" 
          ref={fileInputRef}
          onChange={handleFileUpload}
        />

        {/* Left Side: Branding + Small Upload Session Icon + Track Name + Layout Toggle */}
        <div className="flex items-center justify-between w-full sm:w-auto gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            {/* App Title */}
            <div className="flex items-center gap-1.5 shrink-0">
              <Timer className="w-5 h-5 sm:w-6 sm:h-6 text-red-500 shrink-0" />
              <h1 className="text-base sm:text-xl font-bold tracking-tight whitespace-nowrap">R9 Telemetry</h1>
            </div>

            {/* Small Upload Session Icon Button (Positioned between app name and track name) */}
            <button 
              onClick={() => fileInputRef.current?.click()}
              className="p-1.5 bg-red-600 hover:bg-red-500 active:scale-95 text-white rounded-md transition-all shadow-sm flex items-center justify-center shrink-0"
              title="Upload Session (.txt, .csv, .vbo)"
              aria-label="Upload Session"
            >
              <Upload className="w-4 h-4" />
            </button>

            {/* Track Name Badge */}
            {(activeTab === 'laps' || activeTab === 'turns' || activeTab === 'sectors') && activeTrack && !isEditing && (
              <div className="flex items-center gap-1.5 min-w-0">
                <span 
                  className="px-2.5 py-1 text-xs font-semibold text-emerald-900 bg-emerald-500 rounded-full cursor-pointer hover:bg-emerald-400 truncate max-w-[120px] sm:max-w-[200px] inline-block shrink" 
                  onClick={() => setActiveTab('config')}
                  title={`Track: ${activeTrack.name} (Click to configure in Config)`}
                >
                  📍 {activeTrack.name}
                </span>
                <label className="flex items-center gap-1 text-[11px] sm:text-xs text-neutral-300 hover:text-white cursor-pointer select-none bg-neutral-800/80 px-2 py-1 rounded border border-neutral-700 shrink-0">
                  <input
                    type="checkbox"
                    checked={showTrackLayout}
                    onChange={(e) => setShowTrackLayout(e.target.checked)}
                    className="rounded bg-neutral-700 border-neutral-600 text-emerald-500 focus:ring-0 focus:ring-offset-0 cursor-pointer w-3.5 h-3.5"
                  />
                  <span className="hidden sm:inline">Show Layout</span>
                  <span className="sm:hidden">Layout</span>
                </label>
                {recalcProgress && (
                  <span className="px-2 py-0.5 text-[10px] font-medium text-amber-300 bg-amber-950/60 border border-amber-600/40 rounded-full whitespace-nowrap animate-pulse">
                    {recalcProgress}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Right Side: Navigation Tabs */}
        <div className="flex bg-neutral-800 p-1 rounded-md w-full sm:w-auto overflow-x-auto justify-between sm:justify-start">
          <button
            onClick={() => setActiveTab('laps')}
            className={`flex-1 sm:flex-none px-3.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'laps' ? 'bg-neutral-700 text-white shadow font-semibold' : 'text-neutral-400 hover:text-white'}`}
          >
            Laps
          </button>
          <button
            onClick={() => {
              setActiveTab('turns');
              setShowTrackLayout(true);
              const currentValid = enabledTurns.some(t => t.id === selectedTurnId);
              if (!currentValid && enabledTurns.length > 0) {
                setSelectedTurnId(enabledTurns[0].id);
              }
            }}
            className={`flex-1 sm:flex-none px-3.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'turns' ? 'bg-purple-600 text-white shadow font-semibold' : 'text-neutral-400 hover:text-white'}`}
          >
            Turns
          </button>
          <button
            onClick={() => {
              setActiveTab('sectors');
              setShowTrackLayout(true);
            }}
            className={`flex-1 sm:flex-none px-3.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'sectors' ? 'bg-amber-600 text-white shadow font-semibold' : 'text-neutral-400 hover:text-white'}`}
          >
            Sectors
          </button>
          <button
            onClick={() => setActiveTab('stats')}
            className={`flex-1 sm:flex-none px-3.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'stats' ? 'bg-neutral-700 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
          >
            Statistics
          </button>
          <button
            onClick={() => setActiveTab('config')}
            className={`flex-1 sm:flex-none px-3.5 sm:px-4 py-1.5 text-xs sm:text-sm font-medium rounded whitespace-nowrap transition-colors ${activeTab === 'config' ? 'bg-neutral-700 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
          >
            Config
          </button>
        </div>
      </header>

      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {(activeTab === 'laps' || activeTab === 'turns' || activeTab === 'sectors') && (
          <div className="flex flex-col flex-1 overflow-y-auto md:overflow-hidden md:flex-row">
            {/* Main Content Area (Map & Chart/Dashboard) */}
            <div className="flex flex-col flex-none md:flex-1 min-w-0 border-r border-neutral-800 relative">
              {trackPoints.length === 0 && !displayTrack ? (
                <div className="absolute inset-0 flex flex-col items-center justify-center text-neutral-500 bg-neutral-950 z-10 min-h-[45vh]">
                  <Timer className="w-16 h-16 mb-4 opacity-20" />
                  <p className="text-lg">No track data loaded.</p>
                  <p className="text-sm">Upload a session or select one from the sidebar.</p>
                </div>
              ) : null}

              {/* Map Section (Top/Left) */}
              <div className={isEditing ? "h-[50vh] md:h-auto md:flex-1 relative" : activeTab === 'laps' ? "h-[45vh] md:h-auto md:flex-1 relative" : "h-[35vh] md:h-[45vh] relative"}>
                <TrackMap 
                  points={mapVisiblePoints}
                  gateDef={activeGateDef}
                  sectors={displayTrack?.sectors || []}
                  turns={isEditing ? (displayTrack?.turns || []) : enabledTurns}
                  referenceLine={mapReferenceLine}
                  selectedTurnId={selectedTurnId}
                  selectedSectorNumber={selectedSectorNumber}
                  activeTab={activeTab}
                  showTrackLayout={showTrackLayout}
                  currentTime={currentTime}
                  isEditing={isEditing}
                  editingTarget={editingTarget}
                  mapOffset={activeMapOffset}
                  focusKey={`${mapFocusKey}_${activeTab}_${selectedTurnId}_${selectedSectorNumber}_${selectedLap}_${focusScope}`}
                  highlightRange={zoomWindow}
                  laps={mapLaps}
                  lapsByColor={displayOptions.lapsByColor}
                  selectedLapNumber={selectedLap}
                  lineWidth={displayOptions.lineWidth}
                  refLineWidth={displayOptions.refLineWidth}
                  refLineOpacity={displayOptions.refLineOpacity}
                  refLineStyle={displayOptions.refLineStyle}
                  refLineColor={displayOptions.refLineColor}
                  onMapClick={handleMapClick}
                  onCenterDrag={handleCenterDrag}
                  onTurnGateDrag={handleTurnGateDrag}
                  onApexDrag={handleApexDrag}
                />
                <div className={`absolute p-2 text-xs rounded shadow bg-black/60 top-4 left-4 backdrop-blur-sm pointer-events-none flex items-center gap-2 ${isEditing ? 'hidden md:block' : ''}`}>
                  <p>{isEditing ? "Drag gates/apex on map or use editor tabs to define turns, sectors, and reference line." : 
                      activeTab === 'turns' ? "Map zoomed to active turn. Select turn or change focus scope." :
                      activeTab === 'sectors' ? "Map zoomed to active sector. Select sector or change focus scope." :
                      "Select a lap to isolate it, or open Config to configure sectors and turns."}</p>
                  {!isEditing && driftAlignment.driftMeters >= 0.25 && (
                    <span className="px-1.5 py-0.5 rounded bg-cyan-950/90 border border-cyan-500/50 text-cyan-300 font-mono text-[10px] whitespace-nowrap">
                      Drift aligned {driftAlignment.driftMeters.toFixed(1)}m
                    </span>
                  )}
                </div>

                {isEditing && tempTrack && (
                   <div className="hidden md:block">
                     <TrackEditor 
                       track={tempTrack}
                       activeLapPoints={visiblePoints}
                       sessionPoints={trackPoints}
                       selectedLap={currentLap}
                       laps={laps}
                       allSessions={allSessionsList}
                       activeBikeName={activeBikeName}
                       activeBikeId={activeBikeId}
                       isUpdating={!!activeTrack && activeTrack.id === tempTrack.id}
                       activeTab={editorTab}
                       onTabChange={setEditorTab}
                       editingTarget={editingTarget}
                       onEditingTargetChange={setEditingTarget}
                       onChange={handleEditorTrackChange}
                       onSave={handleSaveTrack}
                       onCancel={handleCancelEdit}
                     />
                   </div>
                )}
              </div>

              {/* Mobile Track Editor (placed cleanly below map so map is never obscured) */}
              {isEditing && tempTrack && (
                <div className="md:hidden border-t border-neutral-800 bg-neutral-900">
                  <TrackEditor 
                    track={tempTrack}
                    activeLapPoints={visiblePoints}
                    sessionPoints={trackPoints}
                    selectedLap={currentLap}
                    laps={laps}
                    allSessions={allSessionsList}
                    activeBikeName={activeBikeName}
                    activeBikeId={activeBikeId}
                    isUpdating={!!activeTrack && activeTrack.id === tempTrack.id}
                    activeTab={editorTab}
                    onTabChange={setEditorTab}
                    editingTarget={editingTarget}
                    onEditingTargetChange={setEditingTarget}
                    onChange={handleEditorTrackChange}
                    onSave={handleSaveTrack}
                    onCancel={handleCancelEdit}
                  />
                </div>
              )}
              
              {/* Bottom Area: Chart for Laps, Dashboard for Turns or Sectors */}
              {activeTab === 'laps' && !isEditing && (
                <div className="h-[25vh] md:h-[30vh] border-t border-neutral-800 p-2 sm:p-4 bg-neutral-900">
                  <TelemetryChart 
                    points={visiblePoints} 
                    currentTime={currentTime}
                    onTimeScrub={setCurrentTime}
                    onZoomChange={(startIdx, endIdx) => setZoomWindow([startIdx, endIdx])}
                    laps={activeLapList}
                    lapsByColor={displayOptions.lapsByColor}
                    selectedLapNumber={selectedLap}
                    removePitTime={displayOptions.removePitTime}
                    minMovingSpeedKmH={displayOptions.minMovingSpeedKmH}
                  />
                </div>
              )}

              {activeTab === 'turns' && (
                <div className="flex-1 min-h-[30vh] md:min-h-0 overflow-y-auto bg-neutral-900 border-t border-neutral-800">
                  <TurnDashboard 
                    track={displayTrack}
                    turns={enabledTurns}
                    selectedTurnId={selectedTurnId}
                    onSelectTurn={(id) => {
                      setSelectedTurnId(id);
                      setMapFocusKey('turn_' + id + '_' + Date.now());
                    }}
                    currentLap={currentLap}
                    selectedLapNumber={selectedLap}
                    onSelectLap={(lapNum) => {
                      setSelectedLap(lapNum);
                      if (lapNum !== null) setFocusScope('lap');
                    }}
                    sessionLaps={laps}
                    turnMetrics={turnMetrics}
                    allSessionTurnMetrics={allSessionTurnMetrics}
                    referenceLine={effectiveRefLine}
                    lapsByColor={displayOptions.lapsByColor}
                    onOpenTrackEditor={() => {
                      setActiveTab('config');
                    }}
                  />
                </div>
              )}

              {activeTab === 'sectors' && (
                <div className="flex-1 min-h-[30vh] md:min-h-0 overflow-y-auto bg-neutral-900 border-t border-neutral-800">
                  <SectorDashboard 
                    track={displayTrack}
                    selectedSectorNumber={selectedSectorNumber}
                    onSelectSector={(num) => {
                      setSelectedSectorNumber(num);
                      setMapFocusKey('sector_' + num + '_' + Date.now());
                    }}
                    focusScope={focusScope}
                    onSelectScope={setFocusScope}
                    currentLap={currentLap}
                    selectedLapNumber={selectedLap}
                    onSelectLap={(lapNum) => {
                      setSelectedLap(lapNum);
                      if (lapNum !== null) setFocusScope('lap');
                    }}
                    sessionLaps={laps}
                    daySessions={daySessionsData}
                    sectorMetrics={currentSectorMetrics}
                    allSessionSectorMetrics={allSessionSectorMetrics}
                    onOpenTrackEditor={() => {
                      setActiveTab('config');
                    }}
                  />
                </div>
              )}
            </div>

            {/* Sidebar (Session History & Laps) */}
            <div className="w-full md:w-88 bg-neutral-900 min-h-[30vh] md:min-h-0 z-20">
              <SessionSidebar 
                currentSessionId={currentSessionId}
                laps={laps}
                trackPoints={trackPoints}
                selectedLap={selectedLap}
                onSelectLap={(lapNum) => {
                  setSelectedLap(lapNum);
                  if (typeof window !== 'undefined' && window.innerWidth < 768 && lapNum !== null) {
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }
                }}
                onSelectSession={handleSelectSession}
                onClearSession={() => {
                  setTrackPoints([]);
                  setLaps([]);
                  setActiveTrack(null);
                  setCurrentSessionId(null);
                  setSelectedTurnId(null);
                }}
                refreshTrigger={refreshTrigger}
                lapsByColor={displayOptions.lapsByColor}
              />
            </div>
          </div>
        )}

        {activeTab === 'stats' && (
          <StatisticsTab />
        )}

        {activeTab === 'config' && (
          <ConfigPanel 
            onSelectTrack={(track) => {
              setActiveTab('laps');
              setActiveTrack(track);
              setIsEditing(false);
              setTempTrack(null);
              processLaps(trackPoints, track);
              setMapFocusKey('track_' + track.id + '_' + Date.now());
            }}
            onEditTrack={(track) => {
              setActiveTab('laps');
              setActiveTrack(track);
              setIsEditing(true);
              setTempTrack(JSON.parse(JSON.stringify(track)));
              setEditorTab('sf');
              setEditingTarget({ type: 'startFinish' });
              processLaps(trackPoints, track, undefined, true);
              setMapFocusKey('edit_' + track.id + '_' + Date.now());
            }}
            onCreateTrack={() => {
              enterCreateTrackMode();
              setActiveTab('laps');
            }}
            onConfigUpdated={() => {
              setRefreshTrigger(prev => prev + 1);
              fetchRemoteTracks().then(updatedTracks => {
                if (activeTrack) {
                  const refreshed = updatedTracks.find(t => t.id === activeTrack.id);
                  if (refreshed) setActiveTrack(refreshed);
                }
              }).catch(() => {});
            }}
            displayOptions={displayOptions}
            onUpdateDisplayOptions={handleUpdateDisplayOptions}
          />
        )}
      </div>

      {duplicateUpload && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl w-full max-w-md overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-950">
              <h2 className="text-lg font-bold text-white flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-500" />
                Duplicate Session
              </h2>
              <button onClick={() => setDuplicateUpload(null)} className="text-neutral-400 hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 text-sm text-neutral-300 space-y-4">
              <p>A session with the exact same start and end time already exists in the database.</p>
              <div className="bg-neutral-950 p-3 rounded border border-neutral-800">
                <p><span className="text-neutral-500">Existing ID:</span> {duplicateUpload.existing.id}</p>
                <p><span className="text-neutral-500">Uploaded:</span> {new Date(duplicateUpload.existing.created_at).toLocaleString()}</p>
                <p><span className="text-neutral-500">Rider:</span> {duplicateUpload.existing.rider_name || 'None'}</p>
              </div>
              <p>Do you want to replace it, or save this as a new independent session?</p>
            </div>
            <div className="p-4 border-t border-neutral-800 bg-neutral-950 flex justify-end gap-2">
              <button 
                onClick={() => setDuplicateUpload(null)}
                className="px-4 py-2 text-sm font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
              >
                Cancel
              </button>
              <button 
                onClick={async () => {
                  try {
                    await deleteSession(duplicateUpload.existing.id);
                    const sessionMeta = await uploadSession(duplicateUpload.file, { force: true });
                    setCurrentSessionId(sessionMeta.id);
                    const points = await fetchSessionData(sessionMeta.id);
                    await loadSessionPoints(points, sessionMeta.id);
                    setRefreshTrigger(prev => prev + 1);
                    setDuplicateUpload(null);
                  } catch (e) {
                    alert("Failed to replace session.");
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-500 rounded transition-colors"
              >
                Replace Old
              </button>
              <button 
                onClick={async () => {
                  try {
                    const sessionMeta = await uploadSession(duplicateUpload.file, { force: true });
                    setCurrentSessionId(sessionMeta.id);
                    const points = await fetchSessionData(sessionMeta.id);
                    await loadSessionPoints(points, sessionMeta.id);
                    setRefreshTrigger(prev => prev + 1);
                    setDuplicateUpload(null);
                  } catch (e) {
                    alert("Failed to save as new.");
                  }
                }}
                className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors"
              >
                Save as New
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
