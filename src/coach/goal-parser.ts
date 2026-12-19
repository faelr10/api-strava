export interface ParsedGoal {
  distancia_m: number;
  tempo_s: number;
  prazo: Date | null;
}

const MONTHS = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const EXAMPLE = 'Escreva, por exemplo: "10 km em 55 min até 31/03/2027" ou "meia maratona em 2h10".';

/** Interpreta objetivos como "correr 10 km em 55 min até março" ou "5 km no ritmo 5:30/km em 12 semanas". */
export function parseGoal(text: string, now = new Date()): ParsedGoal | { erro: string } {
  const t = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');

  const distancia_m = parseDistance(t);
  if (!distancia_m) return { erro: `Não identifiquei a distância do objetivo. ${EXAMPLE}` };

  const tempo_s = parseTime(t, distancia_m);
  if (!tempo_s) return { erro: `Não identifiquei o tempo-alvo do objetivo. ${EXAMPLE}` };

  const pace = tempo_s / (distancia_m / 1000);
  if (pace < 150 || pace > 900) {
    return { erro: `O objetivo daria um ritmo de ${Math.floor(pace / 60)}:${String(Math.round(pace % 60)).padStart(2, '0')}/km, fora do razoável. ${EXAMPLE}` };
  }
  return { distancia_m, tempo_s, prazo: parseDeadline(t, now) };
}

function parseDistance(t: string): number | null {
  if (/meia[\s-]*maratona|\bmeia\b|21[.,]1\s*km|\b21\s*k\b/.test(t)) return 21097.5;
  if (/maratona|42[.,]2\s*km|\b42\s*k\b/.test(t)) return 42195;
  const km = /(\d+(?:[.,]\d+)?)\s*(?:km|k|quilometros?)\b/.exec(t);
  if (km) return Number(km[1].replace(',', '.')) * 1000;
  const m = /\b(\d{3,5})\s*(?:m|metros)\b/.exec(t);
  return m ? Number(m[1]) : null;
}

function parseTime(t: string, meters: number): number | null {
  const pace = /(\d{1,2}):([0-5]\d)\s*(?:min)?\s*\/\s*km/.exec(t) ?? /ritmo\s*(?:de\s*)?(\d{1,2}):([0-5]\d)/.exec(t);
  if (pace) return (Number(pace[1]) * 60 + Number(pace[2])) * (meters / 1000);
  const hms = /\b(\d{1,2}):([0-5]\d):([0-5]\d)\b/.exec(t);
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3]);
  const hours = /\b(\d{1,2})\s*h\s*(\d{2})/.exec(t)
    ?? /\b(\d{1,2})\s*h(?:oras?)?\b\s*(?:e\s*)?(\d{1,2})?\s*(?:min(?:utos)?)?/.exec(t);
  if (hours) return Number(hours[1]) * 3600 + Number(hours[2] ?? 0) * 60;
  const ms = /\b(\d{1,3}):([0-5]\d)\b/.exec(t);
  if (ms) return Number(ms[1]) * 60 + Number(ms[2]);
  const min = /\b(\d{1,3})\s*(?:min|minutos)\b/.exec(t);
  return min ? Number(min[1]) * 60 : null;
}

function parseDeadline(t: string, now: Date): Date | null {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const full = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(t);
  if (full) {
    const day = Number(full[1]);
    const month = Number(full[2]) - 1;
    let year = full[3] ? Number(full[3]) : today.getFullYear();
    if (year < 100) year += 2000;
    const d = new Date(year, month, day);
    if (!full[3] && d < today) d.setFullYear(d.getFullYear() + 1);
    return d.getMonth() === month ? d : null;
  }
  const named = new RegExp(`\\b(${MONTHS.join('|')})\\b(?:\\s*(?:de\\s*)?(\\d{4}))?`).exec(t);
  if (named) {
    const month = MONTHS.indexOf(named[1]);
    let year = named[2] ? Number(named[2]) : today.getFullYear();
    if (!named[2] && month < today.getMonth()) year++;
    return new Date(year, month + 1, 0);
  }
  const rel = /\bem\s+(\d{1,3})\s*(dias?|semanas?|mes(?:es)?)\b/.exec(t);
  if (rel) {
    const n = Number(rel[1]);
    const d = new Date(today);
    if (rel[2].startsWith('dia')) d.setDate(d.getDate() + n);
    else if (rel[2].startsWith('semana')) d.setDate(d.getDate() + n * 7);
    else d.setMonth(d.getMonth() + n);
    return d;
  }
  return null;
}
