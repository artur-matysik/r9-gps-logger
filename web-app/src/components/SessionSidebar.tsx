import React, { useEffect, useState, useMemo } from 'react';
import { Calendar, ChevronDown, ChevronRight, Trash2, Edit2, X, Save, Clock, Map as MapIcon, TrendingUp, Gauge, Download } from 'lucide-react';
import * as turf from '@turf/turf';
import { formatLapTime } from '../utils/lapTimer';
import type { Lap } from '../utils/lapTimer';
import { fetchSessions, deleteSession, updateSession, getSessionExportUrl, API_BASE } from '../utils/api';
import type { SessionMeta } from '../utils/api';
import type { TrackPoint } from '../utils/telemetryParser';
import { getSavedTracks, fetchRemoteTracks } from '../utils/trackManager';
import { getLapColor } from '../utils/lapColors';

interface SessionSidebarProps {
  currentSessionId: string | null;
  laps: Lap[];
  trackPoints: TrackPoint[];
  selectedLap: number | null;
  onSelectLap: (lapNumber: number | null) => void;
  onSelectSession: (session: SessionMeta) => void;
  onClearSession: () => void;
  refreshTrigger: number;
  lapsByColor?: boolean;
}

interface DayGroup {
  dateKey: string;      // e.g. "2026-09-27"
  sessions: SessionMeta[]; // Sessions within the day sorted descending
}

export default function SessionSidebar({ 
  currentSessionId, 
  laps, 
  trackPoints,
  selectedLap, 
  onSelectLap, 
  onSelectSession,
  onClearSession,
  refreshTrigger,
  lapsByColor = false
}: SessionSidebarProps) {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [config, setConfig] = useState<any>(null);
  
  // Filter options lists populated across all sessions
  const [allTracksList, setAllTracksList] = useState<string[]>([]);
  const [allRidersList, setAllRidersList] = useState<string[]>([]);

  const [filterTrack, setFilterTrack] = useState<string>("");
  const [filterRider, setFilterRider] = useState<string>("");

  // Hierarchy expansion state
  const [expandedDays, setExpandedDays] = useState<Set<string>>(new Set());
  const [expandedSessionId, setExpandedSessionId] = useState<string | null>(currentSessionId);

  // Edit Modal State
  const [editingSession, setEditingSession] = useState<SessionMeta | null>(null);
  const [editRiderId, setEditRiderId] = useState("");
  const [editRiderName, setEditRiderName] = useState("");
  const [editBikeId, setEditBikeId] = useState("");
  const [editBikeName, setEditBikeName] = useState("");
  const [editNotes, setEditNotes] = useState("");

  // Fetch initial config and populate track/rider dropdown options
  useEffect(() => {
    let cfgRiders: string[] = [];
    fetch(`${API_BASE}/config`)
      .then(r => r.json())
      .then(cfg => {
        setConfig(cfg);
        if (cfg?.riders) {
          cfgRiders = cfg.riders.map((r: any) => r.name).filter(Boolean);
          setAllRidersList(prev => Array.from(new Set([...prev, ...cfgRiders])).sort());
        }
      })
      .catch(() => {});

    // Populate track names from local & remote tracks
    try {
      const local = getSavedTracks().map(t => t.name).filter(Boolean);
      setAllTracksList(prev => Array.from(new Set([...prev, ...local])).sort());
      fetchRemoteTracks().then(remotes => {
        const remoteNames = remotes.map(t => t.name).filter(Boolean);
        setAllTracksList(prev => Array.from(new Set([...prev, ...local, ...remoteNames])).sort());
      }).catch(() => {});
    } catch (e) {
      console.error(e);
    }

    // Also fetch all sessions once to extract all historical tracks & riders for dropdowns
    fetchSessions().then(all => {
      const tNames = all.map(s => s.track_name).filter((n): n is string => !!n && n.trim().length > 0);
      const rNames = all.map(s => s.rider_name).filter((n): n is string => !!n && n.trim().length > 0);
      setAllTracksList(prev => Array.from(new Set([...prev, ...tNames])).sort());
      setAllRidersList( Array.from(new Set([...cfgRiders, ...rNames])).sort() );
    }).catch(() => {});
  }, [refreshTrigger]);

  // Load sessions matching active filters
  useEffect(() => {
    loadSessions();
  }, [filterTrack, filterRider, refreshTrigger]);

  const loadSessions = async () => {
    setLoading(true);
    try {
      const data = await fetchSessions({
        track_name: filterTrack || undefined,
        rider_name: filterRider || undefined,
      });
      setSessions(data);
    } catch (err) {
      console.error("Failed to load sessions:", err);
    } finally {
      setLoading(false);
    }
  };

  // Group sessions by day and arrange by time (most recent first), filtered by track & rider
  const dayGroups: DayGroup[] = useMemo(() => {
    const pad = (n: number) => n.toString().padStart(2, '0');
    
    // Filter sessions matching active filters
    const filtered = sessions.filter(session => {
      if (filterTrack && session.track_name !== filterTrack) return false;
      if (filterRider && session.rider_name !== filterRider) return false;
      return true;
    });

    // Sort all filtered sessions strictly descending by start_time
    const sorted = [...filtered].sort((a, b) => {
      const timeA = a.start_time ? new Date(a.start_time).getTime() : 0;
      const timeB = b.start_time ? new Date(b.start_time).getTime() : 0;
      return timeB - timeA;
    });

    const groupsMap = new Map<string, SessionMeta[]>();
    for (const session of sorted) {
      let key = 'Unknown Date';
      if (session.start_time) {
        const d = new Date(session.start_time);
        key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      }
      if (!groupsMap.has(key)) {
        groupsMap.set(key, []);
      }
      groupsMap.get(key)!.push(session);
    }

    const groups: DayGroup[] = [];
    for (const [dateKey, daySessions] of groupsMap.entries()) {
      groups.push({
        dateKey,
        sessions: daySessions
      });
    }

    return groups;
  }, [sessions, filterTrack, filterRider]);

  // Auto-expand the day and session matching currentSessionId
  useEffect(() => {
    if (currentSessionId && sessions.length > 0) {
      setExpandedSessionId(currentSessionId);
      const active = sessions.find(s => s.id === currentSessionId);
      if (active && active.start_time) {
        const d = new Date(active.start_time);
        const pad = (n: number) => n.toString().padStart(2, '0');
        const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        setExpandedDays(prev => {
          const next = new Set(prev);
          next.add(key);
          return next;
        });
      }
    }
  }, [currentSessionId, sessions]);

  // If no day is expanded and sessions are loaded, expand the most recent day
  useEffect(() => {
    if (dayGroups.length > 0 && expandedDays.size === 0 && !currentSessionId) {
      setExpandedDays(new Set([dayGroups[0].dateKey]));
    }
  }, [dayGroups]);

  const toggleDay = (dateKey: string) => {
    setExpandedDays(prev => {
      const next = new Set(prev);
      if (next.has(dateKey)) {
        next.delete(dateKey);
      } else {
        next.add(dateKey);
      }
      return next;
    });
  };

  const handleDelete = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Are you sure you want to delete this session?")) return;

    try {
      await deleteSession(id);
      if (currentSessionId === id) {
        onClearSession();
      }
      loadSessions();
    } catch (err) {
      alert("Failed to delete session.");
    }
  };

  const validLaps = laps.filter(l => l.lapTimeMs > 0 && l.lapNumber > 0 && l.lapType !== 'pre-lap' && l.lapType !== 'post-lap');
  const bestLapMs = validLaps.length > 0 
    ? Math.min(...validLaps.map(l => l.lapTimeMs)) 
    : Infinity;

  const pad = (n: number) => n.toString().padStart(2, '0');

  return (
    <div className="flex flex-col h-full bg-neutral-900 border-l border-neutral-800 text-white">
      
      {/* Header & Filter Controls */}
      <div className="p-3 border-b border-neutral-800 bg-neutral-950 flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
            <Calendar className="w-3.5 h-3.5 text-neutral-500" />
            Sessions History
          </span>
          <span className="text-[11px] text-neutral-500 font-mono">{sessions.length} total</span>
        </div>

        {/* Track and Rider Dropdowns */}
        <div className="flex gap-2 text-xs">
          <select 
            value={filterTrack}
            onChange={(e) => setFilterTrack(e.target.value)}
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2 py-1.5 text-xs text-neutral-300 focus:outline-none focus:border-neutral-700 truncate"
          >
            <option value="">All Tracks</option>
            {allTracksList.map(t => (
              <option key={t} value={t}>{t}</option>
            ))}
          </select>

          <select 
            value={filterRider}
            onChange={(e) => setFilterRider(e.target.value)}
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2 py-1.5 text-xs text-neutral-300 focus:outline-none focus:border-neutral-700 truncate"
          >
            <option value="">All Riders</option>
            {allRidersList.map(r => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>

        {loading && <div className="text-[11px] text-neutral-500 text-center py-0.5">Loading sessions...</div>}
      </div>

      {/* Two-Level Hierarchical List: Day -> Session */}
      <div className="flex-1 overflow-y-visible md:overflow-y-auto">
        {dayGroups.length === 0 && !loading ? (
          <div className="p-8 text-center text-neutral-500 text-sm">
            No sessions found matching filters.
          </div>
        ) : (
          dayGroups.map(group => {
            const isDayExpanded = expandedDays.has(group.dateKey);

            const dayBestLapMs = group.sessions.reduce<number | null>((best, s) => {
              const sBest = (s.id === currentSessionId && bestLapMs !== Infinity)
                ? bestLapMs
                : s.best_lap_time;
              if (sBest && sBest > 0 && (best === null || sBest < best)) {
                return sBest;
              }
              return best;
            }, null);

            return (
              <div key={group.dateKey} className="border-b border-neutral-800">
                {/* Level 1: Day Header (Collapsible) */}
                <div 
                  onClick={() => toggleDay(group.dateKey)}
                  className="px-3 py-2 bg-neutral-950/80 hover:bg-neutral-900 cursor-pointer flex items-center justify-between text-xs font-semibold text-neutral-300 transition-colors select-none"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isDayExpanded ? (
                      <ChevronDown className="w-4 h-4 text-emerald-400 shrink-0" />
                    ) : (
                      <ChevronRight className="w-4 h-4 text-neutral-500 shrink-0" />
                    )}
                    <span className="font-mono text-neutral-200">{group.dateKey}</span>
                    {dayBestLapMs !== null && (
                      <span className="text-[11px] text-emerald-400 font-mono font-medium">
                        ⏱️ {formatLapTime(dayBestLapMs)}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-neutral-500 font-normal shrink-0">
                    <span>{group.sessions.length} {group.sessions.length === 1 ? 'session' : 'sessions'}</span>
                  </div>
                </div>

                {/* Level 2: Sessions under Day */}
                {isDayExpanded && (
                  <div className="divide-y divide-neutral-800/60 bg-neutral-900/30">
                    {group.sessions.map(session => {
                      const isCurrent = session.id === currentSessionId;
                      const isExpanded = session.id === expandedSessionId;

                      const sessionDate = session.start_time ? new Date(session.start_time) : null;
                      const timeStr = sessionDate 
                        ? `${pad(sessionDate.getHours())}:${pad(sessionDate.getMinutes())}` 
                        : '--:--';

                      return (
                        <div key={session.id} className="border-l-2 border-neutral-800">
                          {/* Session Item Header */}
                          <div 
                            className={`pl-5 pr-3 py-2 flex items-center justify-between cursor-pointer hover:bg-neutral-800/70 transition-colors ${
                              isExpanded 
                                ? 'bg-neutral-800/60 border-l-4 border-emerald-500' 
                                : isCurrent 
                                ? 'bg-neutral-900/80 border-l-4 border-emerald-500/50' 
                                : 'border-l-4 border-transparent'
                            }`}
                            onClick={() => {
                              if (isExpanded) {
                                setExpandedSessionId(null);
                              } else {
                                setExpandedSessionId(session.id);
                                if (session.id !== currentSessionId) {
                                  onSelectSession(session);
                                }
                              }
                            }}
                          >
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 text-xs font-medium text-white mb-0.5">
                                {isExpanded ? (
                                  <ChevronDown className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                                ) : (
                                  <ChevronRight className="w-3.5 h-3.5 text-neutral-500 shrink-0" />
                                )}
                                <span className="font-mono font-bold text-emerald-400">
                                  {timeStr}
                                </span>
                                {session.rider_name && (
                                  <span className="text-[11px] text-neutral-400 truncate">
                                    🏍️ {session.rider_name}
                                  </span>
                                )}
                                {(() => {
                                  const displayBestLap = (isCurrent && bestLapMs !== Infinity)
                                    ? bestLapMs
                                    : session.best_lap_time;
                                  if (!displayBestLap) return null;
                                  return (
                                    <span className="text-[11px] text-emerald-400 font-mono font-medium ml-auto mr-1">
                                      ⏱️ {formatLapTime(displayBestLap)}
                                    </span>
                                  );
                                })()}
                              </div>
                              
                              {isExpanded && (
                                <div className="text-[11px] text-neutral-400 pl-5 flex flex-wrap gap-2.5 items-center mt-1">
                                  {session.bike_name && <span>{session.bike_name}</span>}
                                  <span className="flex items-center gap-1">
                                    <Clock className="w-3 h-3 text-neutral-500" />
                                    {(() => {
                                      const ms = new Date(session.end_time).getTime() - new Date(session.start_time).getTime();
                                      const mins = Math.floor(ms / 60000);
                                      const secs = Math.floor((ms % 60000) / 1000);
                                      return `${mins}m ${secs}s`;
                                    })()}
                                  </span>
                                  {isCurrent && trackPoints.length > 1 && (
                                    <span className="flex items-center gap-1">
                                      <MapIcon className="w-3 h-3 text-neutral-500" />
                                      {(() => {
                                        const pts = trackPoints.filter(p => p.lng && p.lat).map(p => [p.lng, p.lat]);
                                        if (pts.length < 2) return "0 km";
                                        const line = turf.lineString(pts);
                                        return `${turf.length(line, { units: 'kilometers' }).toFixed(1)} km`;
                                      })()}
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>

                            <button 
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingSession(session);
                                const matchedRider = (config?.riders || []).find(
                                  (r: any) => (session.rider_id && r.id === session.rider_id) || (session.rider_name && r.name.toLowerCase() === session.rider_name.toLowerCase())
                                );
                                setEditRiderId(matchedRider?.id || session.rider_id || "");
                                setEditRiderName(matchedRider?.name || session.rider_name || "");

                                const matchedBike = (config?.bikes || []).find(
                                  (b: any) => (session.bike_id && b.id === session.bike_id) || (session.bike_name && b.name.toLowerCase() === session.bike_name.toLowerCase())
                                );
                                setEditBikeId(matchedBike?.id || session.bike_id || "");
                                setEditBikeName(matchedBike?.name || session.bike_name || "");
                                setEditNotes(session.notes || "");
                              }} 
                              className="p-1.5 text-neutral-500 hover:text-white hover:bg-neutral-700/80 rounded transition-colors ml-1 shrink-0"
                              title="Edit Session"
                            >
                              <Edit2 className="w-3.5 h-3.5" />
                            </button>
                          </div>

                          {/* Expanded Laps Area */}
                          {isExpanded && (
                            <div className="bg-neutral-950/70 border-t border-neutral-800/60 pb-2 flex flex-col">
                              {session.notes && (
                                <div className="px-4 py-2 border-b border-neutral-800/50">
                                  <span className="text-[10px] font-semibold text-neutral-500 uppercase">Notes</span>
                                  <p className="text-xs text-neutral-300 mt-0.5 whitespace-pre-wrap">{session.notes}</p>
                                </div>
                              )}

                              {/* Laps List Header */}
                              <div className="flex justify-between items-center px-4 pt-2.5 pb-1 border-b border-neutral-800/40">
                                <span className="text-[11px] font-semibold text-neutral-400 uppercase tracking-wide">
                                  Laps ({laps.length})
                                </span>
                                {selectedLap !== null && (
                                  <button 
                                    onClick={() => onSelectLap(null)} 
                                    className="text-[10px] text-neutral-400 hover:text-white bg-neutral-800 px-2 py-0.5 rounded transition-colors"
                                  >
                                    All Laps
                                  </button>
                                )}
                              </div>

                              {/* Laps Rows */}
                              {laps.length === 0 ? (
                                <div className="p-4 text-center text-xs text-neutral-500">No laps detected in this session.</div>
                              ) : (
                                <div className="divide-y divide-neutral-900">
                                  {laps.map(lap => {
                                    const isSelected = selectedLap === lap.lapNumber;
                                    const isPreOrPost = lap.lapType === 'pre-lap' || lap.lapType === 'post-lap' || lap.lapNumber <= 0;
                                    const isBestLap = !isPreOrPost && lap.lapTimeMs === bestLapMs;
                                    const lapLabel = lap.label || (lap.lapType === 'pre-lap' ? 'PRE-LAP' : lap.lapType === 'post-lap' ? 'POST-LAP' : `LAP ${lap.lapNumber}`);
                                    const lapColor = getLapColor(lap.lapNumber, lap.lapType);
                                    
                                    return (
                                      <div 
                                        key={lap.lapNumber}
                                        onClick={() => onSelectLap(isSelected ? null : lap.lapNumber)}
                                        className={`px-4 py-2 cursor-pointer transition-colors border-l-2 ${
                                          isSelected 
                                            ? (lapsByColor ? 'bg-neutral-800/80 font-bold' : 'bg-red-900/20 border-red-500') 
                                            : 'hover:bg-neutral-800/50 border-transparent'
                                        }`}
                                        style={isSelected && lapsByColor ? { borderLeftColor: lapColor } : undefined}
                                      >
                                        <div className="flex justify-between items-baseline mb-1">
                                          <div className="flex items-center gap-2">
                                            {lapsByColor && (
                                              <span 
                                                className="w-2.5 h-2.5 rounded-full inline-block shrink-0 shadow-sm" 
                                                style={{ backgroundColor: lapColor }}
                                                title={lapLabel}
                                              />
                                            )}
                                            <span className={`text-xs font-semibold ${isPreOrPost ? 'text-neutral-400 font-mono text-[11px] uppercase tracking-wider' : 'text-neutral-300'}`}>
                                              {lapLabel}
                                            </span>
                                            {isBestLap && <span className="px-1.5 py-0.5 text-[9px] font-bold text-emerald-900 bg-emerald-500 rounded">BEST</span>}
                                          </div>
                                          <div className={`text-sm font-mono font-bold ${isBestLap ? 'text-emerald-400' : isPreOrPost ? 'text-neutral-400' : 'text-neutral-200'}`}>
                                            {formatLapTime(lap.lapTimeMs)}
                                          </div>
                                        </div>
                                        
                                        <div className="flex gap-4">
                                          <div className="flex items-center gap-1 text-[10px] text-neutral-500">
                                            <TrendingUp className="w-3 h-3" />
                                            <span className="font-mono">{lap.maxSpeedKmH.toFixed(1)} km/h</span>
                                          </div>
                                          <div className="flex items-center gap-1 text-[10px] text-neutral-500">
                                            <Gauge className="w-3 h-3" />
                                            <span className="font-mono">{lap.avgSpeedKmH.toFixed(1)} km/h</span>
                                          </div>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Edit Session Modal */}
      {editingSession && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-neutral-900 border border-neutral-700 rounded-xl shadow-2xl w-full max-w-sm overflow-hidden flex flex-col">
            <div className="flex items-center justify-between p-4 border-b border-neutral-800 bg-neutral-950">
              <h2 className="text-lg font-bold text-white">Edit Session</h2>
              <button onClick={() => setEditingSession(null)} className="text-neutral-400 hover:text-white transition-colors">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Rider</label>
                <select 
                  value={editRiderId || editRiderName} 
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      setEditRiderId("");
                      setEditRiderName("");
                      return;
                    }
                    const r = (config?.riders || []).find((item: any) => item.id === val || item.name === val);
                    if (r) {
                      setEditRiderId(r.id);
                      setEditRiderName(r.name);
                    } else {
                      setEditRiderId("");
                      setEditRiderName(val);
                    }
                  }}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {(config?.riders || []).map((r: any) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                  {editRiderName && !(config?.riders || []).some((r: any) => r.id === editRiderId || r.name === editRiderName) && (
                    <option value={editRiderName}>{editRiderName} (Unlisted)</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Bike</label>
                <select 
                  value={editBikeId || editBikeName} 
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) {
                      setEditBikeId("");
                      setEditBikeName("");
                      return;
                    }
                    const b = (config?.bikes || []).find((item: any) => item.id === val || item.name === val);
                    if (b) {
                      setEditBikeId(b.id);
                      setEditBikeName(b.name);
                    } else {
                      setEditBikeId("");
                      setEditBikeName(val);
                    }
                  }}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                >
                  <option value="">None</option>
                  {(config?.bikes || []).map((b: any) => (
                    <option key={b.id} value={b.id}>{b.name}</option>
                  ))}
                  {editBikeName && !(config?.bikes || []).some((b: any) => b.id === editBikeId || b.name === editBikeName) && (
                    <option value={editBikeName}>{editBikeName} (Unlisted)</option>
                  )}
                </select>
              </div>

              <div>
                <label className="block text-xs font-medium text-neutral-400 mb-1">Notes</label>
                <textarea 
                  rows={3}
                  className="w-full bg-neutral-800 border border-neutral-700 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-emerald-500"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="e.g., Tire pressures, suspension settings, weather..."
                />
              </div>

              <div className="pt-3 border-t border-neutral-800">
                <label className="block text-xs font-medium text-neutral-400 mb-2">Export Telemetry</label>
                <div className="flex gap-2">
                  <a
                    href={getSessionExportUrl(editingSession.id, 'vbo')}
                    download
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-emerald-400 bg-neutral-800 hover:bg-neutral-700 hover:text-emerald-300 rounded border border-neutral-700 transition-colors"
                    title="Download standardized Racelogic VBO format"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download VBO
                  </a>
                  <a
                    href={getSessionExportUrl(editingSession.id, 'raw')}
                    download
                    className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 hover:text-white rounded border border-neutral-700 transition-colors"
                    title="Download original raw file"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Raw
                  </a>
                </div>
              </div>
            </div>
            <div className="p-4 border-t border-neutral-800 bg-neutral-950 flex justify-between items-center">
              <button 
                onClick={(e) => {
                  setEditingSession(null);
                  handleDelete(editingSession.id, e);
                }}
                className="flex items-center gap-1 text-sm text-red-400 hover:text-red-300 transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                Delete
              </button>
              <div className="flex gap-2">
                <button 
                  onClick={() => setEditingSession(null)}
                  className="px-4 py-2 text-sm font-medium text-neutral-300 bg-neutral-800 hover:bg-neutral-700 rounded transition-colors"
                >
                  Cancel
                </button>
                <button 
                  onClick={async () => {
                    await updateSession(editingSession.id, { 
                      rider_id: editRiderId || null,
                      rider_name: editRiderName || null, 
                      bike_id: editBikeId || null,
                      bike_name: editBikeName || null,
                      notes: editNotes || null
                    });
                    setEditingSession(null);
                    loadSessions();
                  }}
                  className="px-4 py-2 text-sm font-medium text-white bg-emerald-600 hover:bg-emerald-500 rounded transition-colors flex items-center gap-2"
                >
                  <Save className="w-4 h-4" />
                  Save
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
