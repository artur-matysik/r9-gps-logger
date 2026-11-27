import { useEffect, useState, useMemo } from 'react';
import { fetchSessions } from '../utils/api';
import type { SessionMeta } from '../utils/api';
import { Trophy, Clock, Route, Calendar, TrendingUp } from 'lucide-react';
import { formatLapTime } from '../utils/lapTimer';

export default function StatisticsTab() {
  const [sessions, setSessions] = useState<SessionMeta[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchSessions().then(data => {
      setSessions(data);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const formatDate = (dateStr: string) => {
    const d = new Date(dateStr);
    const pad = (n: number) => n.toString().padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  const statsByDate = useMemo(() => {
    const grouped: Record<string, any> = {};
    sessions.forEach(s => {
      if (!s.start_time) return;
      const date = formatDate(s.start_time);
      const rider = s.rider_name || 'Unknown Rider';
      const riderKey = s.rider_id || rider;
      const key = `${date}_${riderKey}`;
      
      if (!grouped[key]) {
        grouped[key] = {
          date,
          rider,
          totalLaps: 0,
          totalSessions: 0,
          totalTimeMs: 0,
          totalDistance: 0,
          bestLap: Infinity,
        };
      } else if (s.rider_name) {
        grouped[key].rider = s.rider_name;
      }
      
      grouped[key].totalSessions++;
      grouped[key].totalLaps += s.lap_count || 0;
      grouped[key].totalTimeMs += new Date(s.end_time).getTime() - new Date(s.start_time).getTime();
      if (s.total_distance) grouped[key].totalDistance += s.total_distance;
      if (s.best_lap_time && s.best_lap_time > 0 && s.best_lap_time < grouped[key].bestLap) {
        grouped[key].bestLap = s.best_lap_time;
      }
    });
    return Object.values(grouped).sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());
  }, [sessions]);

  const statsByTrack = useMemo(() => {
    const grouped: Record<string, any> = {};
    sessions.forEach(s => {
      if (!s.track_name) return;
      const track = s.track_name;
      const rider = s.rider_name || 'Unknown Rider';
      const riderKey = s.rider_id || rider;
      const key = `${track}_${riderKey}`;
      const date = formatDate(s.start_time);

      if (!grouped[key]) {
        grouped[key] = {
          track,
          rider,
          totalLaps: 0,
          totalSessions: 0,
          bestLap: Infinity,
          days: new Set<string>()
        };
      } else if (s.rider_name) {
        grouped[key].rider = s.rider_name;
      }
      
      grouped[key].totalSessions++;
      grouped[key].totalLaps += s.lap_count || 0;
      grouped[key].days.add(date);
      if (s.best_lap_time && s.best_lap_time > 0 && s.best_lap_time < grouped[key].bestLap) {
        grouped[key].bestLap = s.best_lap_time;
      }
    });
    return Object.values(grouped).sort((a, b) => b.totalLaps - a.totalLaps); // Sort by most laps
  }, [sessions]);

  if (loading) return <div className="p-8 text-center text-neutral-400">Loading statistics...</div>;

  return (
    <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-8 overflow-y-auto h-full pb-20">
      
      <div>
        <h2 className="text-xl font-bold text-white flex items-center gap-2 mb-4">
          <Route className="w-5 h-5 text-emerald-500" />
          Overall by Track & Rider
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {statsByTrack.length === 0 ? <p className="text-neutral-500">No track data available.</p> : null}
          {statsByTrack.map((stat, i) => (
            <div key={i} className="bg-neutral-900 border border-neutral-800 rounded-lg p-4 shadow-sm">
              <div className="flex justify-between items-start mb-3 border-b border-neutral-800 pb-2">
                <div>
                  <h3 className="font-bold text-emerald-400">{stat.track}</h3>
                  <p className="text-xs text-neutral-400">{stat.rider}</p>
                </div>
                <div className="text-right">
                  <div className="text-xs text-neutral-500 uppercase tracking-wider">Best Lap</div>
                  <div className="font-mono text-lg text-amber-500 font-bold">
                    {stat.bestLap === Infinity ? '--:--.---' : formatLapTime(stat.bestLap)}
                  </div>
                </div>
              </div>
              
              <div className="grid grid-cols-3 gap-2 text-center text-sm">
                <div className="bg-neutral-950 rounded p-2 border border-neutral-800">
                  <div className="text-neutral-500 text-xs mb-1">Laps</div>
                  <div className="font-semibold text-white">{stat.totalLaps}</div>
                </div>
                <div className="bg-neutral-950 rounded p-2 border border-neutral-800">
                  <div className="text-neutral-500 text-xs mb-1">Sessions</div>
                  <div className="font-semibold text-white">{stat.totalSessions}</div>
                </div>
                <div className="bg-neutral-950 rounded p-2 border border-neutral-800">
                  <div className="text-neutral-500 text-xs mb-1">Days</div>
                  <div className="font-semibold text-white">{stat.days.size}</div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <h2 className="text-xl font-bold text-white flex items-center gap-2 mb-4">
          <Calendar className="w-5 h-5 text-blue-500" />
          Summary by Day & Rider
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {statsByDate.length === 0 ? <p className="text-neutral-500">No session data available.</p> : null}
          {statsByDate.map((stat, i) => (
            <div key={i} className="bg-neutral-900 border border-neutral-800 rounded-lg p-4 shadow-sm">
              <div className="flex justify-between items-start mb-3 border-b border-neutral-800 pb-2">
                <div>
                  <h3 className="font-bold text-blue-400">{stat.date}</h3>
                  <p className="text-xs text-neutral-400">{stat.rider}</p>
                </div>
                <div className="text-right">
                  <div className="text-xs text-neutral-500 uppercase tracking-wider">Best Lap</div>
                  <div className="font-mono text-sm text-amber-500 font-bold">
                    {stat.bestLap === Infinity ? '--:--.---' : formatLapTime(stat.bestLap)}
                  </div>
                </div>
              </div>
              
              <div className="grid grid-cols-2 gap-2 text-center text-sm mb-2">
                <div className="bg-neutral-950 rounded p-2 border border-neutral-800 flex flex-col items-center justify-center">
                  <Trophy className="w-4 h-4 text-neutral-500 mb-1" />
                  <div className="font-semibold text-white">{stat.totalLaps} Laps</div>
                  <div className="text-neutral-500 text-xs">across {stat.totalSessions} sessions</div>
                </div>
                <div className="bg-neutral-950 rounded p-2 border border-neutral-800 flex flex-col items-center justify-center">
                  <TrendingUp className="w-4 h-4 text-neutral-500 mb-1" />
                  <div className="font-semibold text-white">{(stat.totalDistance / 1000).toFixed(1)} km</div>
                  <div className="text-neutral-500 text-xs">Total distance</div>
                </div>
              </div>
              
              <div className="bg-neutral-950 rounded p-2 border border-neutral-800 flex items-center justify-center gap-2">
                <Clock className="w-4 h-4 text-neutral-500" />
                <span className="text-neutral-300 text-sm">
                  {Math.floor(stat.totalTimeMs / 3600000)}h {Math.floor((stat.totalTimeMs % 3600000) / 60000)}m riding time
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

    </div>
  );
}
