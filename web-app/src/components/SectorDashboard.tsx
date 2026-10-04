import { ChevronLeft, ChevronRight, Split, Gauge, TrendingUp, Calendar, Clock, Flag, Award, Zap, Timer } from 'lucide-react';
import type { SavedTrack } from '../utils/trackManager';
import type { Lap } from '../utils/lapTimer';
import { formatLapTime, formatSectorTime, calculateTheoreticalBest } from '../utils/lapTimer';
import type { SectorMetric } from '../utils/sectorAnalyzer';
import type { SessionMeta } from '../utils/api';

export interface SectorDashboardProps {
  track: SavedTrack | null;
  selectedSectorNumber: number; // 1-indexed (1, 2, 3...)
  onSelectSector: (sectorNumber: number) => void;
  focusScope: 'day' | 'session' | 'lap';
  onSelectScope: (scope: 'day' | 'session' | 'lap') => void;
  currentLap: Lap | null;
  selectedLapNumber: number | null;
  onSelectLap: (lapNumber: number | null) => void;
  sessionLaps: Lap[];
  daySessions: { session: SessionMeta; laps: Lap[] }[];
  sectorMetrics: SectorMetric[]; // For currentLap
  allSessionSectorMetrics: { lapNumber: number; metrics: SectorMetric[] }[];
  onOpenTrackEditor?: () => void;
}

export default function SectorDashboard({
  track,
  selectedSectorNumber,
  onSelectSector,
  focusScope,
  onSelectScope,
  currentLap: _currentLap,
  selectedLapNumber,
  onSelectLap,
  sessionLaps,
  daySessions,
  sectorMetrics,
  allSessionSectorMetrics,
  onOpenTrackEditor
}: SectorDashboardProps) {
  const numSectors = track?.sectors ? track.sectors.length + 1 : 1;

  if (numSectors <= 1) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-neutral-500 h-full bg-neutral-900/40">
        <Split className="w-12 h-12 mb-3 text-amber-400 opacity-40" />
        <h3 className="text-base font-bold text-neutral-300">No Split Sectors Configured</h3>
        <p className="text-xs text-neutral-500 max-w-sm text-center mt-1">
          Add timing split gates aligned to turn boundaries in the Track Editor to enable multi-sector analysis.
        </p>
        {onOpenTrackEditor && (
          <button
            onClick={onOpenTrackEditor}
            className="mt-4 px-4 py-2 text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white rounded-md transition-colors"
          >
            Configure Sectors
          </button>
        )}
      </div>
    );
  }

  const activeSectorIndex = selectedSectorNumber - 1;
  const currentMetric = sectorMetrics[activeSectorIndex];

  const handlePrevSector = () => {
    const prev = selectedSectorNumber > 1 ? selectedSectorNumber - 1 : numSectors;
    onSelectSector(prev);
  };

  const handleNextSector = () => {
    const next = selectedSectorNumber < numSectors ? selectedSectorNumber + 1 : 1;
    onSelectSector(next);
  };

  // Theoretical best for session
  const sessionTheoretical = calculateTheoreticalBest(sessionLaps, numSectors);

  // Theoretical best for day
  const allDayLaps = daySessions.flatMap(d => d.laps);
  const dayTheoretical = calculateTheoreticalBest(allDayLaps, numSectors);

  // Sector passes in session for this sector
  const sessionSectorPasses = allSessionSectorMetrics
    .map(entry => {
      const metric = entry.metrics[activeSectorIndex];
      return metric ? { lapNumber: entry.lapNumber, metric } : null;
    })
    .filter((p): p is { lapNumber: number; metric: SectorMetric } => p !== null && p.metric.durationMs !== null);

  const bestSessionDuration = sessionTheoretical?.bestSectorsMs[activeSectorIndex] ?? null;
  const bestDayDuration = dayTheoretical?.bestSectorsMs[activeSectorIndex] ?? null;

  // Averages in session
  const validTimes = sessionSectorPasses.map(p => p.metric.durationMs!).filter(t => t > 0);
  const avgSectorTime = validTimes.length > 0 ? validTimes.reduce((a, b) => a + b, 0) / validTimes.length : null;

  const entrySpeeds = sessionSectorPasses.map(p => p.metric.entrySpeedKmH);
  const exitSpeeds = sessionSectorPasses.map(p => p.metric.exitSpeedKmH);
  const minSpeeds = sessionSectorPasses.map(p => p.metric.minSpeedKmH);
  const maxSpeeds = sessionSectorPasses.map(p => p.metric.maxSpeedKmH);

  const avgEntrySpeed = entrySpeeds.length > 0 ? entrySpeeds.reduce((a, b) => a + b, 0) / entrySpeeds.length : 0;
  const avgExitSpeed = exitSpeeds.length > 0 ? exitSpeeds.reduce((a, b) => a + b, 0) / exitSpeeds.length : 0;
  const avgMinSpeed = minSpeeds.length > 0 ? minSpeeds.reduce((a, b) => a + b, 0) / minSpeeds.length : 0;
  const topSpeedInSector = maxSpeeds.length > 0 ? Math.max(...maxSpeeds) : 0;

  return (
    <div className="flex flex-col h-full bg-neutral-900 border-t md:border-t-0 md:border-l border-neutral-800 text-white overflow-y-auto">
      {/* Sector Selector & Scope Bar */}
      <div className="p-3 bg-neutral-950 border-b border-neutral-800 flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2">
          {/* Sector selector dropdown */}
          <div className="flex items-center gap-1.5 flex-1 min-w-0">
            <button
              onClick={handlePrevSector}
              className="p-1.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded text-neutral-300 hover:text-white transition-colors"
              title="Previous Sector"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>

            <select
              value={selectedSectorNumber}
              onChange={(e) => onSelectSector(Number(e.target.value))}
              className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2.5 py-1.5 text-xs sm:text-sm font-semibold text-white focus:outline-none focus:border-amber-500"
            >
              {Array.from({ length: numSectors }, (_, idx) => (
                <option key={idx + 1} value={idx + 1}>
                  Sector {idx + 1} {sectorMetrics[idx]?.description ? `(${sectorMetrics[idx].description})` : ''}
                </option>
              ))}
            </select>

            <button
              onClick={handleNextSector}
              className="p-1.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded text-neutral-300 hover:text-white transition-colors"
              title="Next Sector"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          {/* Sector Badge */}
          <span className="text-[10px] font-bold px-2 py-1 rounded tracking-wider bg-amber-950 text-amber-300 border border-amber-600/30">
            SECTOR {selectedSectorNumber} / {numSectors}
          </span>
        </div>

        {/* Scope Selector: Entire Day | Session | Particular Lap */}
        <div className="flex bg-neutral-900 p-1 rounded-md border border-neutral-800/80 text-xs font-medium">
          <button
            onClick={() => onSelectScope('day')}
            className={`flex-1 py-1.5 px-2 rounded text-center transition-all flex items-center justify-center gap-1.5 ${focusScope === 'day' ? 'bg-amber-600 text-white font-bold shadow' : 'text-neutral-400 hover:text-white'}`}
          >
            <Calendar className="w-3.5 h-3.5" />
            <span>Entire Day</span>
          </button>
          <button
            onClick={() => onSelectScope('session')}
            className={`flex-1 py-1.5 px-2 rounded text-center transition-all flex items-center justify-center gap-1.5 ${focusScope === 'session' ? 'bg-amber-600 text-white font-bold shadow' : 'text-neutral-400 hover:text-white'}`}
          >
            <Clock className="w-3.5 h-3.5" />
            <span>Session</span>
          </button>
          <button
            onClick={() => onSelectScope('lap')}
            className={`flex-1 py-1.5 px-2 rounded text-center transition-all flex items-center justify-center gap-1.5 ${focusScope === 'lap' ? 'bg-amber-600 text-white font-bold shadow' : 'text-neutral-400 hover:text-white'}`}
          >
            <Flag className="w-3.5 h-3.5" />
            <span>{selectedLapNumber !== null ? (selectedLapNumber === 0 ? 'Pre-Lap' : selectedLapNumber < 0 ? 'Post-Lap' : `Lap ${selectedLapNumber}`) : 'Fastest Lap'}</span>
          </button>
        </div>
      </div>

      <div className="p-3 sm:p-4 space-y-4">
        {/* Theoretical Best Banner */}
        <div className="bg-amber-950/20 border border-amber-500/30 rounded-lg p-3">
          <div className="flex justify-between items-center mb-1">
            <span className="text-[10px] text-amber-400 font-semibold uppercase tracking-wider flex items-center gap-1">
              <Award className="w-3.5 h-3.5 text-amber-400" />
              {focusScope === 'day' ? 'Day Theoretical Best Lap' : 'Session Theoretical Best Lap'}
            </span>
            <span className="text-sm font-mono font-bold text-amber-300">
              {formatLapTime(focusScope === 'day' ? dayTheoretical?.optimalLapTimeMs ?? null : sessionTheoretical?.optimalLapTimeMs ?? null)}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 mt-2">
            {(focusScope === 'day' ? dayTheoretical?.bestSectorsMs : sessionTheoretical?.bestSectorsMs)?.map((sMs, sIdx) => {
              const isThisSector = sIdx === activeSectorIndex;
              return (
                <div
                  key={sIdx}
                  onClick={() => onSelectSector(sIdx + 1)}
                  className={`p-1.5 rounded text-center cursor-pointer transition-all border ${
                    isThisSector 
                      ? 'bg-amber-500/20 border-amber-500 text-amber-200' 
                      : 'bg-neutral-950/80 border-neutral-800 text-neutral-400 hover:border-neutral-700'
                  }`}
                >
                  <div className="text-[9px] uppercase font-bold text-neutral-500">S{sIdx + 1}</div>
                  <div className="text-xs font-mono font-bold">{formatSectorTime(sMs)}s</div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Sector Telemetry Statistics Cards (Split Time, Entry, Exit, Min/Max) */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
              <Gauge className="w-4 h-4 text-amber-400" />
              Sector Performance Metrics
            </span>
            <span className="text-[11px] text-neutral-500 font-mono">
              {currentMetric?.description || `Sector ${selectedSectorNumber}`}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {/* Split Time */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-amber-500/30 bg-amber-950/10">
              <div className="text-[10px] text-amber-400 font-semibold uppercase flex items-center gap-1">
                <span>Split Time</span>
                <Timer className="w-3 h-3 text-amber-400" />
              </div>
              <div className="text-xl font-mono font-bold text-amber-300 mt-0.5">
                {focusScope === 'lap' 
                  ? (currentMetric?.durationMs ? `${formatSectorTime(currentMetric.durationMs)}s` : '--')
                  : focusScope === 'day'
                  ? (bestDayDuration ? `${formatSectorTime(bestDayDuration)}s` : '--')
                  : (bestSessionDuration ? `${formatSectorTime(bestSessionDuration)}s` : '--')}
              </div>
              <div className="text-[9px] text-neutral-400 mt-1">
                {focusScope === 'lap' ? (
                  currentMetric?.durationMs && bestSessionDuration ? (
                    <span className={currentMetric.durationMs <= bestSessionDuration ? 'text-purple-400 font-bold' : 'text-neutral-400'}>
                      {currentMetric.durationMs <= bestSessionDuration ? 'Purple / Best' : `+${((currentMetric.durationMs - bestSessionDuration) / 1000).toFixed(3)}s vs best`}
                    </span>
                  ) : 'Selected lap split'
                ) : focusScope === 'day' ? 'Day best split' : (avgSectorTime ? `Avg: ${formatSectorTime(avgSectorTime)}s` : 'Best in session')}
              </div>
            </div>

            {/* Entry Speed */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <div className="text-[10px] text-cyan-400 font-semibold uppercase">Entry Speed</div>
              <div className="text-xl font-mono font-bold text-white mt-0.5">
                {focusScope === 'lap'
                  ? (currentMetric ? `${currentMetric.entrySpeedKmH.toFixed(1)}` : '--')
                  : `${avgEntrySpeed.toFixed(1)}`}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[9px] text-neutral-400 mt-1">
                {focusScope === 'lap' ? 'Sector entry gate' : `Session avg: ${avgEntrySpeed.toFixed(1)} km/h`}
              </div>
            </div>

            {/* Lowest Speed */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <div className="text-[10px] text-purple-400 font-semibold uppercase">Lowest Speed</div>
              <div className="text-xl font-mono font-bold text-white mt-0.5">
                {focusScope === 'lap'
                  ? (currentMetric ? `${currentMetric.minSpeedKmH.toFixed(1)}` : '--')
                  : `${avgMinSpeed.toFixed(1)}`}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[9px] text-neutral-400 mt-1">
                {focusScope === 'lap' ? 'Minimum in sector' : `Session avg: ${avgMinSpeed.toFixed(1)} km/h`}
              </div>
            </div>

            {/* Top / Exit Speed */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <div className="text-[10px] text-emerald-400 font-semibold uppercase">Top Speed</div>
              <div className="text-xl font-mono font-bold text-white mt-0.5">
                {focusScope === 'lap'
                  ? (currentMetric ? `${currentMetric.maxSpeedKmH.toFixed(1)}` : '--')
                  : `${topSpeedInSector.toFixed(1)}`}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[9px] text-neutral-400 mt-1">
                {focusScope === 'lap' 
                  ? `Exit: ${currentMetric?.exitSpeedKmH.toFixed(1)} km/h` 
                  : `Avg exit: ${avgExitSpeed.toFixed(1)} km/h`}
              </div>
            </div>
          </div>
        </div>

        {/* VIEW 1: SESSION LAP-BY-LAP SECTOR SPLITS MATRIX */}
        {(focusScope === 'session' || focusScope === 'lap') && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <TrendingUp className="w-3.5 h-3.5 text-amber-400" />
                Session Lap Splits Matrix
              </span>
              <span className="text-[11px] text-neutral-500">Click a lap to isolate</span>
            </div>

            {sessionLaps.length === 0 ? (
              <div className="p-4 text-center text-xs text-neutral-500">No laps detected in this session.</div>
            ) : (
              <div className="overflow-x-auto rounded-lg border border-neutral-800">
                <table className="w-full text-xs text-left">
                  <thead className="bg-neutral-950 text-[10px] uppercase text-neutral-400 font-semibold border-b border-neutral-800">
                    <tr>
                      <th className="py-2 px-2.5">Lap</th>
                      <th className="py-2 px-2 text-right">Lap Time</th>
                      {Array.from({ length: numSectors }, (_, sIdx) => (
                        <th 
                          key={sIdx} 
                          onClick={() => onSelectSector(sIdx + 1)}
                          className={`py-2 px-2 text-right cursor-pointer ${sIdx === activeSectorIndex ? 'text-amber-300 font-bold bg-amber-950/30' : ''}`}
                        >
                          S{sIdx + 1}
                        </th>
                      ))}
                      <th className="py-2 px-2 text-right">Top Speed</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-900 bg-neutral-900/60 font-mono">
                    {sessionLaps.map(lap => {
                      const isSelected = selectedLapNumber === lap.lapNumber;

                      return (
                        <tr
                          key={lap.lapNumber}
                          onClick={() => {
                            onSelectLap(lap.lapNumber);
                            onSelectScope('lap');
                          }}
                          className={`cursor-pointer transition-colors ${isSelected ? 'bg-amber-950/40 text-amber-200 font-bold' : 'hover:bg-neutral-800/60 text-neutral-300'}`}
                        >
                          <td className="py-2 px-2.5 font-sans font-semibold">{lap.label || (lap.lapType === 'pre-lap' ? 'Pre' : lap.lapType === 'post-lap' ? 'Post' : `L${lap.lapNumber}`)}</td>
                          <td className="py-2 px-2 text-right text-neutral-200">{formatLapTime(lap.lapTimeMs)}</td>
                          {Array.from({ length: numSectors }, (_, sIdx) => {
                            const sTime = lap.sectorTimesMs ? lap.sectorTimesMs[sIdx] : null;
                            const isBest = sessionTheoretical?.bestSectorsMs[sIdx] === sTime && sTime !== null;
                            const isFocusCol = sIdx === activeSectorIndex;

                            return (
                              <td 
                                key={sIdx} 
                                className={`py-2 px-2 text-right ${
                                  isBest ? 'text-purple-300 font-bold' : isFocusCol ? 'text-amber-200' : 'text-neutral-400'
                                } ${isFocusCol ? 'bg-amber-950/20' : ''}`}
                              >
                                {formatSectorTime(sTime)}s
                              </td>
                            );
                          })}
                          <td className="py-2 px-2 text-right text-emerald-400">{lap.maxSpeedKmH.toFixed(1)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* VIEW 2: ENTIRE DAY MULTI-SESSION SECTOR PROGRESSION */}
        {focusScope === 'day' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
                <Zap className="w-3.5 h-3.5 text-amber-400" />
                Day Sector Breakdown Across Sessions
              </span>
              <span className="text-[11px] text-neutral-500 font-mono">{daySessions.length} sessions</span>
            </div>

            {daySessions.map(({ session, laps }) => {
              const sessionTheor = calculateTheoreticalBest(laps, numSectors);
              const sTime = new Date(session.start_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

              return (
                <div key={session.id} className="p-3 bg-neutral-950 rounded-lg border border-neutral-800 space-y-2">
                  <div className="flex justify-between items-center text-xs">
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-neutral-400" />
                      Session {sTime}
                    </span>
                    <span className="text-neutral-400 font-mono">{laps.length} laps</span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-center text-[10px] font-mono bg-neutral-900/60 p-2 rounded">
                    <div>
                      <div className="text-neutral-500 text-[9px]">Best Lap</div>
                      <div className="font-bold text-emerald-400">{session.best_lap_time ? `${(session.best_lap_time / 1000).toFixed(2)}s` : '--'}</div>
                    </div>
                    <div>
                      <div className="text-neutral-500 text-[9px]">Theoretical</div>
                      <div className="font-bold text-amber-400">{formatLapTime(sessionTheor?.optimalLapTimeMs ?? null)}</div>
                    </div>
                    <div>
                      <div className="text-neutral-500 text-[9px]">Best S{selectedSectorNumber}</div>
                      <div className="font-bold text-purple-300">{formatSectorTime(sessionTheor?.bestSectorsMs[activeSectorIndex] ?? null)}s</div>
                    </div>
                    <div>
                      <div className="text-neutral-500 text-[9px]">Rider</div>
                      <div className="text-neutral-300 font-sans truncate">{session.rider_name || 'Rider'}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
