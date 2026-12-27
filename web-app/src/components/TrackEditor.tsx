import { useState, useRef, useMemo } from 'react';
import type { SavedTrack, TrackSector, TrackTurn, ReferenceLine, ReferencePoint } from '../utils/trackManager';
import { setTrackReferenceLine, removeTrackReferenceLine } from '../utils/trackManager';
import type { TrackPoint } from '../utils/telemetryParser';
import type { Lap, GateDef } from '../utils/lapTimer';
import { formatLapTime, generateGateLine, detectLaps } from '../utils/lapTimer';
import type { SessionMeta } from '../utils/api';
import { fetchSessionData } from '../utils/api';
import { calibrateTrackFromPoints } from '../utils/trackCalibrator';
import type { CalibrationReport } from '../utils/trackCalibrator';
import { alignSessionPointsToBase } from '../utils/sessionDriftAligner';
import { Compass, Route, FileCheck, Trash2, Plus, Upload, Crosshair, Trophy, Bike, Loader2, ChevronDown, ChevronUp, Sparkles, RotateCcw, Eye } from 'lucide-react';

interface TrackEditorProps {
  track: SavedTrack;
  activeLapPoints?: TrackPoint[];
  sessionPoints?: TrackPoint[];
  selectedLap?: Lap | null;
  laps?: Lap[];
  allSessions?: SessionMeta[];
  activeBikeName?: string | null;
  activeBikeId?: string | null;
  isUpdating?: boolean;
  activeTab: 'sf' | 'sectors' | 'turns' | 'refLine' | 'calibrate';
  onTabChange: (tab: 'sf' | 'sectors' | 'turns' | 'refLine' | 'calibrate') => void;
  editingTarget: {
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  };
  onEditingTargetChange: (target: {
    type: 'startFinish' | 'sector' | 'turn';
    sectorId?: string;
    turnId?: string;
    element?: 'entry' | 'apex' | 'exit';
  }) => void;
  onChange: (updatedTrack: SavedTrack) => void;
  onSave: () => void;
  onCancel: () => void;
}

export default function TrackEditor({
  track,
  activeLapPoints = [],
  sessionPoints = [],
  selectedLap,
  allSessions = [],
  activeBikeName = null,
  activeBikeId = null,
  isUpdating,
  activeTab,
  onTabChange,
  editingTarget,
  onEditingTargetChange,
  onChange,
  onSave,
  onCancel
}: TrackEditorProps) {
  const currentOffsetLat = track.mapOffset?.lat || 0;
  const currentOffsetLng = track.mapOffset?.lng || 0;
  const refFileInputRef = useRef<HTMLInputElement>(null);

  const [selectedSectorId, setSelectedSectorId] = useState<string>(
    track.sectors[0]?.id || ''
  );
  const [selectedTurnId, setSelectedTurnId] = useState<string>(
    track.turns[0]?.id || ''
  );

  const [selectedBike, setSelectedBike] = useState<string>(activeBikeName || '');
  const [customBikeInput, setCustomBikeInput] = useState<string>('');
  const [isAddingCustomBike, setIsAddingCustomBike] = useState<boolean>(false);
  const [isLoadingFastest, setIsLoadingFastest] = useState<boolean>(false);
  const [fastestStatusMsg, setFastestStatusMsg] = useState<string>('');
  const [isMobileCollapsed, setIsMobileCollapsed] = useState<boolean>(false);

  // Calibration state
  const [calibSource, setCalibSource] = useState<string>('current');
  const [calibGlobalShift, setCalibGlobalShift] = useState<boolean>(true);
  const [calibAlignGates, setCalibAlignGates] = useState<boolean>(true);
  const [calibSnapApexes, setCalibSnapApexes] = useState<boolean>(true);
  const [isCalibrating, setIsCalibrating] = useState<boolean>(false);
  const [calibStatusMsg, setCalibStatusMsg] = useState<string>('');
  const [calibReport, setCalibReport] = useState<CalibrationReport | null>(null);
  const [preCalibTrack, setPreCalibTrack] = useState<SavedTrack | null>(null);
  const [postCalibTrack, setPostCalibTrack] = useState<SavedTrack | null>(null);
  const [calibPreviewMode, setCalibPreviewMode] = useState<'after' | 'before'>('after');
  const [showCalibDetails, setShowCalibDetails] = useState<boolean>(false);

  const NUDGE_METERS = 0.5;
  const nudgeLatStep = NUDGE_METERS / 111320;
  const nudgeLngStep = NUDGE_METERS / (111320 * Math.max(0.1, Math.cos(((track.startFinish.centerLngLat[1] || 0) * Math.PI) / 180)));

  // 1. S/F Changes
  const handleSFChange = (bearing: number, width: number, offsetLat: number, offsetLng: number) => {
    onChange({
      ...track,
      startFinish: {
        ...track.startFinish,
        bearing,
        widthMeters: width
      },
      mapOffset: { lat: offsetLat, lng: offsetLng }
    });
  };

  // 2. Sector Management
  const handleAddSector = () => {
    if (track.turns.length === 0) {
      alert("Please define turns first. Sectors are marked by corner entry or exit gates.");
      return;
    }
    const nextOrder = track.sectors.length + 1;
    const defaultTurn = track.turns[Math.min(nextOrder - 1, track.turns.length - 1)];
    const newSector: TrackSector = {
      id: `sec_${Date.now()}`,
      name: `Sector ${nextOrder}`,
      order: nextOrder,
      turnId: defaultTurn.id,
      boundary: 'exit'
    };
    const updatedSectors = [...track.sectors, newSector];
    setSelectedSectorId(newSector.id);
    onChange({ ...track, sectors: updatedSectors });
  };

  const handleUpdateSector = (sectorId: string, updates: Partial<TrackSector>) => {
    const updatedSectors = track.sectors.map(s => (s.id === sectorId ? { ...s, ...updates } : s));
    onChange({ ...track, sectors: updatedSectors });
  };

  const handleDeleteSector = (sectorId: string) => {
    const filtered = track.sectors.filter(s => s.id !== sectorId).map((s, idx) => ({ ...s, order: idx + 1 }));
    setSelectedSectorId(filtered[0]?.id || '');
    onChange({ ...track, sectors: filtered });
  };

  // 3. Turn Management
  const handleAddTurn = () => {
    const nextNum = track.turns.length + 1;
    const prevTurn = track.turns[track.turns.length - 1];
    const baseLngLat = prevTurn ? prevTurn.exitGate.centerLngLat : track.startFinish.centerLngLat;
    const baseBearing = prevTurn ? prevTurn.exitGate.bearing : track.startFinish.bearing;
    const newTurn: TrackTurn = {
      id: `turn_${Date.now()}`,
      turnNumber: nextNum,
      name: `Turn ${nextNum}`,
      direction: 'right',
      enabled: true,
      entryGate: {
        centerLngLat: [baseLngLat[0] + 0.0004, baseLngLat[1] + 0.0004],
        bearing: (baseBearing + 30) % 360,
        widthMeters: 20
      },
      exitGate: {
        centerLngLat: [baseLngLat[0] + 0.0008, baseLngLat[1] + 0.0008],
        bearing: (baseBearing + 60) % 360,
        widthMeters: 20
      },
      apex: {
        centerLngLat: [baseLngLat[0] + 0.0006, baseLngLat[1] + 0.0006],
        curbPosition: 'inside_right'
      }
    };
    const updatedTurns = [...track.turns, newTurn];
    setSelectedTurnId(newTurn.id);
    onEditingTargetChange({ type: 'turn', turnId: newTurn.id, element: 'apex' });
    onChange({ ...track, turns: updatedTurns });
  };

  const handleUpdateTurn = (turnId: string, updates: Partial<TrackTurn>) => {
    const updatedTurns = track.turns.map(t => (t.id === turnId ? { ...t, ...updates } : t));
    onChange({ ...track, turns: updatedTurns });
  };

  const handleDeleteTurn = (turnId: string) => {
    const filtered = track.turns.filter(t => t.id !== turnId).map((t, idx) => ({ ...t, turnNumber: idx + 1 }));
    setSelectedTurnId(filtered[0]?.id || '');
    onChange({ ...track, turns: filtered });
  };

  // 4. Reference Line Management
  const allRefLines: ReferenceLine[] = useMemo(() => {
    return (track.referenceLines && track.referenceLines.length > 0)
      ? track.referenceLines
      : (track.referenceLine ? [track.referenceLine] : []);
  }, [track.referenceLines, track.referenceLine]);

  const availableBikes = useMemo(() => {
    const set = new Set<string>();
    if (activeBikeName && activeBikeName.trim()) set.add(activeBikeName.trim());
    (allSessions || []).forEach(s => {
      if (s.bike_name && s.bike_name.trim()) set.add(s.bike_name.trim());
    });
    allRefLines.forEach(r => {
      if (r.bikeName && r.bikeName.trim()) set.add(r.bikeName.trim());
    });
    return Array.from(set);
  }, [allSessions, allRefLines, activeBikeName]);

  // Candidates among all sessions
  const candidateSessions = useMemo(() => {
    if (!allSessions || allSessions.length === 0) return [];
    const withLaps = allSessions.filter(s => s.best_lap_time && s.best_lap_time > 0);
    const trackMatched = withLaps.filter(s => s.track_name && s.track_name.toLowerCase() === track.name.toLowerCase());
    return trackMatched.length > 0 ? trackMatched : withLaps;
  }, [allSessions, track.name]);

  // All-time fastest session across all logged sessions
  const allTimeFastestSession = useMemo(() => {
    if (candidateSessions.length === 0) return null;
    return candidateSessions.reduce((best, s) => {
      if (!best) return s;
      return (s.best_lap_time || Infinity) < (best.best_lap_time || Infinity) ? s : best;
    }, null as SessionMeta | null);
  }, [candidateSessions]);

  // Bike-specific fastest session
  const bikeFastestSession = useMemo(() => {
    if (!selectedBike || candidateSessions.length === 0) return null;
    const forBike = candidateSessions.filter(s => s.bike_name?.toLowerCase() === selectedBike.toLowerCase());
    if (forBike.length === 0) return null;
    return forBike.reduce((best, s) => {
      if (!best) return s;
      return (s.best_lap_time || Infinity) < (best.best_lap_time || Infinity) ? s : best;
    }, null as SessionMeta | null);
  }, [candidateSessions, selectedBike]);

  const bikeNameToIdMap = useMemo(() => {
    const map = new Map<string, string>();
    if (activeBikeName && activeBikeId) {
      map.set(activeBikeName.trim().toLowerCase(), activeBikeId);
    }
    (allSessions || []).forEach(s => {
      if (s.bike_name && s.bike_id) {
        map.set(s.bike_name.trim().toLowerCase(), s.bike_id);
      }
    });
    allRefLines.forEach(r => {
      if (r.bikeName && r.bikeId) {
        map.set(r.bikeName.trim().toLowerCase(), r.bikeId);
      }
    });
    return map;
  }, [allSessions, allRefLines, activeBikeName, activeBikeId]);

  const resolveBikeId = (bikeName: string | null | undefined): string | null => {
    if (!bikeName || !bikeName.trim()) return null;
    return bikeNameToIdMap.get(bikeName.trim().toLowerCase()) || null;
  };

  // Set reference line from a historical session
  const handleSetSessionAsReference = async (sessionMeta: SessionMeta, bikeToAssign?: string | null) => {
    try {
      setIsLoadingFastest(true);
      setFastestStatusMsg(`Fetching session data for ${sessionMeta.original_filename || sessionMeta.id}...`);

      const rawPoints = await fetchSessionData(sessionMeta.id);
      if (!rawPoints || rawPoints.length < 10) {
        alert("Unable to load trajectory points for this session.");
        return;
      }

      setFastestStatusMsg("Detecting laps through start/finish gate...");
      const sfGate: GateDef = {
        id: 'sf',
        line: generateGateLine(track.startFinish.centerLngLat, track.startFinish.bearing, track.startFinish.widthMeters),
        bearing: track.startFinish.bearing,
        widthMeters: track.startFinish.widthMeters
      };
      const detectedLaps = detectLaps(rawPoints, sfGate);
      const valid = detectedLaps.filter(
        l => l.lapTimeMs > 0 && l.points.length > 5 && l.lapNumber > 0 && l.lapType !== 'pre-lap' && l.lapType !== 'post-lap'
      );
      if (valid.length === 0) {
        alert("No valid laps detected in that session with current start/finish gate.");
        return;
      }

      const bestLap = valid.reduce((best, l) => (l.lapTimeMs < best.lapTimeMs ? l : best), valid[0]);
      const lapStartMs = bestLap.points[0]?.time?.getTime() ?? 0;

      const refPoints: ReferencePoint[] = bestLap.points.map(p => ({
        lat: p.lat,
        lng: p.lng,
        speedKmH: p.speedKmH,
        timeMs: p.time.getTime() - lapStartMs
      }));

      const assignedBike = bikeToAssign !== undefined ? bikeToAssign : (selectedBike || sessionMeta.bike_name || null);
      const assignedBikeId = resolveBikeId(assignedBike) || (assignedBike === sessionMeta.bike_name ? (sessionMeta.bike_id || null) : null);

      const newRef: ReferenceLine = {
        id: `ref_${Date.now()}`,
        name: `${assignedBike ? assignedBike + ' ' : ''}Fastest Lap (L${bestLap.lapNumber} - ${formatLapTime(bestLap.lapTimeMs)})`,
        bikeId: assignedBikeId,
        bikeName: assignedBike,
        sessionId: sessionMeta.id,
        lapNumber: bestLap.lapNumber,
        lapTimeMs: bestLap.lapTimeMs,
        createdAt: new Date().toISOString(),
        points: refPoints
      };

      const updated = setTrackReferenceLine(track, newRef);
      onChange(updated);
      alert(`Lap ${bestLap.lapNumber} (${formatLapTime(bestLap.lapTimeMs)}) set as reference line for ${assignedBike || 'All Bikes'}!`);
    } catch (err: any) {
      console.error("Error setting session as reference", err);
      alert(`Failed to set session as reference: ${err?.message || err}`);
    } finally {
      setIsLoadingFastest(false);
      setFastestStatusMsg('');
    }
  };

  const handleSetLapAsReference = (lapToUse: Lap) => {
    if (!lapToUse || !lapToUse.points || lapToUse.points.length < 5) {
      alert("No valid lap trajectory points available.");
      return;
    }
    const lapStartMs = lapToUse.points[0]?.time?.getTime() ?? 0;
    const refPoints: ReferencePoint[] = lapToUse.points.map(p => ({
      lat: p.lat,
      lng: p.lng,
      speedKmH: p.speedKmH,
      timeMs: p.time.getTime() - lapStartMs
    }));

    const assignedBike = selectedBike || activeBikeName || null;
    const assignedBikeId = resolveBikeId(assignedBike);

    const refLine: ReferenceLine = {
      id: `ref_${Date.now()}`,
      name: `${assignedBike ? assignedBike + ' ' : ''}Lap ${lapToUse.lapNumber} (${formatLapTime(lapToUse.lapTimeMs)})`,
      bikeId: assignedBikeId,
      bikeName: assignedBike,
      lapNumber: lapToUse.lapNumber,
      lapTimeMs: lapToUse.lapTimeMs,
      createdAt: new Date().toISOString(),
      points: refPoints
    };

    const updated = setTrackReferenceLine(track, refLine);
    onChange(updated);
    alert(`Lap ${lapToUse.lapNumber} set as reference line for ${assignedBike || 'All Bikes'}!`);
  };

  const handleDeleteSpecificReferenceLine = (refId: string) => {
    const updated = removeTrackReferenceLine(track, refId);
    onChange(updated);
  };

  const handleSetTrajectoryAsReference = () => {
    if (activeLapPoints.length < 5) return;
    const trajStartMs = activeLapPoints[0]?.time?.getTime() ?? 0;
    const refPoints: ReferencePoint[] = activeLapPoints.map(p => ({
      lat: p.lat,
      lng: p.lng,
      speedKmH: p.speedKmH,
      timeMs: p.time.getTime() - trajStartMs
    }));
    const assignedBike = selectedBike || activeBikeName || null;
    const assignedBikeId = resolveBikeId(assignedBike);
    const refLine: ReferenceLine = {
      id: `ref_${Date.now()}`,
      name: `${assignedBike ? assignedBike + ' ' : ''}Session Trajectory`,
      bikeId: assignedBikeId,
      bikeName: assignedBike,
      createdAt: new Date().toISOString(),
      points: refPoints
    };
    const updated = setTrackReferenceLine(track, refLine);
    onChange(updated);
    alert(`Session trajectory set as reference line for ${assignedBike || 'All Bikes'}!`);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const text = event.target?.result as string;
        let points: ReferencePoint[] = [];

        if (file.name.endsWith('.json')) {
          const parsed = JSON.parse(text);
          if (Array.isArray(parsed)) {
            points = parsed.map(p => ({
              lat: Number(p.lat || p.latitude),
              lng: Number(p.lng || p.lon || p.longitude),
              speedKmH: Number(p.speedKmH || p.speed || 0)
            }));
          } else if (Array.isArray(parsed.points)) {
            points = parsed.points.map((p: any) => ({
              lat: Number(p.lat || p.latitude),
              lng: Number(p.lng || p.lon || p.longitude),
              speedKmH: Number(p.speedKmH || p.speed || 0)
            }));
          }
        } else {
          // CSV parsing
          const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
          const headers = lines[0].toLowerCase().split(',');
          const latIdx = headers.findIndex(h => h.includes('lat'));
          const lngIdx = headers.findIndex(h => h.includes('lon') || h.includes('lng'));
          const speedIdx = headers.findIndex(h => h.includes('speed'));

          if (latIdx !== -1 && lngIdx !== -1) {
            for (let i = 1; i < lines.length; i++) {
              const cols = lines[i].split(',');
              const lat = parseFloat(cols[latIdx]);
              const lng = parseFloat(cols[lngIdx]);
              const speed = speedIdx !== -1 ? parseFloat(cols[speedIdx]) : 0;
              if (!isNaN(lat) && !isNaN(lng)) {
                points.push({ lat, lng, speedKmH: isNaN(speed) ? 0 : speed });
              }
            }
          }
        }

        if (points.length < 2) {
          alert("Invalid reference line file. Expected coordinates (lat, lng).");
          return;
        }

        const assignedBike = selectedBike || null;
        const assignedBikeId = resolveBikeId(assignedBike);
        const newRef: ReferenceLine = {
          id: `ref_${Date.now()}`,
          name: `${assignedBike ? assignedBike + ' ' : ''}${file.name.replace(/\.[^/.]+$/, "")}`,
          bikeId: assignedBikeId,
          bikeName: assignedBike,
          createdAt: new Date().toISOString(),
          points
        };

        const updated = setTrackReferenceLine(track, newRef);
        onChange(updated);
        alert(`Successfully imported reference line with ${points.length} points for ${assignedBike || 'All Bikes'}!`);
      } catch (err) {
        console.error("Failed to parse reference file", err);
        alert("Failed to parse reference line file. Please ensure it is valid JSON or CSV.");
      }
    };
    reader.readAsText(file);
  };

  const activeSector = track.sectors.find(s => s.id === selectedSectorId) || track.sectors[0];
  const activeTurn = track.turns.find(t => t.id === selectedTurnId) || track.turns[0];

  // Sessions filtered strictly to this track (or untagged sessions only if none match yet)
  const calibrationSessions = useMemo(() => {
    const sorted = [...(allSessions || [])].sort(
      (a, b) => new Date(b.start_time).getTime() - new Date(a.start_time).getTime()
    );
    const matched = sorted.filter(
      s => s.track_name && s.track_name.toLowerCase() === track.name.toLowerCase()
    );
    const unassigned = sorted.filter(s => !s.track_name || !s.track_name.trim());
    const relevant = matched.length > 0 ? matched : unassigned;
    const uniqueDays = new Set(
      matched.map(s => new Date(s.start_time).toISOString().slice(0, 10))
    ).size;
    return { matched, relevant, uniqueDays };
  }, [allSessions, track.name]);

  const handleRunCalibration = async () => {
    try {
      setIsCalibrating(true);
      setCalibStatusMsg('Loading GPS telemetry...');

      const pointsToUse = await loadCalibrationPoints(setCalibStatusMsg);

      if (pointsToUse.length < 20) {
        alert('Not enough GPS points available to calibrate. Load or select a session with recorded laps first.');
        return;
      }

      setCalibStatusMsg('Computing optimal track alignment...');
      const baseTrack = preCalibTrack && calibPreviewMode === 'before' ? preCalibTrack : track;
      const result = calibrateTrackFromPoints(baseTrack, pointsToUse, {
        globalShift: calibGlobalShift,
        alignGates: calibAlignGates,
        snapApexes: calibSnapApexes,
      });

      setPreCalibTrack(baseTrack);
      setPostCalibTrack(result.calibratedTrack);
      setCalibReport(result.report);
      setCalibPreviewMode('after');
      onChange(result.calibratedTrack);
    } catch (err: any) {
      console.error('Track calibration failed:', err);
      alert(`Calibration failed: ${err?.message || err}`);
    } finally {
      setIsCalibrating(false);
      setCalibStatusMsg('');
    }
  };

  const handleToggleCalibPreview = (mode: 'before' | 'after') => {
    setCalibPreviewMode(mode);
    if (mode === 'before' && preCalibTrack) {
      onChange(preCalibTrack);
    } else if (mode === 'after' && postCalibTrack) {
      onChange(postCalibTrack);
    }
  };

  const handleRevertCalibration = () => {
    if (preCalibTrack) {
      onChange(preCalibTrack);
    }
    setPreCalibTrack(null);
    setPostCalibTrack(null);
    setCalibReport(null);
    setCalibPreviewMode('after');
  };

  const extractRegularLapPoints = (rawPts: TrackPoint[], maxSampledLaps?: number): TrackPoint[] => {
    if (rawPts.length < 20 || !track.startFinish?.centerLngLat) return rawPts;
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
    const detected = detectLaps(rawPts, sfGate);
    let regularLaps = detected.filter(
      l => l.lapType === 'regular' && l.lapNumber > 0 && l.points.length > 5
    );
    // Randomly sample up to maxSampledLaps from this session when aggregating across many sessions/days
    if (maxSampledLaps && regularLaps.length > maxSampledLaps) {
      const shuffled = [...regularLaps];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
      }
      regularLaps = shuffled
        .slice(0, maxSampledLaps)
        .sort((a, b) => a.startTime.getTime() - b.startTime.getTime());
    }
    const regularPts = regularLaps.flatMap(l => l.points);
    // Fallback to raw points only when 0 regular laps are detected (e.g. uncalibrated S/F gate)
    return regularPts.length >= 20 ? regularPts : rawPts;
  };

  const loadCalibrationPoints = async (setStatus: (msg: string) => void): Promise<TrackPoint[]> => {
    let pointsToUse: TrackPoint[] = [];
    if (calibSource === 'current') {
      let raw = sessionPoints.length >= 20 ? sessionPoints : activeLapPoints;
      if (raw.length < 20 && calibrationSessions.relevant.length > 0) {
        const latest = calibrationSessions.relevant[0];
        setStatus(`Fetching ${latest.original_filename || latest.id}...`);
        raw = await fetchSessionData(latest.id);
      }
      pointsToUse = extractRegularLapPoints(raw);
    } else if (calibSource === 'all_track') {
      // Group matched sessions by day and pick round-robin across ALL days (up to 10 sessions)
      // so every riding day is represented, then randomly sample up to 3 regular laps per session.
      const byDay = new Map<string, SessionMeta[]>();
      for (const s of calibrationSessions.matched) {
        const dayKey = new Date(s.start_time).toISOString().slice(0, 10);
        const list = byDay.get(dayKey) || [];
        list.push(s);
        byDay.set(dayKey, list);
      }
      // Shuffle sessions within each day (keeping the newest session on the newest day as canonical base)
      const dayKeys = Array.from(byDay.keys()).sort((a, b) => b.localeCompare(a));
      const dayBuckets = dayKeys.map((key, dayIdx) => {
        const list = [...(byDay.get(key) || [])];
        if (dayIdx > 0 || list.length > 1) {
          const startAt = dayIdx === 0 ? 1 : 0;
          for (let i = list.length - 1; i > startAt; i--) {
            const j = startAt + Math.floor(Math.random() * (i - startAt + 1));
            [list[i], list[j]] = [list[j], list[i]];
          }
        }
        return list;
      });

      const MAX_SESSIONS = 10;
      const selectedSessions: SessionMeta[] = [];
      let round = 0;
      while (selectedSessions.length < MAX_SESSIONS) {
        let addedAny = false;
        for (const bucket of dayBuckets) {
          if (round < bucket.length && selectedSessions.length < MAX_SESSIONS) {
            selectedSessions.push(bucket[round]);
            addedAny = true;
          }
        }
        if (!addedAny) break;
        round++;
      }

      const sessionChunks: { startMs: number; pts: TrackPoint[] }[] = [];
      let baseSessionPts: TrackPoint[] | null = null;
      for (let i = 0; i < selectedSessions.length; i++) {
        setStatus(`Fetching & aligning session ${i + 1}/${selectedSessions.length}...`);
        const rawPts = await fetchSessionData(selectedSessions[i].id);
        const pts = extractRegularLapPoints(rawPts, 3);
        if (pts.length === 0) continue;
        const startMs = new Date(selectedSessions[i].start_time).getTime();
        if (!baseSessionPts) {
          baseSessionPts = pts;
          sessionChunks.push({ startMs, pts });
        } else {
          const alignedPts = alignSessionPointsToBase(baseSessionPts, pts, 8);
          sessionChunks.push({ startMs, pts: alignedPts });
        }
      }
      sessionChunks.sort((a, b) => a.startMs - b.startMs);
      for (const chunk of sessionChunks) {
        pointsToUse.push(...chunk.pts);
      }
    } else {
      setStatus('Fetching selected session...');
      const raw = await fetchSessionData(calibSource);
      pointsToUse = extractRegularLapPoints(raw);
    }
    return pointsToUse;
  };


  return (
    <div className="w-full md:absolute md:top-4 md:right-4 md:w-84 bg-neutral-900 md:border md:border-neutral-700 md:rounded-xl md:shadow-2xl p-3 md:p-4 text-white z-20 md:backdrop-blur-md md:bg-opacity-95 flex flex-col md:max-h-[85vh] overflow-hidden">
      
      {/* Header */}
      <div className="flex items-center justify-between pb-2.5 md:pb-3 border-b border-neutral-800">
        <div className="min-w-0">
          <h3 className="text-sm font-bold text-white uppercase tracking-wider flex items-center gap-1.5">
            <Route className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            Track Definition Editor
          </h3>
          <p className="text-[11px] text-neutral-400 truncate max-w-[200px]">{track.name}</p>
        </div>
        <button
          type="button"
          onClick={() => setIsMobileCollapsed(prev => !prev)}
          className="md:hidden flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-neutral-800 hover:bg-neutral-700 text-neutral-300 rounded border border-neutral-700"
        >
          {isMobileCollapsed ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronUp className="w-3.5 h-3.5" />}
          {isMobileCollapsed ? 'Expand' : 'Hide'}
        </button>
      </div>

      <div className={`${isMobileCollapsed ? 'hidden md:flex' : 'flex'} flex-col flex-1 min-h-0 overflow-hidden`}>
      {/* Tabs */}
      <div className="grid grid-cols-5 gap-1 p-1 bg-neutral-950 rounded-lg my-3 border border-neutral-800 text-[10px] font-semibold">
        <button
          onClick={() => {
            onTabChange('sf');
            onEditingTargetChange({ type: 'startFinish' });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'sf' ? 'bg-emerald-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          S / F
        </button>
        <button
          onClick={() => {
            onTabChange('sectors');
            if (activeSector) onEditingTargetChange({ type: 'sector', sectorId: activeSector.id });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'sectors' ? 'bg-amber-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Sec ({track.sectors.length > 0 ? track.sectors.length + 1 : 1})
        </button>
        <button
          onClick={() => {
            onTabChange('turns');
            if (activeTurn) onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'apex' });
          }}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'turns' ? 'bg-purple-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Turns ({track.turns.length})
        </button>
        <button
          onClick={() => onTabChange('refLine')}
          className={`py-1.5 rounded transition-colors text-center ${activeTab === 'refLine' ? 'bg-sky-600 text-white shadow' : 'text-neutral-400 hover:text-white'}`}
        >
          Ref
        </button>
        <button
          onClick={() => onTabChange('calibrate')}
          className={`py-1.5 rounded transition-colors text-center flex items-center justify-center gap-0.5 ${activeTab === 'calibrate' ? 'bg-fuchsia-600 text-white shadow' : 'text-fuchsia-300/80 hover:text-white'}`}
          title="Auto-Calibrate from GPS Logs"
        >
          <Sparkles className="w-3 h-3 flex-shrink-0" />
          <span>Auto</span>
        </button>
      </div>

      {/* Tab Body */}
      <div className="flex-1 overflow-y-auto space-y-4 pr-1 text-xs">
        
        {/* TAB 1: START/FINISH */}
        {activeTab === 'sf' && (
          <div className="space-y-4">
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <label className="text-neutral-400 mb-1 flex justify-between font-medium">
                Gate Direction (Bearing)
                <span className="text-emerald-400 font-mono font-bold">{track.startFinish.bearing}°</span>
              </label>
              <input 
                type="range" min="0" max="359" value={track.startFinish.bearing}
                onChange={(e) => handleSFChange(parseInt(e.target.value), track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng)}
                className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
              />
            </div>

            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <label className="text-neutral-400 mb-1 flex justify-between font-medium">
                Gate Width
                <span className="text-emerald-400 font-mono font-bold">{track.startFinish.widthMeters}m</span>
              </label>
              <input 
                type="range" min="5" max="40" value={track.startFinish.widthMeters}
                onChange={(e) => handleSFChange(track.startFinish.bearing, parseInt(e.target.value), currentOffsetLat, currentOffsetLng)}
                className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-emerald-500"
              />
            </div>

            <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800 space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-neutral-400 font-medium">
                  Map Offset Calibration (0.5m)
                </label>
                {(Math.abs(currentOffsetLat) > 1e-7 || Math.abs(currentOffsetLng) > 1e-7) && (
                  <button
                    type="button"
                    onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, 0, 0)}
                    className="text-[10px] text-rose-400 hover:text-rose-300 font-semibold"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="text-center font-mono text-[10px] text-emerald-400">
                {(() => {
                  const refLat = track.startFinish.centerLngLat[1] || 0;
                  const nM = currentOffsetLat * 111320;
                  const eM = currentOffsetLng * 111320 * Math.cos((refLat * Math.PI) / 180);
                  return `${eM >= 0 ? '+' : ''}${eM.toFixed(1)}m E, ${nM >= 0 ? '+' : ''}${nM.toFixed(1)}m N`;
                })()}
              </div>
              <div className="flex flex-col items-center gap-1">
                <button 
                  onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat + nudgeLatStep, currentOffsetLng)}
                  className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                >↑</button>
                <div className="flex gap-4">
                  <button 
                    onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng - nudgeLngStep)}
                    className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                  >←</button>
                  <button 
                    onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat, currentOffsetLng + nudgeLngStep)}
                    className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                  >→</button>
                </div>
                <button 
                  onClick={() => handleSFChange(track.startFinish.bearing, track.startFinish.widthMeters, currentOffsetLat - nudgeLatStep, currentOffsetLng)}
                  className="bg-neutral-800 hover:bg-neutral-700 px-3 py-1 rounded font-bold"
                >↓</button>
              </div>
            </div>
            <p className="text-[11px] text-neutral-500 italic text-center">Drag the green S/F handle directly on the map to relocate.</p>
          </div>
        )}

        {/* TAB 2: SECTORS */}
        {activeTab === 'sectors' && (() => {
          const getTurnBoundaryLabel = (turnId: string, boundary: 'entry' | 'exit') => {
            const turn = track.turns.find(t => t.id === turnId);
            if (!turn) return 'Unassigned Gate';
            return `T${turn.turnNumber} ${boundary === 'entry' ? 'Entry' : 'Exit'}`;
          };

          const getSectorStartLabel = (idx: number) => {
            if (idx === 0) return 'Start/Finish Line';
            const prevSec = track.sectors[idx - 1];
            return prevSec ? getTurnBoundaryLabel(prevSec.turnId, prevSec.boundary) : 'Start/Finish Line';
          };

          const activeSectorIdx = track.sectors.findIndex(s => s.id === activeSector?.id);

          return (
            <div className="space-y-3">
              <div className="bg-neutral-950/80 border border-neutral-800 rounded-lg p-2.5 text-[11px] text-neutral-400 leading-relaxed">
                Each sector starts where the previous one ended (Sector 1 starts at <span className="text-emerald-400 font-semibold">Start/Finish</span>) and the final sector automatically ends back at the <span className="text-emerald-400 font-semibold">Finish Line</span>. Simply choose the <span className="text-amber-300 font-semibold">endpoint</span> for each intermediate sector below.
              </div>

              <button
                onClick={handleAddSector}
                className="w-full flex items-center justify-center gap-1.5 bg-amber-600/20 hover:bg-amber-600/30 text-amber-300 border border-amber-600/40 py-2 rounded-lg font-semibold transition-colors"
              >
                <Plus className="w-4 h-4" /> Add Sector Split (Endpoint)
              </button>

              {track.sectors.length === 0 ? (
                <div className="text-center py-5 px-3 bg-neutral-950 rounded-lg border border-neutral-800 text-neutral-400 space-y-1">
                  <p className="font-semibold text-neutral-300">1 Full-Lap Sector (S/F → Finish Line)</p>
                  <p className="text-[11px] text-neutral-500">
                    Click &ldquo;Add Sector Split&rdquo; above to define Sector 1&apos;s endpoint (e.g. T4 Entry). To have 3 sectors total, add 2 split endpoints (for Sector 1 and Sector 2) — Sector 3 will automatically run from Sector 2&apos;s end to the Finish Line.
                  </p>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {/* Visual Chain of All Resulting Sectors (S1 .. S_{N+1}) */}
                  <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800 space-y-1.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 flex items-center justify-between">
                      <span>Track Sector Layout ({track.sectors.length + 1} Sectors)</span>
                      <span className="text-amber-400 font-mono">{track.sectors.length} split{track.sectors.length > 1 ? 's' : ''}</span>
                    </div>
                    <div className="space-y-1">
                      {track.sectors.map((sec, idx) => {
                        const isSelected = activeSector?.id === sec.id;
                        const startLbl = getSectorStartLabel(idx);
                        const endLbl = getTurnBoundaryLabel(sec.turnId, sec.boundary);
                        return (
                          <button
                            key={sec.id}
                            type="button"
                            onClick={() => {
                              setSelectedSectorId(sec.id);
                              onEditingTargetChange({ type: 'sector', sectorId: sec.id });
                            }}
                            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left transition-colors border ${
                              isSelected
                                ? 'bg-amber-500/20 border-amber-500/60 text-white'
                                : 'bg-neutral-900/70 border-neutral-800/80 text-neutral-300 hover:bg-neutral-800'
                            }`}
                          >
                            <span className="font-bold text-amber-400 text-[11px]">Sector {idx + 1}</span>
                            <span className="text-[11px] font-mono truncate ml-2">
                              <span className="text-neutral-400">{startLbl}</span>
                              <span className="text-neutral-500 mx-1">→</span>
                              <span className="text-amber-300 font-semibold">{endLbl}</span>
                            </span>
                          </button>
                        );
                      })}

                      {/* Automatic Final Sector ending at Finish Line */}
                      <div className="w-full flex items-center justify-between px-2.5 py-1.5 rounded bg-emerald-950/20 border border-emerald-800/40 text-neutral-300">
                        <span className="font-bold text-emerald-400 text-[11px]">
                          Sector {track.sectors.length + 1} <span className="text-[9px] font-normal text-emerald-400/80 uppercase">(Auto)</span>
                        </span>
                        <span className="text-[11px] font-mono truncate ml-2">
                          <span className="text-neutral-400">{getSectorStartLabel(track.sectors.length)}</span>
                          <span className="text-neutral-500 mx-1">→</span>
                          <span className="text-emerald-400 font-semibold">Finish Line (S/F)</span>
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Editor for Selected Intermediate Sector Endpoint */}
                  {activeSector && activeSectorIdx !== -1 && (
                    <div className="bg-neutral-950 p-3 rounded-lg border border-amber-500/30 space-y-2.5">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="text-xs font-bold text-amber-300">
                            Edit Sector {activeSectorIdx + 1}
                          </div>
                          <div className="text-[10px] text-neutral-400">
                            Starts at: <span className="text-neutral-200 font-semibold">{getSectorStartLabel(activeSectorIdx)}</span>
                          </div>
                        </div>
                        <button
                          onClick={() => handleDeleteSector(activeSector.id)}
                          className="p-1.5 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded transition-colors"
                          title={`Delete Sector ${activeSectorIdx + 1} split`}
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>

                      {track.turns.length === 0 ? (
                        <p className="text-amber-400/80 text-[11px] bg-amber-950/20 p-2.5 rounded border border-amber-500/20 text-center">
                          Define turns first to select a corner entry/exit gate as this sector&apos;s endpoint.
                        </p>
                      ) : (
                        <div className="bg-neutral-900/90 p-2.5 rounded-lg border border-neutral-800 space-y-2">
                          <label className="text-amber-300 font-semibold flex items-center gap-1.5 text-xs">
                            <Crosshair className="w-3.5 h-3.5 text-amber-400" />
                            Sector {activeSectorIdx + 1} Ends At:
                          </label>
                          <select
                            value={`${activeSector.turnId}:${activeSector.boundary}`}
                            onChange={(e) => {
                              const [turnId, boundary] = e.target.value.split(':') as [string, 'entry' | 'exit'];
                              const turn = track.turns.find(t => t.id === turnId);
                              handleUpdateSector(activeSector.id, {
                                turnId,
                                boundary,
                                name: `Sector ${activeSectorIdx + 1} (T${turn?.turnNumber ?? ''} ${boundary === 'entry' ? 'In' : 'Out'})`
                              });
                            }}
                            className="w-full bg-neutral-800 border border-neutral-700 rounded px-2.5 py-2 text-white text-xs focus:outline-none focus:border-amber-500 cursor-pointer"
                          >
                            <option value="" disabled>-- Select Sector Endpoint --</option>
                            {track.turns.map(t => (
                              <optgroup key={t.id} label={`Turn ${t.turnNumber}: ${t.name}`}>
                                <option value={`${t.id}:entry`}>Turn {t.turnNumber} Entry ({t.name})</option>
                                <option value={`${t.id}:exit`}>Turn {t.turnNumber} Exit ({t.name})</option>
                              </optgroup>
                            ))}
                          </select>

                          {(() => {
                            const linkedTurn = track.turns.find(t => t.id === activeSector.turnId);
                            if (!linkedTurn) return null;
                            const linkedGate = activeSector.boundary === 'entry' ? linkedTurn.entryGate : linkedTurn.exitGate;
                            return (
                              <div className="text-[11px] text-neutral-400 bg-neutral-950 p-2 rounded border border-neutral-800 space-y-1">
                                <div className="flex justify-between">
                                  <span>Sector {activeSectorIdx + 1} Range:</span>
                                  <span className="text-amber-300 font-semibold">
                                    {getSectorStartLabel(activeSectorIdx)} → T{linkedTurn.turnNumber} {activeSector.boundary === 'entry' ? 'Entry' : 'Exit'}
                                  </span>
                                </div>
                                <div className="flex justify-between">
                                  <span>Endpoint Gate:</span>
                                  <span className="font-mono text-neutral-300">{linkedGate?.widthMeters ?? 20}m • {linkedGate?.bearing ?? 0}°</span>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })()}

        {/* TAB 3: TURNS */}
        {activeTab === 'turns' && (
          <div className="space-y-3">
            <button
              onClick={handleAddTurn}
              className="w-full flex items-center justify-center gap-1.5 bg-purple-600/20 hover:bg-purple-600/30 text-purple-300 border border-purple-600/40 py-2 rounded-lg font-semibold transition-colors"
            >
              <Plus className="w-4 h-4" /> Add Turn (Corner)
            </button>

            {track.turns.length === 0 ? (
              <div className="text-center py-6 text-neutral-500">
                <p>No turns configured.</p>
                <p className="text-[11px] mt-1">Define turns to analyze entry speed, min speed, exit speed & apex.</p>
              </div>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {track.turns.map(turn => {
                    const isTurnDisabled = turn.enabled === false;
                    return (
                      <button
                        key={turn.id}
                        onClick={() => {
                          setSelectedTurnId(turn.id);
                          onEditingTargetChange({ type: 'turn', turnId: turn.id, element: 'apex' });
                        }}
                        className={`px-3 py-1 rounded font-medium whitespace-nowrap transition-colors ${
                          selectedTurnId === turn.id 
                            ? (isTurnDisabled ? 'bg-neutral-700 text-white font-bold ring-1 ring-neutral-500' : 'bg-purple-600 text-white font-bold') 
                            : (isTurnDisabled ? 'bg-neutral-900/60 text-neutral-500 line-through' : 'bg-neutral-800 text-neutral-400 hover:text-white')
                        }`}
                      >
                        T{turn.turnNumber} ({turn.direction === 'left' ? 'L' : 'R'}){isTurnDisabled ? ' (off)' : ''}
                      </button>
                    );
                  })}
                </div>

                {activeTurn && (
                  <div className="bg-neutral-950 p-3 rounded-lg border border-neutral-800 space-y-3 mt-2">
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={activeTurn.name}
                        onChange={(e) => handleUpdateTurn(activeTurn.id, { name: e.target.value })}
                        className="bg-neutral-800 border border-neutral-700 px-2 py-1 rounded text-white font-medium flex-1"
                        placeholder="Turn Name"
                      />
                      <div className="flex bg-neutral-800 p-0.5 rounded border border-neutral-700 text-[10px]">
                        <button
                          onClick={() => handleUpdateTurn(activeTurn.id, { direction: 'left', apex: { ...activeTurn.apex, curbPosition: 'inside_left' } })}
                          className={`px-2 py-1 rounded font-bold ${activeTurn.direction === 'left' ? 'bg-purple-600 text-white' : 'text-neutral-400'}`}
                        >
                          Left
                        </button>
                        <button
                          onClick={() => handleUpdateTurn(activeTurn.id, { direction: 'right', apex: { ...activeTurn.apex, curbPosition: 'inside_right' } })}
                          className={`px-2 py-1 rounded font-bold ${activeTurn.direction === 'right' ? 'bg-purple-600 text-white' : 'text-neutral-400'}`}
                        >
                          Right
                        </button>
                      </div>
                      <button
                        onClick={() => handleDeleteTurn(activeTurn.id)}
                        className="p-1.5 text-neutral-400 hover:text-red-400 hover:bg-neutral-800 rounded transition-colors"
                        title="Delete Turn"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>

                    {/* Enable / Disable in Analysis Toggle */}
                    <label className="flex items-center justify-between text-xs text-neutral-300 cursor-pointer bg-neutral-900/90 px-3 py-2 rounded border border-neutral-800 hover:border-neutral-700 select-none transition-colors">
                      <div className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={activeTurn.enabled !== false}
                          onChange={(e) => handleUpdateTurn(activeTurn.id, { enabled: e.target.checked })}
                          className="rounded border-neutral-700 bg-neutral-800 text-purple-600 focus:ring-purple-500 w-4 h-4 cursor-pointer"
                        />
                        <span className="font-medium">Include in Turn Analysis & Navigation</span>
                      </div>
                      <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded ${activeTurn.enabled !== false ? 'bg-emerald-950 text-emerald-300 border border-emerald-800/40' : 'bg-neutral-800 text-neutral-400'}`}>
                        {activeTurn.enabled !== false ? 'Active' : 'Disabled'}
                      </span>
                    </label>

                    {/* Turn Element Sub-selector */}
                    <div className="grid grid-cols-3 gap-1 bg-neutral-900 p-1 rounded border border-neutral-800 text-center font-semibold">
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'entry' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'entry' ? 'bg-cyan-600 text-white' : 'text-cyan-400 hover:bg-neutral-800'}`}
                      >
                        Entry In
                      </button>
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'apex' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'apex' ? 'bg-purple-600 text-white' : 'text-purple-400 hover:bg-neutral-800'}`}
                      >
                        Apex Pin
                      </button>
                      <button
                        onClick={() => onEditingTargetChange({ type: 'turn', turnId: activeTurn.id, element: 'exit' })}
                        className={`py-1 rounded transition-colors ${editingTarget.element === 'exit' ? 'bg-orange-600 text-white' : 'text-orange-400 hover:bg-neutral-800'}`}
                      >
                        Exit Out
                      </button>
                    </div>

                    {/* Entry Controls */}
                    {editingTarget.element === 'entry' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Entry Gate Bearing
                            <span className="text-cyan-400 font-mono">{activeTurn.entryGate.bearing}°</span>
                          </label>
                          <input 
                            type="range" min="0" max="359" value={activeTurn.entryGate.bearing}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              entryGate: { ...activeTurn.entryGate, bearing: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-cyan-500"
                          />
                        </div>
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Entry Gate Width
                            <span className="text-cyan-400 font-mono">{activeTurn.entryGate.widthMeters}m</span>
                          </label>
                          <input 
                            type="range" min="5" max="40" value={activeTurn.entryGate.widthMeters}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              entryGate: { ...activeTurn.entryGate, widthMeters: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-cyan-500"
                          />
                        </div>
                        <p className="text-[11px] text-cyan-400 italic text-center">Drag cyan Entry handle on map to relocate.</p>
                      </div>
                    )}

                    {/* Apex Details */}
                    {editingTarget.element === 'apex' && (
                      <div className="space-y-2 pt-1 text-center">
                        <div className="flex items-center justify-center gap-2 text-purple-300">
                          <Crosshair className="w-4 h-4 text-purple-400" />
                          <span className="font-semibold">Apex Curb Clipping Point</span>
                        </div>
                        <p className="text-[11px] text-neutral-400">
                          Drag the purple T{activeTurn.turnNumber} bullseye marker directly onto the inner curb apex on satellite imagery.
                        </p>
                      </div>
                    )}

                    {/* Exit Controls */}
                    {editingTarget.element === 'exit' && (
                      <div className="space-y-2 pt-1">
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Exit Gate Bearing
                            <span className="text-orange-400 font-mono">{activeTurn.exitGate.bearing}°</span>
                          </label>
                          <input 
                            type="range" min="0" max="359" value={activeTurn.exitGate.bearing}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              exitGate: { ...activeTurn.exitGate, bearing: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-orange-500"
                          />
                        </div>
                        <div>
                          <label className="text-neutral-400 flex justify-between">
                            Exit Gate Width
                            <span className="text-orange-400 font-mono">{activeTurn.exitGate.widthMeters}m</span>
                          </label>
                          <input 
                            type="range" min="5" max="40" value={activeTurn.exitGate.widthMeters}
                            onChange={(e) => handleUpdateTurn(activeTurn.id, {
                              exitGate: { ...activeTurn.exitGate, widthMeters: parseInt(e.target.value) }
                            })}
                            className="w-full h-1.5 bg-neutral-700 rounded-lg appearance-none cursor-pointer accent-orange-500"
                          />
                        </div>
                        <p className="text-[11px] text-orange-400 italic text-center">Drag orange Exit handle on map to relocate.</p>
                      </div>
                    )}

                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: REFERENCE LINE */}
        {activeTab === 'refLine' && (
          <div className="space-y-3.5">
            {/* 1. Target Bike Selector */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-neutral-300 flex items-center gap-1.5">
                  <Bike className="w-3.5 h-3.5 text-sky-400" />
                  Target Bike for Line:
                </span>
                {selectedBike && (
                  <button
                    type="button"
                    onClick={() => setSelectedBike('')}
                    className="text-[10px] text-neutral-400 hover:text-white underline"
                  >
                    Clear (General)
                  </button>
                )}
              </div>

              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedBike('')}
                  className={`text-[10px] px-2 py-1 rounded font-medium transition-colors ${
                    !selectedBike ? 'bg-sky-600 text-white font-bold' : 'bg-neutral-800 text-neutral-400 hover:text-white'
                  }`}
                >
                  General (All)
                </button>
                {availableBikes.map(b => (
                  <button
                    key={b}
                    type="button"
                    onClick={() => setSelectedBike(b)}
                    className={`text-[10px] px-2 py-1 rounded font-medium flex items-center gap-1 transition-colors ${
                      selectedBike.toLowerCase() === b.toLowerCase() ? 'bg-sky-600 text-white font-bold' : 'bg-neutral-800 text-neutral-300 hover:text-white'
                    }`}
                  >
                    <Bike className="w-2.5 h-2.5" />
                    {b}
                  </button>
                ))}
                {!isAddingCustomBike ? (
                  <button
                    type="button"
                    onClick={() => setIsAddingCustomBike(true)}
                    className="text-[10px] px-2 py-1 rounded bg-neutral-900 border border-dashed border-neutral-700 text-neutral-400 hover:text-white flex items-center gap-1"
                  >
                    <Plus className="w-2.5 h-2.5" /> Custom
                  </button>
                ) : (
                  <div className="flex items-center gap-1 w-full mt-1">
                    <input
                      type="text"
                      placeholder="Bike name (e.g. Yamaha R9)"
                      value={customBikeInput}
                      onChange={e => setCustomBikeInput(e.target.value)}
                      className="flex-1 bg-neutral-900 border border-neutral-700 text-xs px-2 py-1 rounded text-white focus:outline-none focus:border-sky-500"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (customBikeInput.trim()) {
                          setSelectedBike(customBikeInput.trim());
                          setCustomBikeInput('');
                          setIsAddingCustomBike(false);
                        }
                      }}
                      className="px-2 py-1 bg-sky-600 hover:bg-sky-500 text-white text-xs rounded font-medium"
                    >
                      Set
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCustomBikeInput('');
                        setIsAddingCustomBike(false);
                      }}
                      className="px-2 py-1 bg-neutral-800 text-neutral-400 hover:text-white text-xs rounded"
                    >
                      ✕
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 2. Active / Saved Reference Lines */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800 space-y-2">
              <h4 className="font-bold text-xs uppercase tracking-wider text-neutral-400 flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <FileCheck className="w-3.5 h-3.5 text-sky-400" />
                  Saved Lines ({allRefLines.length})
                </span>
              </h4>

              {allRefLines.length === 0 ? (
                <p className="text-neutral-500 text-xs py-2 text-center">
                  No reference lines configured for this track yet.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-40 overflow-y-auto pr-1">
                  {allRefLines.map((ref) => {
                    const isForSelectedBike = selectedBike
                      ? ref.bikeName?.toLowerCase() === selectedBike.toLowerCase()
                      : !ref.bikeName;

                    return (
                      <div
                        key={ref.id}
                        className={`p-2 rounded border text-xs flex items-center justify-between gap-2 transition-colors ${
                          isForSelectedBike
                            ? 'bg-sky-950/40 border-sky-600/40'
                            : 'bg-neutral-900 border-neutral-800'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 mb-0.5">
                            <span className={`text-[9px] font-bold px-1.5 py-0.2 rounded uppercase ${
                              ref.bikeName ? 'bg-indigo-950 text-indigo-300 border border-indigo-700/50' : 'bg-neutral-800 text-neutral-300'
                            }`}>
                              {ref.bikeName || 'General'}
                            </span>
                            {isForSelectedBike && (
                              <span className="text-[9px] bg-sky-900 text-sky-200 px-1 rounded">Selected</span>
                            )}
                          </div>
                          <div className="font-semibold text-neutral-200 truncate text-[11px]">{ref.name}</div>
                          <div className="text-[10px] text-neutral-400 flex items-center gap-2 mt-0.5 font-mono">
                            {ref.lapTimeMs && <span className="text-emerald-400">{formatLapTime(ref.lapTimeMs)}</span>}
                            <span>{ref.points.length} pts</span>
                            <span>{new Date(ref.createdAt).toLocaleDateString()}</span>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => handleDeleteSpecificReferenceLine(ref.id)}
                          className="p-1.5 text-neutral-500 hover:text-red-400 hover:bg-neutral-800 rounded transition-colors flex-shrink-0"
                          title="Delete reference line"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 3. Assign / Replace Reference Line Options */}
            <div className="space-y-2">
              <span className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wider block">
                Set Reference Line {selectedBike ? `for ${selectedBike}` : '(General)'}:
              </span>

              {/* Status / Loading indicator */}
              {isLoadingFastest && (
                <div className="flex items-center gap-2 p-2.5 bg-neutral-950 border border-sky-500/30 rounded-lg text-xs text-sky-300">
                  <Loader2 className="w-4 h-4 animate-spin text-sky-400 flex-shrink-0" />
                  <span className="truncate">{fastestStatusMsg || 'Extracting reference line...'}</span>
                </div>
              )}

              {/* A. All-Time Fastest Lap across all sessions */}
              {allTimeFastestSession && (
                <button
                  type="button"
                  disabled={isLoadingFastest}
                  onClick={() => handleSetSessionAsReference(allTimeFastestSession, selectedBike || allTimeFastestSession.bike_name || null)}
                  className="w-full flex items-center justify-between p-2 rounded-lg bg-gradient-to-r from-amber-600/30 to-amber-700/20 hover:from-amber-600/40 hover:to-amber-700/30 border border-amber-500/40 text-left transition-all group disabled:opacity-50"
                >
                  <div className="flex items-center gap-2">
                    <div className="w-6 h-6 rounded-full bg-amber-500/20 flex items-center justify-center text-amber-400 flex-shrink-0">
                      <Trophy className="w-3.5 h-3.5 text-amber-300" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-amber-200 truncate">
                        All-Time Fastest Lap (All Sessions)
                      </div>
                      <div className="text-[10px] text-amber-300/80 font-mono mt-0.5 truncate">
                        {allTimeFastestSession.best_lap_time ? formatLapTime(allTimeFastestSession.best_lap_time) : 'Best'} • {new Date(allTimeFastestSession.start_time).toLocaleDateString()} {allTimeFastestSession.bike_name ? `• ${allTimeFastestSession.bike_name}` : ''}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold uppercase bg-amber-500/30 text-amber-200 px-2 py-0.5 rounded group-hover:bg-amber-500 group-hover:text-black transition-colors flex-shrink-0">
                    Use
                  </span>
                </button>
              )}

              {/* B. Fastest Lap for selected bike (if different from all-time fastest) */}
              {bikeFastestSession && bikeFastestSession.id !== allTimeFastestSession?.id && (
                <button
                  type="button"
                  disabled={isLoadingFastest}
                  onClick={() => handleSetSessionAsReference(bikeFastestSession, selectedBike)}
                  className="w-full flex items-center justify-between p-2 rounded-lg bg-gradient-to-r from-indigo-600/30 to-indigo-700/20 hover:from-indigo-600/40 hover:to-indigo-700/30 border border-indigo-500/40 text-left transition-all group disabled:opacity-50"
                >
                  <div className="flex items-center gap-2">
                    <div className="w-6 h-6 rounded-full bg-indigo-500/20 flex items-center justify-center text-indigo-400 flex-shrink-0">
                      <Bike className="w-3.5 h-3.5 text-indigo-300" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-indigo-200 truncate">
                        Fastest for {selectedBike} (All Sessions)
                      </div>
                      <div className="text-[10px] text-indigo-300/80 font-mono mt-0.5 truncate">
                        {bikeFastestSession.best_lap_time ? formatLapTime(bikeFastestSession.best_lap_time) : 'Best'} • {new Date(bikeFastestSession.start_time).toLocaleDateString()}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] font-bold uppercase bg-indigo-500/30 text-indigo-200 px-2 py-0.5 rounded group-hover:bg-indigo-500 group-hover:text-black transition-colors flex-shrink-0">
                    Use
                  </span>
                </button>
              )}

              {/* C. Currently Selected Lap */}
              {selectedLap && (
                <button
                  type="button"
                  disabled={isLoadingFastest}
                  onClick={() => handleSetLapAsReference(selectedLap)}
                  className="w-full flex items-center justify-between p-2 rounded-lg bg-neutral-800 hover:bg-neutral-750 border border-neutral-700 text-left transition-colors disabled:opacity-50"
                >
                  <div className="flex items-center gap-2">
                    <Compass className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />
                    <div>
                      <div className="text-xs font-medium text-neutral-200">Current Selected Lap</div>
                      <div className="text-[10px] text-neutral-400 font-mono">
                        Lap {selectedLap.lapNumber} • {formatLapTime(selectedLap.lapTimeMs)}
                      </div>
                    </div>
                  </div>
                  <span className="text-[10px] text-sky-400 font-medium">Use</span>
                </button>
              )}

              {/* D. Current Trajectory Fallback */}
              {!selectedLap && activeLapPoints.length > 5 && (
                <button
                  type="button"
                  disabled={isLoadingFastest}
                  onClick={handleSetTrajectoryAsReference}
                  className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-sky-300 border border-neutral-700 p-2 rounded-lg font-medium transition-colors text-xs"
                >
                  <Compass className="w-3.5 h-3.5" /> Use Current Trajectory as Reference
                </button>
              )}

              {/* F. Upload File */}
              <input
                type="file"
                accept=".json,.csv"
                ref={refFileInputRef}
                onChange={handleFileUpload}
                className="hidden"
              />
              <button
                type="button"
                disabled={isLoadingFastest}
                onClick={() => refFileInputRef.current?.click()}
                className="w-full flex items-center justify-center gap-2 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700 p-2 rounded-lg font-medium transition-colors text-xs"
              >
                <Upload className="w-3.5 h-3.5" /> Import File (.json, .csv)
              </button>
            </div>
          </div>
        )}

        {/* TAB 5: AUTO-CALIBRATE */}
        {activeTab === 'calibrate' && (
          <div className="space-y-3">
            <div className="bg-fuchsia-950/30 border border-fuchsia-700/40 rounded-lg p-2.5 text-[11px] text-neutral-300 leading-relaxed">
              Automatically aligns your track definition to recorded GPS logs—fixing satellite tile offsets, crooked gate bearings, and off-curb apex pins. Works offline with zero API cost.
            </div>

            {/* Source Session Selector */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800 space-y-1.5">
              <label className="text-[11px] font-semibold text-neutral-300 block">
                GPS Log Source
              </label>
              <select
                value={calibSource}
                onChange={(e) => setCalibSource(e.target.value)}
                disabled={isCalibrating}
                className="w-full bg-neutral-900 border border-neutral-700 rounded-md px-2 py-1.5 text-xs text-white focus:outline-none focus:border-fuchsia-500"
              >
                <option value="current">
                  Current Loaded Session ({sessionPoints.length > 0 ? `${sessionPoints.length} pts` : 'fallback to latest'})
                </option>
                {calibrationSessions.matched.length >= 2 && (
                  <option value="all_track">
                    All {track.name} Sessions (sampled across {calibrationSessions.uniqueDays} {calibrationSessions.uniqueDays === 1 ? 'day' : 'days'})
                  </option>
                )}
                {calibrationSessions.relevant.map(s => {
                  const dt = new Date(s.start_time).toLocaleDateString();
                  const lapTxt = s.best_lap_time ? ` • ${formatLapTime(s.best_lap_time)}` : '';
                  return (
                    <option key={s.id} value={s.id}>
                      {dt}{lapTxt} ({s.original_filename || s.id.slice(0, 8)})
                    </option>
                  );
                })}
              </select>
            </div>

            {/* Calibration Options */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800 space-y-2">
              <div className="text-[11px] font-semibold text-neutral-300">Alignment Steps</div>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={calibGlobalShift}
                  onChange={(e) => setCalibGlobalShift(e.target.checked)}
                  className="mt-0.5 accent-fuchsia-500"
                />
                <div>
                  <div className="text-xs font-medium text-neutral-200">Global Offset Alignment</div>
                  <div className="text-[10px] text-neutral-400">Fixes uniform satellite-to-GPS shift across the circuit</div>
                </div>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={calibAlignGates}
                  onChange={(e) => setCalibAlignGates(e.target.checked)}
                  className="mt-0.5 accent-fuchsia-500"
                />
                <div>
                  <div className="text-xs font-medium text-neutral-200">Align Gates &amp; Bearings</div>
                  <div className="text-[10px] text-neutral-400">Centers S/F &amp; turn gates perpendicular to racing line</div>
                </div>
              </label>
              <label className="flex items-start gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={calibSnapApexes}
                  onChange={(e) => setCalibSnapApexes(e.target.checked)}
                  className="mt-0.5 accent-fuchsia-500"
                />
                <div>
                  <div className="text-xs font-medium text-neutral-200">Snap Apexes to Inner Line</div>
                  <div className="text-[10px] text-neutral-400">Moves apex pins to tightest inner cornering envelope</div>
                </div>
              </label>
            </div>

            {/* Run Button */}
            <button
              type="button"
              disabled={isCalibrating || (!calibGlobalShift && !calibAlignGates && !calibSnapApexes)}
              onClick={handleRunCalibration}
              className="w-full flex items-center justify-center gap-2 bg-gradient-to-r from-fuchsia-600 to-purple-600 hover:from-fuchsia-500 hover:to-purple-500 disabled:opacity-50 text-white py-2.5 rounded-lg font-bold text-xs shadow-lg shadow-fuchsia-900/30 transition-all"
            >
              {isCalibrating ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{calibStatusMsg || 'Calibrating...'}</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>{calibReport ? 'Re-Run Auto-Calibration' : 'Auto-Calibrate Track'}</span>
                </>
              )}
            </button>

            {/* Results & Before/After Preview */}
            {calibReport && (
              <div className="bg-neutral-950 p-3 rounded-lg border border-fuchsia-500/40 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-fuchsia-300 flex items-center gap-1.5">
                    <Eye className="w-3.5 h-3.5" /> Calibration Preview
                  </span>
                  <button
                    type="button"
                    onClick={handleRevertCalibration}
                    className="flex items-center gap-1 text-[10px] px-2 py-0.5 rounded bg-neutral-800 hover:bg-neutral-700 text-neutral-300 border border-neutral-700"
                  >
                    <RotateCcw className="w-3 h-3" /> Revert
                  </button>
                </div>

                {/* Before / After Toggle */}
                <div className="grid grid-cols-2 gap-1 p-1 bg-neutral-900 rounded border border-neutral-800 text-[11px] font-semibold">
                  <button
                    type="button"
                    onClick={() => handleToggleCalibPreview('before')}
                    className={`py-1 rounded transition-colors ${calibPreviewMode === 'before' ? 'bg-neutral-700 text-white' : 'text-neutral-400 hover:text-white'}`}
                  >
                    Original
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleCalibPreview('after')}
                    className={`py-1 rounded transition-colors ${calibPreviewMode === 'after' ? 'bg-fuchsia-600 text-white' : 'text-neutral-400 hover:text-white'}`}
                  >
                    Calibrated
                  </button>
                </div>

                {/* KPI Summary Grid */}
                <div className="grid grid-cols-2 gap-1.5 text-[11px]">
                  <div className="bg-neutral-900/90 p-2 rounded border border-neutral-800">
                    <div className="text-[10px] text-neutral-400">Global Shift</div>
                    <div className="font-mono font-bold text-white">
                      {calibReport.globalShiftMeters.toFixed(1)}m {calibReport.globalShiftMeters > 0.05 ? calibReport.globalShiftCompass : ''}
                    </div>
                  </div>
                  <div className="bg-neutral-900/90 p-2 rounded border border-neutral-800">
                    <div className="text-[10px] text-neutral-400">S/F Gate</div>
                    <div className="font-mono font-bold text-emerald-400">
                      {calibReport.sfAligned ? `${calibReport.sfShiftMeters.toFixed(1)}m • ${calibReport.sfNewBearing}°` : 'Unchanged'}
                    </div>
                  </div>
                  <div className="bg-neutral-900/90 p-2 rounded border border-neutral-800">
                    <div className="text-[10px] text-neutral-400">Turns Refined</div>
                    <div className="font-mono font-bold text-purple-300">
                      {calibReport.turnsAligned} / {calibReport.turnsTotal}
                    </div>
                  </div>
                  <div className="bg-neutral-900/90 p-2 rounded border border-neutral-800">
                    <div className="text-[10px] text-neutral-400">Laps Detected</div>
                    <div className={`font-mono font-bold ${calibReport.lapsAfter > calibReport.lapsBefore ? 'text-emerald-400' : 'text-neutral-200'}`}>
                      {calibReport.lapsBefore} → {calibReport.lapsAfter}
                    </div>
                  </div>
                </div>

                {/* Expandable Per-Turn Details */}
                {calibReport.perTurnDetails.length > 0 && (
                  <div>
                    <button
                      type="button"
                      onClick={() => setShowCalibDetails(prev => !prev)}
                      className="w-full flex items-center justify-between text-[11px] text-neutral-400 hover:text-neutral-200 py-1"
                    >
                      <span>Per-Turn Breakdown ({calibReport.perTurnDetails.length})</span>
                      {showCalibDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                    {showCalibDetails && (
                      <div className="mt-1 space-y-1 max-h-44 overflow-y-auto pr-0.5">
                        {calibReport.perTurnDetails.map(d => (
                          <button
                            key={d.turnId}
                            type="button"
                            onClick={() => {
                              setSelectedTurnId(d.turnId);
                              onEditingTargetChange({ type: 'turn', turnId: d.turnId, element: 'apex' });
                            }}
                            className="w-full flex items-center justify-between px-2 py-1 rounded bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 text-left text-[10px]"
                          >
                            <span className="font-semibold text-neutral-200 truncate">
                              T{d.turnNumber} {d.aligned ? '' : '(global only)'}
                            </span>
                            <span className="font-mono text-neutral-400 flex-shrink-0 ml-2">
                              {d.passCount}p • A:{d.apexShiftMeters.toFixed(1)}m
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <p className="text-[10px] text-neutral-400 italic text-center">
                  Inspect on map, switch to Turns to fine-tune, or tap {isUpdating ? 'Update Track' : 'Save Track'} below to apply.
                </p>
              </div>
            )}
          </div>
        )}

      </div>
      </div>

      {/* Bottom Footer Actions */}
      <div className="flex gap-2 pt-3 mt-3 border-t border-neutral-800">
        <button 
          onClick={onCancel}
          className="flex-1 bg-neutral-800 hover:bg-neutral-700 text-neutral-300 text-xs py-2 rounded-lg font-medium transition-colors"
        >
          Cancel
        </button>
        <button 
          onClick={onSave}
          className="flex-1 bg-emerald-600 hover:bg-emerald-500 text-white text-xs py-2 rounded-lg font-bold transition-colors shadow-lg shadow-emerald-900/30"
        >
          {isUpdating ? 'Update Track' : 'Save Track'}
        </button>
      </div>

    </div>
  );
}
