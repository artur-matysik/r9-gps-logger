import { useEffect, useMemo } from 'react';
import { ChevronLeft, ChevronRight, Route, Gauge, TrendingUp, Award, Timer } from 'lucide-react';
import type { TrackTurn, SavedTrack, ReferenceLine } from '../utils/trackManager';
import type { TurnMetric } from '../utils/turnAnalyzer';
import type { Lap } from '../utils/lapTimer';
import { formatSectorTime } from '../utils/lapTimer';
import { getLapColor } from '../utils/lapColors';

export interface TurnDashboardProps {
  track: SavedTrack | null;
  turns: TrackTurn[];
  selectedTurnId: string | null;
  onSelectTurn: (turnId: string) => void;
  currentLap: Lap | null;
  selectedLapNumber: number | null;
  onSelectLap: (lapNumber: number | null) => void;
  sessionLaps?: Lap[];
  turnMetrics: TurnMetric[]; // For currentLap
  allSessionTurnMetrics: { lapNumber: number; metrics: TurnMetric[] }[];
  referenceLine?: ReferenceLine | null;
  lapsByColor?: boolean;
  onOpenTrackEditor?: () => void;
  // Optional legacy props maintained for compatibility
  focusScope?: 'day' | 'session' | 'lap';
  onSelectScope?: (scope: 'day' | 'session' | 'lap') => void;
  daySessions?: any[];
  allDayTurnMetrics?: any[];
}

function formatTimeDelta(deltaMs: number): string {
  const sec = deltaMs / 1000;
  if (Math.abs(sec) < 0.0005) return '0.000s';
  return `${sec > 0 ? '+' : ''}${sec.toFixed(3)}s`;
}

function formatSpeedDelta(deltaKmH: number): string {
  if (Math.abs(deltaKmH) < 0.05) return '0.0km/h';
  return `${deltaKmH > 0 ? '+' : ''}${deltaKmH.toFixed(1)}km/h`;
}

export default function TurnDashboard({
  track: _track,
  turns,
  selectedTurnId,
  onSelectTurn,
  currentLap: _currentLap,
  selectedLapNumber,
  onSelectLap,
  sessionLaps = [],
  turnMetrics,
  allSessionTurnMetrics,
  referenceLine: _referenceLine,
  lapsByColor = true,
  onOpenTrackEditor
}: TurnDashboardProps) {
  const enabledTurns = useMemo(() => {
    return (turns || []).filter(t => t.enabled !== false);
  }, [turns]);

  const activeTurn = enabledTurns.find(t => t.id === selectedTurnId) || enabledTurns[0] || null;

  useEffect(() => {
    if (activeTurn && selectedTurnId !== activeTurn.id) {
      onSelectTurn(activeTurn.id);
    }
  }, [activeTurn, selectedTurnId, onSelectTurn]);

  if (!turns || turns.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-neutral-500 h-full bg-neutral-900/40">
        <Route className="w-12 h-12 mb-3 text-purple-400 opacity-40" />
        <h3 className="text-base font-bold text-neutral-300">No Turns Defined</h3>
        <p className="text-xs text-neutral-500 max-w-sm text-center mt-1">
          Define corner entry, apex, and exit gates in the Track Editor to activate turn analytics.
        </p>
        {onOpenTrackEditor && (
          <button
            onClick={onOpenTrackEditor}
            className="mt-4 px-4 py-2 text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white rounded-md transition-colors"
          >
            Configure Turns
          </button>
        )}
      </div>
    );
  }

  if (enabledTurns.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-neutral-500 h-full bg-neutral-900/40">
        <Route className="w-12 h-12 mb-3 text-purple-400 opacity-40" />
        <h3 className="text-base font-bold text-neutral-300">All Turns Disabled</h3>
        <p className="text-xs text-neutral-500 max-w-sm text-center mt-1">
          All {turns.length} turn(s) are currently excluded from analysis. Enable turns in the Track Editor to analyze cornering telemetry.
        </p>
        {onOpenTrackEditor && (
          <button
            onClick={onOpenTrackEditor}
            className="mt-4 px-4 py-2 text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white rounded-md transition-colors"
          >
            Open Track Editor
          </button>
        )}
      </div>
    );
  }

  if (!activeTurn) return null;
  const turnIndex = enabledTurns.findIndex(t => t.id === activeTurn.id);

  const handlePrevTurn = () => {
    const prevIdx = turnIndex > 0 ? turnIndex - 1 : enabledTurns.length - 1;
    onSelectTurn(enabledTurns[prevIdx].id);
  };

  const handleNextTurn = () => {
    const nextIdx = turnIndex < enabledTurns.length - 1 ? turnIndex + 1 : 0;
    onSelectTurn(enabledTurns[nextIdx].id);
  };

  // Metrics for active turn on current selected lap
  const currentMetric = turnMetrics.find(m => m.turnId === activeTurn.id);

  // All passes through active turn in current session
  const sessionTurnPasses = allSessionTurnMetrics
    .map(entry => {
      const metric = entry.metrics.find(m => m.turnId === activeTurn.id);
      return metric ? { lapNumber: entry.lapNumber, metric } : null;
    })
    .filter((p): p is { lapNumber: number; metric: TurnMetric } => p !== null);

  // Best session passes for this turn (shortest duration = best; highest speeds = best)
  const bestDurationPass = sessionTurnPasses
    .filter(p => p.metric.durationMs > 0)
    .reduce<{ lapNumber: number; metric: TurnMetric } | null>(
      (best, p) => (!best || p.metric.durationMs < best.metric.durationMs ? p : best),
      null
    );
  const bestMaxApproachPass = sessionTurnPasses.reduce<{ lapNumber: number; metric: TurnMetric } | null>(
    (best, p) => (!best || p.metric.maxApproachSpeedKmH > best.metric.maxApproachSpeedKmH ? p : best),
    null
  );
  const bestEntryPass = sessionTurnPasses.reduce<{ lapNumber: number; metric: TurnMetric } | null>(
    (best, p) => (!best || p.metric.entrySpeedKmH > best.metric.entrySpeedKmH ? p : best),
    null
  );
  const bestLowestPass = sessionTurnPasses.reduce<{ lapNumber: number; metric: TurnMetric } | null>(
    (best, p) => (!best || p.metric.minSpeedKmH > best.metric.minSpeedKmH ? p : best),
    null
  );
  const bestExitPass = sessionTurnPasses.reduce<{ lapNumber: number; metric: TurnMetric } | null>(
    (best, p) => (!best || p.metric.exitSpeedKmH > best.metric.exitSpeedKmH ? p : best),
    null
  );

  const bestSessionDuration = bestDurationPass ? bestDurationPass.metric.durationMs : null;
  const bestSessionLowest = bestLowestPass ? bestLowestPass.metric.minSpeedKmH : 0;

  // Displayed summary metrics: selected lap if chosen, otherwise session best for each KPI
  const summaryDurationMetric = selectedLapNumber !== null ? currentMetric : bestDurationPass?.metric;
  const summaryMaxApproachMetric = selectedLapNumber !== null ? currentMetric : bestMaxApproachPass?.metric;
  const summaryEntryMetric = selectedLapNumber !== null ? currentMetric : bestEntryPass?.metric;
  const summaryLowestMetric = selectedLapNumber !== null ? currentMetric : bestLowestPass?.metric;
  const summaryExitMetric = selectedLapNumber !== null ? currentMetric : bestExitPass?.metric;

  return (
    <div className="flex flex-col h-full bg-neutral-900 border-t md:border-t-0 md:border-l border-neutral-800 text-white overflow-y-auto">
      {/* Turn Selector Header */}
      <div className="p-3 bg-neutral-950 border-b border-neutral-800 flex items-center justify-between gap-2">
        {/* Turn selector dropdown */}
        <div className="flex items-center gap-1.5 flex-1 min-w-0">
          <button
            onClick={handlePrevTurn}
            className="p-1.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded text-neutral-300 hover:text-white transition-colors"
            title="Previous Turn"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>

          <select
            value={activeTurn.id}
            onChange={(e) => onSelectTurn(e.target.value)}
            className="flex-1 bg-neutral-900 border border-neutral-800 rounded px-2.5 py-1.5 text-xs sm:text-sm font-semibold text-white focus:outline-none focus:border-purple-500"
          >
            {enabledTurns.map(t => {
              const hasCustomName = t.name && t.name !== `Turn ${t.turnNumber}` && t.name !== `T${t.turnNumber}` && t.name.trim() !== '';
              const label = hasCustomName 
                ? `Turn ${t.turnNumber}: ${t.name} (${t.direction.toUpperCase()})`
                : `Turn ${t.turnNumber} (${t.direction.toUpperCase()})`;
              return (
                <option key={t.id} value={t.id}>
                  {label}
                </option>
              );
            })}
          </select>

          <button
            onClick={handleNextTurn}
            className="p-1.5 bg-neutral-900 hover:bg-neutral-800 border border-neutral-800 rounded text-neutral-300 hover:text-white transition-colors"
            title="Next Turn"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        {/* Turn Direction Badge */}
        <span className={`text-[10px] font-bold px-2 py-1 rounded tracking-wider ${activeTurn.direction === 'left' ? 'bg-blue-950 text-blue-300 border border-blue-600/30' : 'bg-orange-950 text-orange-300 border border-orange-600/30'}`}>
          {activeTurn.direction === 'left' ? 'LEFT' : 'RIGHT'}
        </span>
      </div>

      <div className="p-3 sm:p-4 space-y-4">
        {/* Core Speeds & Turn Time Dashboard (Turn Time, Entry, Lowest, Exit) */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
              <Gauge className="w-4 h-4 text-purple-400" />
              Corner Speed Telemetry
            </span>
            <span className="text-[11px] text-neutral-500 font-mono">
              {selectedLapNumber !== null 
                ? (selectedLapNumber === 0 ? 'Pre-Lap' : selectedLapNumber < 0 ? 'Post-Lap' : `Lap ${selectedLapNumber}`) 
                : `${sessionTurnPasses.length} laps in session`}
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {/* 1. Turn Time (Entry to Exit) */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-emerald-500/30 bg-emerald-950/10">
              <div className="text-[10px] text-emerald-400 font-semibold uppercase flex items-center gap-1">
                <span>Turn Time</span>
                <Timer className="w-3 h-3 text-emerald-400" />
              </div>
              <div className="text-xl font-mono font-bold text-emerald-300 mt-0.5">
                {summaryDurationMetric && summaryDurationMetric.durationMs > 0
                  ? `${formatSectorTime(summaryDurationMetric.durationMs)}s`
                  : '--'}
              </div>
              <div className="text-[10px] font-mono mt-1">
                {summaryDurationMetric && summaryDurationMetric.deltaDurationMs !== undefined ? (
                  <span className={summaryDurationMetric.deltaDurationMs <= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                    {formatTimeDelta(summaryDurationMetric.deltaDurationMs)} vs ref
                  </span>
                ) : selectedLapNumber !== null && currentMetric && currentMetric.durationMs > 0 && bestSessionDuration !== null ? (
                  <span className={currentMetric.durationMs <= bestSessionDuration ? 'text-emerald-400 font-semibold' : 'text-red-400'}>
                    {currentMetric.durationMs <= bestSessionDuration ? '0.000s vs best' : `${formatTimeDelta(currentMetric.durationMs - bestSessionDuration)} vs best`}
                  </span>
                ) : (
                  <span className="text-neutral-500 font-sans">Best in session</span>
                )}
              </div>
            </div>

            {/* 2. Max Speed Before Turn */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-amber-500/30 bg-amber-950/10">
              <div className="text-[10px] text-amber-400 font-semibold uppercase">Max Before</div>
              <div className="text-xl font-mono font-bold text-amber-200 mt-0.5">
                {summaryMaxApproachMetric ? `${summaryMaxApproachMetric.maxApproachSpeedKmH.toFixed(1)}` : '--'}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[10px] font-mono mt-1">
                {summaryMaxApproachMetric && summaryMaxApproachMetric.deltaMaxApproachSpeedKmH !== undefined ? (
                  <span className={summaryMaxApproachMetric.deltaMaxApproachSpeedKmH >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                    {formatSpeedDelta(summaryMaxApproachMetric.deltaMaxApproachSpeedKmH)} vs ref
                  </span>
                ) : (
                  <span className="text-neutral-500 font-sans">Approach peak</span>
                )}
              </div>
            </div>

            {/* 3. Entry Speed */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <div className="text-[10px] text-cyan-400 font-semibold uppercase">Entry Speed</div>
              <div className="text-xl font-mono font-bold text-white mt-0.5">
                {summaryEntryMetric ? `${summaryEntryMetric.entrySpeedKmH.toFixed(1)}` : '--'}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[10px] font-mono mt-1">
                {summaryEntryMetric && summaryEntryMetric.deltaEntrySpeedKmH !== undefined ? (
                  <span className={summaryEntryMetric.deltaEntrySpeedKmH >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                    {formatSpeedDelta(summaryEntryMetric.deltaEntrySpeedKmH)} vs ref
                  </span>
                ) : (
                  <span className="text-neutral-500 font-sans">At entry gate</span>
                )}
              </div>
            </div>

            {/* 3. Lowest Speed (Apex) */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-purple-500/40 bg-purple-950/10">
              <div className="text-[10px] text-purple-400 font-semibold uppercase flex items-center gap-1">
                <span>Lowest Speed</span>
                <Award className="w-3 h-3 text-purple-400" />
              </div>
              <div className="text-xl font-mono font-bold text-purple-300 mt-0.5">
                {summaryLowestMetric ? `${summaryLowestMetric.minSpeedKmH.toFixed(1)}` : '--'}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[10px] font-mono mt-1">
                {summaryLowestMetric && summaryLowestMetric.deltaMinSpeedKmH !== undefined ? (
                  <span className={summaryLowestMetric.deltaMinSpeedKmH >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                    {formatSpeedDelta(summaryLowestMetric.deltaMinSpeedKmH)} vs ref
                  </span>
                ) : (
                  <span className="text-neutral-500 font-sans">Apex minimum</span>
                )}
              </div>
            </div>

            {/* 4. Exit Speed */}
            <div className="bg-neutral-950 p-2.5 rounded-lg border border-neutral-800">
              <div className="text-[10px] text-orange-400 font-semibold uppercase">Exit Speed</div>
              <div className="text-xl font-mono font-bold text-white mt-0.5">
                {summaryExitMetric ? `${summaryExitMetric.exitSpeedKmH.toFixed(1)}` : '--'}
                <span className="text-[10px] text-neutral-500 font-normal ml-1">km/h</span>
              </div>
              <div className="text-[10px] font-mono mt-1">
                {summaryExitMetric && summaryExitMetric.deltaExitSpeedKmH !== undefined ? (
                  <span className={summaryExitMetric.deltaExitSpeedKmH >= 0 ? 'text-emerald-400 font-semibold' : 'text-red-400 font-semibold'}>
                    {formatSpeedDelta(summaryExitMetric.deltaExitSpeedKmH)} vs ref
                  </span>
                ) : (
                  <span className="text-neutral-500 font-sans">At exit gate</span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* SESSION LAP-BY-LAP COMPARISON TABLE */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-neutral-400 flex items-center gap-1.5">
              <TrendingUp className="w-3.5 h-3.5 text-emerald-400" />
              Lap-by-Lap Turn Comparison
            </span>
            <span className="text-[11px] text-neutral-500">Click a lap to isolate</span>
          </div>

          {sessionTurnPasses.length === 0 ? (
            <div className="p-4 text-center text-xs text-neutral-500">No laps detected in this session.</div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-neutral-800">
              <table className="w-full text-xs text-left">
                <thead className="bg-neutral-950 text-[10px] uppercase text-neutral-400 font-semibold border-b border-neutral-800">
                  <tr>
                    <th className="py-2 px-2.5">Lap</th>
                    <th className="py-2 px-2 text-right">Time</th>
                    <th className="py-2 px-2 text-right">Max</th>
                    <th className="py-2 px-2 text-right">Entry</th>
                    <th className="py-2 px-2 text-right">Slowest</th>
                    <th className="py-2 px-2 text-right">Exit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-neutral-900 bg-neutral-900/60 font-mono">
                  {sessionTurnPasses.map(({ lapNumber, metric }) => {
                    const isSelected = selectedLapNumber === lapNumber;
                    const isBestLowest = metric.minSpeedKmH === bestSessionLowest;
                    const isBestTime = bestSessionDuration !== null && metric.durationMs === bestSessionDuration;
                    const lapObj = sessionLaps.find(l => l.lapNumber === lapNumber);
                    const lapColor = lapsByColor ? getLapColor(lapNumber, lapObj?.lapType) : undefined;

                    return (
                      <tr
                        key={lapNumber}
                        onClick={() => {
                          onSelectLap(isSelected ? null : lapNumber);
                        }}
                        style={lapColor ? { borderLeft: `3px solid ${lapColor}` } : undefined}
                        className={`cursor-pointer transition-colors ${isSelected ? 'bg-purple-950/40 text-purple-200 font-bold' : 'hover:bg-neutral-800/60 text-neutral-300'}`}
                      >
                        <td className="py-2 px-2.5 font-sans font-semibold">
                          <div className="flex items-center gap-1.5">
                            {lapColor && (
                              <span
                                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                                style={{ backgroundColor: lapColor }}
                              />
                            )}
                            <span style={lapColor ? { color: lapColor } : undefined}>
                              {lapNumber === 0 ? 'Pre' : lapNumber < 0 ? 'Post' : `L${lapNumber}`}
                            </span>
                            {isBestTime && <Timer className="w-3 h-3 text-emerald-400 flex-shrink-0" />}
                            {isBestLowest && <Award className="w-3 h-3 text-purple-400 flex-shrink-0" />}
                          </div>
                        </td>
                        <td className={`py-2 px-2 text-right ${isBestTime ? 'text-emerald-300 font-bold' : 'text-neutral-200'}`}>
                          <div>{metric.durationMs > 0 ? `${formatSectorTime(metric.durationMs)}s` : '--'}</div>
                          {metric.deltaDurationMs !== undefined && (
                            <div className={`text-[10px] ${metric.deltaDurationMs <= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatTimeDelta(metric.deltaDurationMs)}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right text-amber-300">
                          <div>{metric.maxApproachSpeedKmH.toFixed(1)}</div>
                          {metric.deltaMaxApproachSpeedKmH !== undefined && (
                            <div className={`text-[10px] ${metric.deltaMaxApproachSpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatSpeedDelta(metric.deltaMaxApproachSpeedKmH)}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right text-cyan-400">
                          <div>{metric.entrySpeedKmH.toFixed(1)}</div>
                          {metric.deltaEntrySpeedKmH !== undefined && (
                            <div className={`text-[10px] ${metric.deltaEntrySpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatSpeedDelta(metric.deltaEntrySpeedKmH)}
                            </div>
                          )}
                        </td>
                        <td className={`py-2 px-2 text-right ${isBestLowest ? 'text-purple-300 font-bold' : 'text-white'}`}>
                          <div>{metric.minSpeedKmH.toFixed(1)}</div>
                          {metric.deltaMinSpeedKmH !== undefined && (
                            <div className={`text-[10px] ${metric.deltaMinSpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatSpeedDelta(metric.deltaMinSpeedKmH)}
                            </div>
                          )}
                        </td>
                        <td className="py-2 px-2 text-right text-orange-400">
                          <div>{metric.exitSpeedKmH.toFixed(1)}</div>
                          {metric.deltaExitSpeedKmH !== undefined && (
                            <div className={`text-[10px] ${metric.deltaExitSpeedKmH >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                              {formatSpeedDelta(metric.deltaExitSpeedKmH)}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
