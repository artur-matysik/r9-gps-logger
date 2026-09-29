import sqlite3 from 'sqlite3';
import path from 'path';
import fs from 'fs';

const dataDir = path.join(__dirname, '..', 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'database.sqlite');
const db = new sqlite3.Database(dbPath);

export function initDb() {
  return new Promise<void>((resolve, reject) => {
    db.serialize(() => {
      db.run(`
        CREATE TABLE IF NOT EXISTS sessions (
          id TEXT PRIMARY KEY,
          original_filename TEXT,
          start_time TEXT,
          end_time TEXT,
          track_name TEXT,
          rider_name TEXT,
          bike_name TEXT,
          best_lap_time REAL,
          lap_count INTEGER,
          data_filepath TEXT,
          created_at TEXT
        )
      `, (err) => {
        if (err) reject(err);
        else resolve();
      });
    });
  });
}

export interface Session {
  id: string;
  original_filename: string;
  start_time: string; // ISO string
  end_time: string;
  track_name: string | null;
  rider_name: string | null;
  bike_name: string | null;
  best_lap_time: number | null;
  lap_count: number;
  data_filepath: string; // path to JSON or CSV file
  created_at: string;
}

export function insertSession(session: Session): Promise<void> {
  return new Promise((resolve, reject) => {
    const stmt = db.prepare(`
      INSERT INTO sessions (
        id, original_filename, start_time, end_time, track_name,
        rider_name, bike_name, best_lap_time, lap_count, data_filepath, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    
    stmt.run([
      session.id, session.original_filename, session.start_time, session.end_time,
      session.track_name, session.rider_name, session.bike_name, session.best_lap_time,
      session.lap_count, session.data_filepath, session.created_at
    ], (err) => {
      if (err) reject(err);
      else resolve();
    });
    stmt.finalize();
  });
}

export function updateSession(id: string, updates: Partial<Session>): Promise<void> {
  return new Promise((resolve, reject) => {
    const keys = Object.keys(updates).filter(k => k !== 'id' && k !== 'created_at');
    if (keys.length === 0) return resolve();

    const setClause = keys.map(k => `${k} = ?`).join(', ');
    const values = keys.map(k => (updates as any)[k]);
    values.push(id);

    db.run(`UPDATE sessions SET ${setClause} WHERE id = ?`, values, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

export function getSessions(filters: any = {}): Promise<Session[]> {
  return new Promise((resolve, reject) => {
    let query = 'SELECT * FROM sessions';
    const conditions: string[] = [];
    const values: any[] = [];

    if (filters.rider_name) {
      conditions.push('rider_name = ?');
      values.push(filters.rider_name);
    }
    if (filters.track_name) {
      conditions.push('track_name = ?');
      values.push(filters.track_name);
    }
    // Simple date filter based on YYYY-MM-DD
    if (filters.date) {
      conditions.push('start_time LIKE ?');
      values.push(`${filters.date}%`);
    }

    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }

    query += ' ORDER BY start_time DESC';

    db.all(query, values, (err, rows) => {
      if (err) reject(err);
      else resolve(rows as Session[]);
    });
  });
}

export function getSessionById(id: string): Promise<Session | null> {
  return new Promise((resolve, reject) => {
    db.get('SELECT * FROM sessions WHERE id = ?', [id], (err, row) => {
      if (err) reject(err);
      else resolve((row as Session) || null);
    });
  });
}

export function deleteSession(id: string): Promise<void> {
  return new Promise((resolve, reject) => {
    db.run('DELETE FROM sessions WHERE id = ?', [id], (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}
