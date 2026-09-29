import Papa from 'papaparse';
import fs from 'fs';

export interface TrackPoint {
  time: string; // Storing as ISO string in backend for easier JSON serialization
  lat: number;
  lng: number;
  speedKmH: number;
  altitude?: number;
}

export function parseTelemetryFile(filePath: string, originalFilename: string): Promise<TrackPoint[]> {
  return new Promise((resolve, reject) => {
    fs.readFile(filePath, 'utf-8', (err, text) => {
      if (err) return reject(err);
      
      const extension = originalFilename.split('.').pop()?.toLowerCase();
      try {
        if (extension === 'csv') {
          resolve(parseCsvLog(text));
        } else if (extension === 'vbo') {
          resolve(parseVboLog(text));
        } else {
          resolve(parseNmeaLog(text));
        }
      } catch (e) {
        reject(e);
      }
    });
  });
}

function parseCsvLog(text: string): TrackPoint[] {
  // RaceBox CSV files have a preamble. Find the header row to slice the string.
  const lines = text.split('\n');
  let headerIndex = 0;
  let globalDate = '1970-01-01';

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].toLowerCase();
    
    // Extract global date if present (e.g. "Date UTC,2026-08-02T03:05:24+00:00")
    if (l.startsWith('date utc') || l.startsWith('date')) {
      const match = lines[i].match(/\d{4}-\d{2}-\d{2}/);
      if (match) globalDate = match[0];
      else {
        const altMatch = lines[i].match(/(\d{2})\/(\d{2})\/(\d{4})/); // DD/MM/YYYY
        if (altMatch) globalDate = `${altMatch[3]}-${altMatch[2]}-${altMatch[1]}`;
      }
    }

    if (l.includes('lat') && l.includes('lon') && l.includes('time')) {
      headerIndex = i;
      break;
    }
  }
  const csvText = lines.slice(headerIndex).join('\n');

  const result = Papa.parse(csvText, { header: true, skipEmptyLines: true });
  const points: TrackPoint[] = [];
  
  for (const row of result.data as any[]) {
    const keys = Object.keys(row);
    const timeKey = keys.find(k => k.toLowerCase().includes('time') || k.toLowerCase() === 't');
    const dateKey = keys.find(k => k.toLowerCase().includes('date'));
    const latKey = keys.find(k => k.toLowerCase().includes('lat'));
    const lonKey = keys.find(k => k.toLowerCase().includes('lon') || k.toLowerCase().includes('lng'));
    const speedKey = keys.find(k => k.toLowerCase().includes('speed') || k.toLowerCase().includes('vel'));
    const altKey = keys.find(k => k.toLowerCase().includes('alt') || k.toLowerCase().includes('height'));

    if (latKey && lonKey && speedKey && timeKey) {
      const lat = parseFloat(row[latKey]);
      const lng = parseFloat(row[lonKey]);
      let speedKmH = parseFloat(row[speedKey]);
      
      if (speedKey.toLowerCase().includes('m/s')) speedKmH *= 3.6;
      else if (speedKey.toLowerCase().includes('mph')) speedKmH *= 1.60934;
      
      let timeObj = new Date();
      if (dateKey && row[dateKey]) {
        timeObj = new Date(`${row[dateKey]}T${row[timeKey]}`);
        if (isNaN(timeObj.getTime())) timeObj = new Date(row[timeKey]);
      } else {
        timeObj = new Date(row[timeKey]);
      }
      
      if (isNaN(timeObj.getTime())) {
          timeObj = new Date(`${globalDate}T${row[timeKey]}Z`);
      }

      if (!isNaN(lat) && !isNaN(lng) && !isNaN(speedKmH) && !isNaN(timeObj.getTime())) {
        points.push({
          time: timeObj.toISOString(),
          lat,
          lng,
          speedKmH,
          altitude: altKey ? parseFloat(row[altKey]) : undefined
        });
      }
    }
  }
  return points;
}

function parseCoordinate(coordStr: string, direction: string): number | null {
  if (!coordStr || !direction) return null;
  const dotIndex = coordStr.indexOf('.');
  if (dotIndex === -1) return null;
  const minutesStr = coordStr.substring(dotIndex - 2);
  const degreesStr = coordStr.substring(0, dotIndex - 2);
  let degrees = parseInt(degreesStr, 10);
  let minutes = parseFloat(minutesStr);
  let decimalDegrees = degrees + (minutes / 60);
  if (direction === 'S' || direction === 'W') decimalDegrees = -decimalDegrees;
  return decimalDegrees;
}

function parseTime(timeStr: string, dateStr: string): Date | null {
  if (!timeStr || !dateStr || timeStr.length < 6 || dateStr.length !== 6) return null;
  const hours = parseInt(timeStr.substring(0, 2), 10);
  const minutes = parseInt(timeStr.substring(2, 4), 10);
  const seconds = parseInt(timeStr.substring(4, 6), 10);
  const milliseconds = timeStr.includes('.') ? parseInt(timeStr.split('.')[1].padEnd(3, '0'), 10) : 0;
  const day = parseInt(dateStr.substring(0, 2), 10);
  const month = parseInt(dateStr.substring(2, 4), 10) - 1;
  const year = 2000 + parseInt(dateStr.substring(4, 6), 10);
  return new Date(Date.UTC(year, month, day, hours, minutes, seconds, milliseconds));
}

function parseNmeaLog(rawText: string): TrackPoint[] {
  const lines = rawText.split('\n');
  const points: TrackPoint[] = [];
  let currentPoint: Partial<TrackPoint> = {};
  let lastTimeStr = '';

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('$')) continue;
    const parts = trimmed.split(',');
    const messageId = parts[0];

    if (messageId === '$GPRMC' || messageId === '$GNRMC') {
      if (parts[2] !== 'A') continue;
      const timeStr = parts[1];
      const dateStr = parts[9];
      const parsedTime = parseTime(timeStr, dateStr);
      const lat = parseCoordinate(parts[3], parts[4]);
      const lng = parseCoordinate(parts[5], parts[6]);
      const speedKmH = parseFloat(parts[7]) * 1.852; 

      if (parsedTime && !isNaN(parsedTime.getTime()) && lat !== null && !isNaN(lat) && lng !== null && !isNaN(lng) && !isNaN(speedKmH)) {
        currentPoint = { time: parsedTime.toISOString(), lat, lng, speedKmH };
        lastTimeStr = timeStr;
        points.push(currentPoint as TrackPoint);
      }
    } else if (messageId === '$GPGGA' || messageId === '$GNGGA') {
      const timeStr = parts[1];
      if (timeStr === lastTimeStr && points.length > 0) {
        const altStr = parts[9];
        if (altStr) points[points.length - 1].altitude = parseFloat(altStr);
      }
    }
  }
  return points;
}

function parseVboLog(text: string): TrackPoint[] {
  const lines = text.split('\n');
  const points: TrackPoint[] = [];
  let inData = false;
  let cols: string[] = [];
  
  // Extract date from header like "File created on 02/08/2026"
  let dateStr = '010126'; // fallback
  const dateMatch = text.match(/File created on (\d{2})\/(\d{2})\/(\d{4})/);
  if (dateMatch) {
    const d = dateMatch[1];
    const m = dateMatch[2];
    const y = dateMatch[3].substring(2);
    dateStr = `${d}${m}${y}`;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '[column names]') {
      cols = lines[i+1].trim().split(/\s+/);
      continue;
    }
    if (line === '[data]') {
      inData = true;
      continue;
    }
    
    if (inData && line.length > 0 && !line.startsWith('[')) {
      const vals = line.split(/\s+/);
      const row: any = {};
      cols.forEach((col, idx) => { row[col.toLowerCase()] = vals[idx]; });
      
      const timeStr = row['time'];
      const latStr = row['lat'] || row['latitude'];
      const lonStr = row['lon'] || row['long'] || row['longitude'] || row['lng'];
      const speedStr = row['velocity'] || row['velocity kmh'] || row['speed'];
      const altStr = row['height'] || row['alt'] || row['altitude'];

      if (timeStr && latStr && lonStr && speedStr) {
         let lat = parseFloat(latStr) / 60.0;
         let lng = parseFloat(lonStr) / 60.0;
         lng = -lng;

         const speedKmH = parseFloat(speedStr);
         let parsedTime = parseTime(timeStr, dateStr);
         if (!parsedTime) {
            const today = new Date().toISOString().split('T')[0];
            const h = timeStr.substring(0,2);
            const m = timeStr.substring(2,4);
            const s = timeStr.substring(4);
            parsedTime = new Date(`${today}T${h}:${m}:${s}Z`);
         }
         
         points.push({
           time: parsedTime.toISOString(),
           lat,
           lng,
           speedKmH,
           altitude: altStr ? parseFloat(altStr) : undefined
         });
      }
    }
  }
  return points;
}
