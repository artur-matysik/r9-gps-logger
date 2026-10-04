import { Flag, Gauge, TrendingUp } from 'lucide-react';
import { formatLapTime } from '../utils/lapTimer';
import type { Lap } from '../utils/lapTimer';

interface LapStatisticsProps {
  laps: Lap[];
  selectedLap: number | null;
  onSelectLap: (lapNumber: number | null) => void;
}

export default function LapStatistics({ laps, selectedLap, onSelectLap }: LapStatisticsProps) {
  if (laps.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center p-8 text-center text-neutral-500">
        <Flag className="w-12 h-12 mb-4 opacity-20" />
        <p>No laps detected.</p>
        <p className="text-xs">Click on the map to set a Start/Finish line.</p>
      </div>
    );
  }

  // Find fastest lap for highlighting (strictly regular competition laps)
  const validLaps = laps.filter(l => l.lapTimeMs > 0 && l.lapNumber > 0 && l.lapType !== 'pre-lap' && l.lapType !== 'post-lap');
  const bestLapMs = validLaps.length > 0 
    ? Math.min(...validLaps.map(l => l.lapTimeMs)) 
    : Infinity;

  return (
    <div className="flex flex-col h-full bg-neutral-900">
      <div className="p-4 border-b border-neutral-800 flex justify-between items-center bg-neutral-950">
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Flag className="w-5 h-5 text-emerald-500" />
          Session Laps
        </h2>
        
        {selectedLap !== null && (
          <button 
            onClick={() => onSelectLap(null)}
            className="text-xs text-neutral-400 hover:text-white bg-neutral-800 px-2 py-1 rounded"
          >
            Show All
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto">
        {laps.map((lap) => {
          const isSelected = selectedLap === lap.lapNumber;
          const isBestLap = lap.lapTimeMs === bestLapMs;

          return (
            <div 
              key={lap.lapNumber}
              onClick={() => onSelectLap(isSelected ? null : lap.lapNumber)}
              className={`p-4 border-b border-neutral-800 cursor-pointer transition-colors ${
                isSelected ? 'bg-red-900/20 border-l-4 border-l-red-500' : 'hover:bg-neutral-800/50 border-l-4 border-l-transparent'
              }`}
            >
              <div className="flex items-end justify-between mb-3">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-neutral-400">LAP {lap.lapNumber}</span>
                  {isBestLap && (
                    <span className="px-1.5 py-0.5 text-[10px] font-bold text-emerald-900 bg-emerald-500 rounded">
                      BEST
                    </span>
                  )}
                </div>
                <div className={`text-xl font-mono font-bold tracking-tight ${isBestLap ? 'text-emerald-400' : 'text-white'}`}>
                  {formatLapTime(lap.lapTimeMs)}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div className="flex items-center gap-2 text-sm text-neutral-400">
                  <TrendingUp className="w-4 h-4 text-neutral-500" />
                  <div>
                    <div className="text-[10px] uppercase tracking-wider opacity-70">Top Speed</div>
                    <div className="font-mono text-white">{lap.maxSpeedKmH.toFixed(1)} <span className="text-xs text-neutral-500">km/h</span></div>
                  </div>
                </div>
                
                <div className="flex items-center gap-2 text-sm text-neutral-400">
                  <Gauge className="w-4 h-4 text-neutral-500" />
                  <div>
                    <div className="text-[10px] uppercase tracking-wider opacity-70">Avg Speed</div>
                    <div className="font-mono text-white">{lap.avgSpeedKmH.toFixed(1)} <span className="text-xs text-neutral-500">km/h</span></div>
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
