import { StravaActivity } from '../strava/strava.types';
import { parseGoal } from './goal-parser';

interface Split {
  distance: number;
  moving_time: number;
  elapsed_time: number;
}

interface Effort {
  name: string;
  elapsed_time: number;
  pr_rank?: number | null;
}

export interface ActivityDetail {
  splits_metric?: Split[];
  best_efforts?: Effort[];
}

export const EFFORT_DISTANCES: Record<string, number> = {
  '400m': 400,
  '1/2 mile': 805,
  '1K': 1000,
  '1 mile': 1609,
  '2 mile': 3219,
  '5K': 5000,
  '10K': 10000,
  '15K': 15000,
  'Half-Marathon': 21097,
};
export const EFFORT_NAMES = Object.keys(EFFORT_DISTANCES);

export const TARGET_KINDS = [
  'tiro_200m',
  'tiro_400m',
  'tiro_800m',
  'tiro_1km',
  'limiar',
  'ritmo_maratona',
  'rodagem_leve',
  'longao',
] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export const SESSION_KINDS = ['curto/solto', 'longo', 'intenso', 'intervalado', 'moderado', 'leve'] as const;

/**
 * Zonas de Jack Daniels (Daniels' Running Formula) como fração do VDOT; fração maior = mais rápido.
 * Calibradas na tabela de VDOT 40: E 5:50–6:43, M ~5:30, T ~5:05, I ~4:41, R ~4:24 por km.
 */
type DanielsZone = 'E' | 'M' | 'T' | 'I' | 'R';
const ZONES: Record<DanielsZone, { nome: string; range: [number, number] }> = {
  E: { nome: 'E (fácil)', range: [0.62, 0.73] },
  M: { nome: 'M (ritmo de maratona)', range: [0.79, 0.81] },
  T: { nome: 'T (limiar)', range: [0.86, 0.88] },
  I: { nome: 'I (intervalado, VO2máx)', range: [0.965, 0.985] },
  R: { nome: 'R (repetição, velocidade)', range: [1.03, 1.07] },
};
const TARGETS: Record<TargetKind, { zone: DanielsZone; repDistance?: number; range?: [number, number] }> = {
  tiro_200m: { zone: 'R', repDistance: 200 },
  tiro_400m: { zone: 'R', repDistance: 400 },
  tiro_800m: { zone: 'I', repDistance: 800 },
  tiro_1km: { zone: 'I', repDistance: 1000 },
  limiar: { zone: 'T', repDistance: 1000 },
  ritmo_maratona: { zone: 'M' },
  rodagem_leve: { zone: 'E' },
  longao: { zone: 'E' },
};
/** Esforços usados para o VDOT: de 1 milha à meia maratona (marcas curtas superestimam a resistência). */
const VDOT_EFFORTS = ['1 mile', '2 mile', '5K', '10K', '15K', 'Half-Marathon'];

/** VDOT pelas equações de Daniels e Gilbert. */
function vdotOf(meters: number, seconds: number): number {
  const min = seconds / 60;
  const v = meters / min;
  const vo2 = -4.6 + 0.182258 * v + 0.000104 * v * v;
  const pct = 0.8 + 0.1894393 * Math.exp(-0.012778 * min) + 0.2989558 * Math.exp(-0.1932605 * min);
  return vo2 / pct;
}

/** Ritmo (s/km) correspondente a uma fração do VDOT. */
function paceAtVdot(vdot: number, fraction: number): number {
  const vo2 = vdot * fraction;
  const v = (-0.182258 + Math.sqrt(0.182258 ** 2 + 4 * 0.000104 * (4.6 + vo2))) / (2 * 0.000104);
  return 60000 / v;
}

export type ReadinessLevel = 'livre' | 'moderado' | 'cansado';
/** Desloca a faixa de ritmo inteira (todos os tipos de treino) conforme o nível de hoje. */
const PACE_SLOWDOWN: Record<ReadinessLevel, number> = { livre: 1, moderado: 1.01, cansado: 1.03 };
const DOSE: Record<ReadinessLevel, string> = {
  livre: 'dose cheia: o tipo pedido pode ser feito na versão completa, no meio ou na metade de cima da faixa',
  moderado: 'dose normal com cautela: mantenha o tipo pedido e o volume habitual; só evite empilhar outro treino forte se o último forte foi ontem',
  cansado: 'dose reduzida: o treino pedido continua útil, um pouco mais curto; rodagem leve segue perto da distância habitual',
};
const REFERENCE_WINDOW_DAYS = 90;
/** Folga aceita na validação: um pouco mais rápido ou mais lento que a faixa calculada. */
const PACE_TOLERANCE_FAST = 0.97;
const PACE_TOLERANCE_SLOW = 1.05;

const DAY_MS = 864e5;
const WEEKDAYS = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];

/** O Strava envia start_date_local com "Z", mas o valor já é o horário local. */
const localDate = (a: StravaActivity) => new Date(a.start_date_local.replace(/Z$/, ''));
const isoDay = (d: Date) => d.toLocaleDateString('sv-SE');
const round = (n: number, digits = 1) => Number(n.toFixed(digits));

export function clock(seconds: number): string {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
}

export function parsePace(value: string): number | null {
  const match = /^(\d{1,2}):([0-5]\d)$/.exec(value.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

const paceOf = (seconds: number, meters: number) => (meters > 0 ? seconds / (meters / 1000) : 0);

interface Run {
  activity: StravaActivity;
  date: Date;
  daysAgo: number;
  splits: Split[];
  efforts: Effort[];
  kind: string;
}

export interface PlanBlock {
  repeticoes: number;
  distancia_m: number;
  ritmo_alvo: string;
  recuperacao: string;
}

export interface WorkoutPlan {
  tipo: 'tiro' | 'rodagem' | 'longao' | 'descanso';
  aquecimento_km: number;
  desaquecimento_km: number;
  blocos: PlanBlock[];
}

export interface PlanValidation {
  aprovado: boolean;
  problemas: string[];
  avisos: string[];
  resumo: string;
}

const RIEGEL_EXPONENT = 1.06;
/** Melhora semanal máxima usada na projeção; acima disso a extrapolação deixa de ser realista. */
const MAX_WEEKLY_GAIN = 0.01;
const PROJECTION_WINDOW_DAYS = 28;
const TREND_WEEKS = 12;
/** Acréscimo no expoente de Riegel a cada vez que a meta dobra a distância do maior treino recente. */
const ENDURANCE_PENALTY = 0.06;
const ENDURANCE_WINDOW_DAYS = 42;
/** Melhora semanal usada no cenário mostrado quando ainda não há tendência medida. */
const SCENARIO_WEEKLY_GAIN = 0.005;

/** Dados de treino do atleta e as regras usadas para prescrever e validar treinos. */
export class TrainingData {
  private readonly runs: Run[];
  private readonly today: Date;
  goalText: string | null = null;

  constructor(
    activities: StravaActivity[],
    details: Map<number, ActivityDetail>,
    private readonly now = new Date(),
  ) {
    this.today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const runs = activities
      .filter((a) => /Run$/.test(a.sport_type || a.type || ''))
      .sort((a, b) => b.start_date_local.localeCompare(a.start_date_local))
      .map((activity) => {
        const date = localDate(activity);
        const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
        const d = details.get(activity.id);
        return {
          activity,
          date,
          daysAgo: Math.max(0, Math.round((this.today.getTime() - day.getTime()) / DAY_MS)),
          splits: (d?.splits_metric ?? []).filter((s) => s.distance > 100),
          efforts: d?.best_efforts ?? [],
          kind: '',
        };
      });
    this.runs = runs;
    const ref5k = this.referenceTime('5K');
    for (const run of runs) run.kind = this.classify(run, ref5k ? ref5k.seconds / 5 : null);
  }

  // ---------- consultas expostas como ferramentas ----------

  recentRuns(n: number, kind?: string | null) {
    const list = kind ? this.runs.filter((r) => r.kind === kind) : this.runs;
    return {
      total_encontrado: list.length,
      corridas: list.slice(0, Math.min(Math.max(n, 1), 30)).map((r) => {
        const a = r.activity;
        const stopped = a.elapsed_time - a.moving_time;
        return {
          data: isoDay(r.date),
          dia_semana: WEEKDAYS[r.date.getDay()],
          hora: a.start_date_local.slice(11, 16),
          quando: this.when(r),
          classificacao: r.kind,
          km: round(a.distance / 1000, 2),
          tempo_movimento: clock(a.moving_time),
          pace_medio: clock(paceOf(a.moving_time, a.distance)),
          subida_m: Math.round(a.total_elevation_gain),
          tempo_parado: stopped > 60 ? clock(stopped) : undefined,
          pace_por_km: r.splits.length
            ? r.splits.map((s) => clock(paceOf(s.moving_time, s.distance)))
            : undefined,
          recordes_pessoais: r.efforts.filter((e) => e.pr_rank === 1).map((e) => e.name),
        };
      }),
    };
  }

  bestEffort(name: string, periodDays?: number | null) {
    if (!EFFORT_DISTANCES[name]) return { erro: `Distância desconhecida: ${name}` };
    const history = this.runs
      .filter((r) => !periodDays || r.daysAgo < periodDays)
      .map((r) => ({ r, e: r.efforts.find((x) => x.name === name) }))
      .filter((x): x is { r: Run; e: Effort } => !!x.e);
    if (!history.length) {
      return { distancia: name, encontrado: false, observacao: 'Sem marcas para essa distância no período' };
    }
    const best = history.reduce((b, x) => (x.e.elapsed_time < b.e.elapsed_time ? x : b));
    return {
      distancia: name,
      encontrado: true,
      periodo: periodDays ? `últimos ${periodDays} dias` : 'todo o histórico',
      melhor_tempo: clock(best.e.elapsed_time),
      ritmo_por_km: clock(best.e.elapsed_time / (EFFORT_DISTANCES[name] / 1000)),
      data: isoDay(best.r.date),
      ultimas_marcas: history.slice(0, 6).map((x) => `${isoDay(x.r.date)}: ${clock(x.e.elapsed_time)}`),
    };
  }

  weeklyLoad(weeks = 8) {
    const km = (list: Run[]) => round(list.reduce((s, r) => s + r.activity.distance, 0) / 1000);
    const km7 = km(this.within(0, 7));
    const km28 = km(this.within(0, 28));
    const chronic = km28 / 4;
    const monday = this.startOfWeek(this.now);
    const steady = (from: number, to: number) => {
      const list = this.within(from, to).filter((r) => r.activity.distance >= 3000);
      const meters = list.reduce((s, r) => s + r.activity.distance, 0);
      return meters ? clock(paceOf(list.reduce((s, r) => s + r.activity.moving_time, 0), meters)) : null;
    };
    return {
      hoje: `${isoDay(this.now)} (${WEEKDAYS[this.now.getDay()]})`,
      km_ultimos_7_dias: km7,
      km_7_dias_anteriores: km(this.within(7, 14)),
      km_ultimos_28_dias: km28,
      media_semanal_28_dias_km: round(chronic),
      razao_carga_aguda_cronica: chronic > 0 ? round(km7 / chronic, 2) : null,
      interpretacao_razao: 'perto de 1 = carga parecida com o habitual; acima de ~1,5 = bem acima do habitual; abaixo de ~0,8 = abaixo do habitual',
      pace_medio_corridas_3km_ou_mais: {
        ultimos_14_dias: steady(0, 14),
        de_14_a_28_dias_atras: steady(14, 28),
      },
      perfil: chronic < 25
        ? 'iniciante/base (< 25 km/semana): 3 a 4 corridas por semana, dias de descanso, longão crescendo ~1 km por semana (Higdon)'
        : chronic < 60
          ? 'intermediário (25 a 60 km/semana)'
          : 'avançado (60+ km/semana)',
      distribuicao_intensidade_28_dias: this.intensityDistribution(),
      progressao: this.progression(),
      semanas: Array.from({ length: Math.min(Math.max(weeks, 1), 26) }, (_, i) => {
        const start = new Date(monday);
        start.setDate(start.getDate() - i * 7);
        const end = new Date(start);
        end.setDate(end.getDate() + 7);
        const list = this.runs.filter((r) => r.date >= start && r.date < end);
        return {
          semana_iniciando: isoDay(start),
          corridas: list.length,
          km: km(list),
          ...(i === 0 ? { observacao: 'semana atual, em andamento' } : {}),
        };
      }),
    };
  }

  readiness() {
    const last = this.runs[0];
    const lastHard = this.runs.find((r) => r.kind === 'intenso' || r.kind === 'intervalado');
    const lastLong = this.runs.find((r) => r.kind === 'longo');
    const acwr = this.acwr();
    const motivos: string[] = [];
    let score = 0;
    const flag = (points: number, reason: string) => {
      score += points;
      motivos.push(reason);
    };
    const avgRun = this.avgRunKm();
    const lightLoad = acwr !== null && acwr <= 1;
    if (lastHard && lastHard.daysAgo === 0) {
      flag(3, `treino forte hoje (${isoDay(lastHard.date)})`);
    } else if (lastHard && lastHard.daysAgo === 1) {
      const smallSession = lastHard.activity.distance / 1000 <= avgRun * 1.1;
      if (lightLoad && smallSession) {
        flag(1, `treino forte ontem (${isoDay(lastHard.date)}), mas curto (${round(lastHard.activity.distance / 1000, 1)} km) e com carga baixa; evite outro tiro hoje, volume leve está liberado`);
      } else {
        flag(1, `treino forte ontem (${isoDay(lastHard.date)}); hoje prefira não repetir tiro, mas rodagem ou longão leve cabem`);
      }
    }
    if (lastLong && lastLong !== lastHard && lastLong.daysAgo === 0) {
      flag(3, `longão hoje (${isoDay(lastLong.date)})`);
    } else if (lastLong && lastLong !== lastHard && lastLong.daysAgo === 1) {
      flag(1, `longão ontem (${isoDay(lastLong.date)}); recuperação de um dia costuma bastar`);
    }
    if (acwr !== null && acwr > 1.5) flag(2, `razão de carga ${acwr} bem acima do habitual`);
    else if (acwr !== null && acwr > 1.3) flag(1, `razão de carga ${acwr} acima de 1,3`);
    const todayKm = this.runs.filter((r) => r.daysAgo === 0).reduce((s, r) => s + r.activity.distance, 0) / 1000;
    if (todayKm >= 3) flag(3, `já correu ${round(todayKm, 1)} km hoje`);
    if ([1, 2, 3].every((d) => this.runs.some((r) => r.daysAgo === d))) flag(1, 'correu nos últimos 3 dias seguidos');

    const nivel: ReadinessLevel = score >= 3 ? 'cansado' : score >= 1 ? 'moderado' : 'livre';
    return {
      nivel,
      cansado: nivel === 'cansado',
      pronto_para_treino_forte: nivel === 'livre' || (nivel === 'moderado' && (!lastHard || lastHard.daysAgo >= 2)),
      motivos,
      dose_do_dia: DOSE[nivel],
      carga: this.loadReading(acwr),
      treino_indicado_hoje: nivel === 'cansado'
        ? 'rodagem leve; se o atleta pedir tiro ou longão, faça uma versão um pouco mais curta'
        : nivel === 'moderado'
          ? 'qualquer tipo, sem empilhar dois treinos fortes; longão repetindo a última distância ou subindo até ~1 km'
          : 'qualquer treino; bom dia para tiro ou longão',
      ja_correu_hoje: last?.daysAgo === 0,
      ultima_corrida: last ? this.describe(last) : null,
      ultimo_treino_forte: lastHard ? this.describe(lastHard) : null,
      dias_desde_ultimo_treino_forte: lastHard ? lastHard.daysAgo : null,
      ultimo_longao: lastLong ? this.describe(lastLong) : null,
      dias_desde_ultimo_longao: lastLong ? lastLong.daysAgo : null,
      razao_carga_aguda_cronica: acwr,
      criterio_classificacao: this.classificationCriteria(),
    };
  }

  targetPace(kind: TargetKind, applyFatigue?: boolean | null) {
    const target = TARGETS[kind];
    const ref = this.vdot();
    if (!ref) return { treino: kind, erro: 'Sem melhores tempos suficientes para calcular o ritmo' };
    const level: ReadinessLevel = applyFatigue === true ? 'cansado' : applyFatigue === false ? 'livre' : this.readiness().nivel;
    const factor = PACE_SLOWDOWN[level];
    const [lo, hi] = target.range ?? ZONES[target.zone].range;
    const fast = paceAtVdot(ref.vdot, hi) * factor;
    const slow = paceAtVdot(ref.vdot, lo) * factor;
    return {
      treino: kind,
      zona_daniels: ZONES[target.zone].nome,
      ritmo_min_km: { mais_rapido: clock(fast), mais_lento: clock(slow) },
      ...(target.repDistance
        ? {
            tempo_por_repeticao: {
              distancia_m: target.repDistance,
              mais_rapido: clock((fast * target.repDistance) / 1000),
              mais_lento: clock((slow * target.repDistance) / 1000),
            },
          }
        : {}),
      base: `VDOT ${round(ref.vdot)} (${ref.source})`,
      ajuste_cansaco: factor > 1 ? `faixa ${Math.round((factor - 1) * 100)}% mais lenta pelo nível "${level}" de hoje` : null,
    };
  }

  /** VDOT do atleta: o maior entre os melhores esforços de 1 milha a meia maratona (90 dias, senão todo o histórico). */
  vdot(): { vdot: number; source: string } | null {
    const pick = (days?: number) => {
      let best: { vdot: number; source: string } | null = null;
      for (const r of this.runs) {
        if (days && r.daysAgo >= days) continue;
        for (const e of r.efforts) {
          if (!VDOT_EFFORTS.includes(e.name)) continue;
          const v = vdotOf(EFFORT_DISTANCES[e.name], e.elapsed_time);
          if (!best || v > best.vdot) best = { vdot: v, source: `melhor ${e.name} em ${isoDay(r.date)}: ${clock(e.elapsed_time)}` };
        }
      }
      return best;
    };
    return pick(REFERENCE_WINDOW_DAYS) ?? pick();
  }

  /** Todas as zonas de ritmo de Daniels para o VDOT atual, já ajustadas pelo nível do dia. */
  paceZones() {
    const ref = this.vdot();
    if (!ref) return { erro: 'Sem melhores tempos de 1 milha ou mais para calcular o VDOT' };
    const factor = PACE_SLOWDOWN[this.readiness().nivel];
    const fmt = (frac: number) => clock(paceAtVdot(ref.vdot, frac) * factor);
    return {
      vdot: round(ref.vdot),
      base: ref.source,
      observacao: 'os melhores esforços do Strava incluem tempo parado, então o VDOT tende a ser conservador',
      zonas: (Object.keys(ZONES) as DanielsZone[]).map((z) => ({
        zona: ZONES[z].nome,
        ritmo_min_km: `${fmt(ZONES[z].range[1])} a ${fmt(ZONES[z].range[0])}`,
        uso: {
          E: 'rodagens, longões, aquecimento e recuperação; a maior parte do volume',
          M: 'blocos contínuos em ritmo de maratona, dentro de longões para quem treina maratona',
          T: 'tempo run de 20 min ou cruise intervals de 1 a 2 km com 1 min de pausa',
          I: 'tiros de 3 a 5 min (800 m a 1.200 m), recuperação de tempo igual ou menor, trotando',
          R: 'tiros curtos de 200 a 400 m, recuperação completa (2 a 3 vezes o tempo do tiro)',
        }[z],
      })),
    };
  }

  /** Teto da parte principal por zona (Daniels: R até 5% do volume semanal, I até 8%, T até 10%), dosado pelo nível. */
  private zoneCaps(weekly: number, nivel: ReadinessLevel, min: number) {
    const dose = { livre: 1, moderado: 0.9, cansado: 0.75 }[nivel];
    const cap = (pct: number, floor: number) => round(Math.max(min, Math.max(floor, pct * weekly) * dose), 2);
    return { R: cap(0.05, 2), I: cap(0.08, 2.4), T: cap(0.1, 4) };
  }

  limits(type: 'tiro' | 'rodagem' | 'longao') {
    const weekly = this.chronicWeeklyKm();
    const avg = this.avgRunKm();
    const longest = this.longestRecentKm();
    const nivel = this.readiness().nivel;
    const tired = nivel === 'cansado';
    if (!avg) return { tipo: type, erro: 'Sem corridas nas últimas 4 semanas para calcular limites' };

    if (type === 'tiro') {
      const min = Math.max(1, 0.06 * weekly);
      const caps = this.zoneCaps(weekly, nivel, min);
      const max = Math.max(caps.R, caps.I, caps.T);
      const warm = { livre: [1.5, 2.5], moderado: [1.5, 2], cansado: [1.5, 2] }[nivel];
      const cool = { livre: [1, 1.5], moderado: [1, 1.5], cansado: [1, 1.5] }[nivel];
      return {
        tipo: type,
        nivel,
        parte_principal_km: { minimo: round(min, 2), maximo: round(max, 2) },
        teto_por_zona_km: {
          repeticao_R_200_a_400m: caps.R,
          intervalado_I_800m_a_1200m: caps.I,
          limiar_T_1km_ou_mais: caps.T,
        },
        aquecimento_km: { minimo: warm[0], maximo: warm[1] },
        desaquecimento_km: { minimo: cool[0], maximo: cool[1] },
        sessao_total_km_maximo: round(max + warm[1] + cool[1], 1),
        observacao: 'parte principal = soma das distâncias dos tiros, respeitando o teto da zona usada (Daniels); sessão total = aquecimento + tiros + desaquecimento. Tiro é treino de qualidade, não de volume.',
        reduzido_por_cansaco: tired,
      };
    }
    if (type === 'rodagem') {
      const acwr = this.acwr();
      const lowLoad = acwr !== null && acwr <= 1;
      const [minF, maxF] = {
        livre: lowLoad ? [0.95, 1.35] : [0.85, 1.25],
        moderado: lowLoad ? [0.85, 1.2] : [0.8, 1.1],
        cansado: [0.7, 1],
      }[nivel];
      const min = Math.max(2, minF * avg);
      let max = avg * maxF;
      if (longest) max = Math.min(max, longest);
      return {
        tipo: type,
        nivel,
        distancia_km: { minimo: round(min, 2), maximo: round(Math.max(max, min + 0.5), 2) },
        media_por_corrida_km: round(avg, 2),
        carga_baixa: lowLoad,
        reduzido_por_cansaco: tired,
      };
    }
    const base = longest ?? avg * 1.5;
    const [minF, maxF] = { livre: [0.9, 1.2], moderado: [0.85, 1.05], cansado: [0.75, 0.95] }[nivel];
    const max = Math.min(base * maxF, base + 2.5);
    const min = Math.min(Math.max(base * minF, avg * 1.2), max);
    return {
      tipo: type,
      nivel,
      versao: { livre: 'longão normal (pode progredir 1 a 2 km sobre o maior recente)', moderado: 'longão moderado (repetir a distância ou subir pouco)', cansado: 'longão um pouco mais curto, ainda em distância de longão' }[nivel],
      distancia_km: { minimo: round(min, 2), maximo: round(max, 2) },
      maior_corrida_28_dias_km: longest,
      aviso: weekly >= 30 && max > weekly * 0.35
        ? `o longão passa de 35% do volume semanal médio (${round(weekly)} km); mencione esse risco`
        : longest && max > longest + 2
          ? `o longão de hoje pode passar cerca de 2 km do maior recente (${longest} km); isso cabe se o nível estiver livre e o objetivo pedir mais distância`
          : undefined,
      reduzido_por_cansaco: tired,
    };
  }

  // ---------- validação do plano ----------

  validatePlan(plan: WorkoutPlan, requested: string): PlanValidation {
    const problemas: string[] = [];
    const avisos: string[] = [];
    const requestedPlanType = requested === 'rodagem' || requested === 'longao' || requested === 'tiro'
      ? requested
      : null;

    if (requestedPlanType && plan.tipo !== requestedPlanType) {
      problemas.push(`o atleta pediu "${requestedPlanType}", mas o plano é "${plan.tipo}"`);
    }
    if (plan.tipo === 'descanso') {
      if (requested !== 'sugestao') problemas.push('descanso só pode ser registrado em uma sugestão do dia');
      if (plan.blocos.length) problemas.push('um plano de descanso não deve ter blocos');
      return this.result(problemas, avisos, 'descanso');
    }
    if (!plan.blocos.length) problemas.push('o plano precisa de pelo menos um bloco');
    for (const [label, km] of [['aquecimento_km', plan.aquecimento_km], ['desaquecimento_km', plan.desaquecimento_km]] as const) {
      if (km < 0 || km > 5) problemas.push(`${label} fora do razoável (${km} km)`);
    }

    const blocks = plan.blocos.map((b, i) => ({ ...b, i: i + 1, pace: parsePace(b.ritmo_alvo) }));
    for (const b of blocks) {
      if (b.pace === null) problemas.push(`bloco ${b.i}: ritmo_alvo "${b.ritmo_alvo}" deve estar no formato m:ss por km`);
      if (!Number.isInteger(b.repeticoes) || b.repeticoes < 1 || b.repeticoes > 30) {
        problemas.push(`bloco ${b.i}: repeticoes deve ser um inteiro entre 1 e 30`);
      }
      if (b.distancia_m > 0 && b.distancia_m <= 50) {
        problemas.push(
          `bloco ${b.i}: distancia_m=${b.distancia_m} parece estar em km; distancia_m é em METROS (${b.distancia_m} km = ${round(b.distancia_m * 1000, 0)})`,
        );
      } else if (b.distancia_m < 100 || b.distancia_m > 42195) {
        problemas.push(`bloco ${b.i}: distancia_m=${b.distancia_m} fora do razoável (use metros, entre 100 e 42195)`);
      }
    }
    const mainKm = blocks.reduce((s, b) => s + (b.repeticoes * b.distancia_m) / 1000, 0);
    const totalKm = mainKm + plan.aquecimento_km + plan.desaquecimento_km;

    const rangeOf = (kind: TargetKind) => {
      const target = this.targetPace(kind);
      if (!('ritmo_min_km' in target) || !target.ritmo_min_km) return null;
      return {
        kind,
        zone: TARGETS[kind].zone,
        fast: parsePace(target.ritmo_min_km.mais_rapido)!,
        slow: parsePace(target.ritmo_min_km.mais_lento)!,
        text: `${ZONES[TARGETS[kind].zone].nome} ${target.ritmo_min_km.mais_rapido} a ${target.ritmo_min_km.mais_lento}/km`,
      };
    };
    /** Aceita o bloco se o ritmo cair em alguma das zonas possíveis; retorna a zona usada. */
    const checkPace = (b: (typeof blocks)[number], kinds: TargetKind[], what: string): DanielsZone | null => {
      if (b.pace === null) return null;
      const ranges = kinds.map(rangeOf).filter((r): r is NonNullable<typeof r> => r !== null);
      if (!ranges.length) return null;
      const hit = ranges.find((r) => b.pace! >= r.fast * PACE_TOLERANCE_FAST && b.pace! <= r.slow * PACE_TOLERANCE_SLOW);
      if (hit) return hit.zone;
      const faster = b.pace < Math.min(...ranges.map((r) => r.fast));
      problemas.push(
        `bloco ${b.i}: ${b.ritmo_alvo}/km é ${faster ? 'rápido' : 'lento'} demais para ${what}; faixa calculada ${ranges.map((r) => r.text).join(' ou ')}`,
      );
      return null;
    };

    if (plan.tipo === 'tiro') {
      const lim = this.limits('tiro');
      if ('parte_principal_km' in lim && lim.parte_principal_km) {
        const { minimo } = lim.parte_principal_km;
        if (mainKm < minimo * 0.9) {
          problemas.push(`soma dos tiros ${round(mainKm, 2)} km abaixo do mínimo de ${minimo} km`);
        }
        if (plan.aquecimento_km > lim.aquecimento_km.maximo * 1.1) {
          problemas.push(`aquecimento de ${plan.aquecimento_km} km acima do máximo de ${lim.aquecimento_km.maximo} km para tiro`);
        }
        if (plan.desaquecimento_km > lim.desaquecimento_km.maximo * 1.1) {
          problemas.push(`desaquecimento de ${plan.desaquecimento_km} km acima do máximo de ${lim.desaquecimento_km.maximo} km para tiro`);
        }
        if (totalKm > lim.sessao_total_km_maximo) {
          problemas.push(`sessão total ${round(totalKm, 2)} km acima do máximo de ${lim.sessao_total_km_maximo} km`);
        }
      }
      const perZone: Partial<Record<DanielsZone, number>> = {};
      for (const b of blocks) {
        const kinds: TargetKind[] = b.distancia_m <= 300 ? ['tiro_200m']
          : b.distancia_m <= 600 ? ['tiro_400m', 'tiro_800m']
          : b.distancia_m <= 1200 ? ['tiro_1km', 'limiar']
          : ['limiar'];
        const zone = checkPace(b, kinds, `tiro de ${b.distancia_m} m`);
        if (zone) perZone[zone] = (perZone[zone] ?? 0) + (b.repeticoes * b.distancia_m) / 1000;
        if (!b.recuperacao.trim()) problemas.push(`bloco ${b.i}: informe a recuperação entre os tiros`);
      }
      if ('teto_por_zona_km' in lim && lim.teto_por_zona_km) {
        const caps: Record<string, number> = {
          R: lim.teto_por_zona_km.repeticao_R_200_a_400m,
          I: lim.teto_por_zona_km.intervalado_I_800m_a_1200m,
          T: lim.teto_por_zona_km.limiar_T_1km_ou_mais,
        };
        for (const [zone, km] of Object.entries(perZone)) {
          if (km > caps[zone] * 1.05) {
            problemas.push(`volume na zona ${ZONES[zone as DanielsZone].nome} de ${round(km, 2)} km acima do teto de ${caps[zone]} km para hoje`);
          }
        }
      }
    } else {
      const lim = this.limits(plan.tipo);
      const kind: TargetKind = plan.tipo === 'rodagem' ? 'rodagem_leve' : 'longao';
      if ('distancia_km' in lim && lim.distancia_km) {
        const { minimo, maximo } = lim.distancia_km;
        if (totalKm > maximo * 1.05) problemas.push(`distância total ${round(totalKm, 2)} km acima do máximo de ${maximo} km`);
        else if (totalKm < minimo * 0.9) problemas.push(`distância total ${round(totalKm, 2)} km abaixo do mínimo de ${minimo} km`);
      }
      if ('aviso' in lim && lim.aviso) avisos.push(lim.aviso);
      for (const b of blocks) checkPace(b, [kind], plan.tipo === 'rodagem' ? 'rodagem leve' : 'longão');
    }

    const summary = blocks
      .map((b) => (b.repeticoes > 1 ? `${b.repeticoes}x${b.distancia_m} m @ ${b.ritmo_alvo}/km` : `${round(b.distancia_m / 1000, 2)} km @ ${b.ritmo_alvo}/km`))
      .join(' + ');
    return this.result(problemas, avisos, `${plan.tipo}: ${summary}; total ${round(totalKm, 2)} km`);
  }

  /**
   * Plano de segurança montado só com os ritmos-alvo e limites calculados, usado quando o modelo
   * esgota as tentativas. Retorna null se faltarem dados ou se o plano não passar na validação.
   */
  fallbackPlan(tipo: WorkoutPlan['tipo'], requested: string): WorkoutPlan | null {
    const midPace = (kind: TargetKind) => {
      const t = this.targetPace(kind);
      if (!('ritmo_min_km' in t) || !t.ritmo_min_km) return null;
      return clock((parsePace(t.ritmo_min_km.mais_rapido)! + parsePace(t.ritmo_min_km.mais_lento)!) / 2);
    };
    let plan: WorkoutPlan | null = null;

    if (tipo === 'descanso') {
      plan = { tipo, aquecimento_km: 0, desaquecimento_km: 0, blocos: [] };
    } else if (tipo === 'tiro') {
      const lim = this.limits('tiro');
      if (!('parte_principal_km' in lim) || !lim.parte_principal_km) return null;
      const { minimo } = lim.parte_principal_km;
      const options: { meters: number; kind: TargetKind; cap: number; rec: string }[] = [
        { meters: 400, kind: 'tiro_400m', cap: lim.teto_por_zona_km.repeticao_R_200_a_400m, rec: '2 min caminhando ou trotando' },
        { meters: 200, kind: 'tiro_200m', cap: lim.teto_por_zona_km.repeticao_R_200_a_400m, rec: '1 min 30 s caminhando ou trotando' },
        { meters: 800, kind: 'tiro_800m', cap: lim.teto_por_zona_km.intervalado_I_800m_a_1200m, rec: '3 min trotando' },
        { meters: 1000, kind: 'tiro_1km', cap: lim.teto_por_zona_km.intervalado_I_800m_a_1200m, rec: '3 min trotando' },
        { meters: 1000, kind: 'limiar', cap: lim.teto_por_zona_km.limiar_T_1km_ou_mais, rec: '1 min parado ou trotando' },
      ];
      for (const o of options) {
        const pace = midPace(o.kind);
        const mid = (minimo + o.cap) / 2;
        const reps = Array.from({ length: 19 }, (_, i) => i + 2)
          .filter((n) => (n * o.meters) / 1000 >= minimo && (n * o.meters) / 1000 <= o.cap)
          .sort((a, b) => Math.abs((a * o.meters) / 1000 - mid) - Math.abs((b * o.meters) / 1000 - mid))[0];
        if (!pace || !reps) continue;
        const candidate: WorkoutPlan = {
          tipo,
          aquecimento_km: lim.aquecimento_km.minimo,
          desaquecimento_km: lim.desaquecimento_km.minimo,
          blocos: [{ repeticoes: reps, distancia_m: o.meters, ritmo_alvo: pace, recuperacao: o.rec }],
        };
        if (this.validatePlan(candidate, requested).aprovado) return candidate;
      }
      return null;
    } else {
      const lim = this.limits(tipo);
      const pace = midPace(tipo === 'rodagem' ? 'rodagem_leve' : 'longao');
      if (!pace || !('distancia_km' in lim) || !lim.distancia_km) return null;
      const km = (lim.distancia_km.minimo + lim.distancia_km.maximo) / 2;
      plan = {
        tipo,
        aquecimento_km: 0,
        desaquecimento_km: 0,
        blocos: [{ repeticoes: 1, distancia_m: Math.round(km * 10) * 100, ritmo_alvo: pace, recuperacao: '' }],
      };
    }
    return this.validatePlan(plan, requested).aprovado ? plan : null;
  }

  // ---------- projeção do objetivo ----------

  /**
   * Estima o tempo atual na distância do objetivo (melhor desempenho equivalente dos últimos 28 dias,
   * convertido pela fórmula de Riegel), mede a tendência semanal e projeta quando a meta será atingida.
   */
  goalProjection(weeks = 16) {
    if (!this.goalText) {
      return { status: 'sem_objetivo', resumo: 'O atleta ainda não definiu um objetivo.' };
    }
    const goal = parseGoal(this.goalText, this.now);
    if ('erro' in goal) {
      return { status: 'objetivo_nao_entendido', objetivo: { texto: this.goalText }, resumo: goal.erro };
    }
    const D = goal.distancia_m;
    const target = goal.tempo_s;
    const perKm = (s: number) => clock(s / (D / 1000));
    const br = (iso: string) => iso.split('-').reverse().join('/');
    const pct = (n: number) => String(round(n, 2)).replace('.', ',');
    const kmTxt = (n: number) => String(round(n, 2)).replace('.', ',');
    const objetivo = {
      texto: this.goalText,
      distancia_km: round(D / 1000, 2),
      tempo_alvo: clock(target),
      tempo_alvo_s: target,
      ritmo_alvo: perKm(target),
      prazo: goal.prazo ? isoDay(goal.prazo) : null,
    };

    const minSource = Math.max(1000, Math.min(D * 0.4, 5000));
    const weekly = this.chronicWeeklyKm();
    const baseExponent = weekly < 25 ? 1.08 : weekly < 50 ? 1.07 : RIEGEL_EXPONENT;
    /** Sem treinos perto da distância da meta, a extrapolação fica mais conservadora. */
    const exponentFor = (longestM: number) =>
      baseExponent + (longestM > 0 && longestM < D ? ENDURANCE_PENALTY * Math.log2(D / longestM) : 0);
    const longestBefore = (point: number) =>
      Math.max(0, ...this.runs
        .filter((r) => r.date.getTime() <= point && r.date.getTime() > point - ENDURANCE_WINDOW_DAYS * DAY_MS)
        .map((r) => r.activity.distance));
    const estimate = (list: Run[], longestM: number) => {
      const exponent = exponentFor(longestM);
      let best: { s: number; base: string } | null = null;
      for (const r of list) {
        const sources: { t: number; d: number; label: string }[] = [];
        if (r.activity.distance >= minSource) {
          sources.push({
            t: r.activity.moving_time,
            d: r.activity.distance,
            label: `corrida de ${kmTxt(r.activity.distance / 1000)} km em ${clock(r.activity.moving_time)}`,
          });
        }
        for (const e of r.efforts) {
          const d = EFFORT_DISTANCES[e.name];
          if (d && d >= minSource) sources.push({ t: e.elapsed_time, d, label: `melhor ${e.name} em ${clock(e.elapsed_time)}` });
        }
        for (const src of sources) {
          const s = src.t * Math.pow(D / src.d, exponent);
          if (!best || s < best.s) best = { s, base: `${src.label} em ${br(isoDay(r.date))}` };
        }
      }
      return best;
    };

    const weekStart = this.startOfWeek(this.now);
    const nowMs = this.now.getTime();
    const serie = Array.from({ length: weeks }, (_, i) => {
      const k = weeks - 1 - i;
      const start = new Date(weekStart);
      start.setDate(start.getDate() - k * 7);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      const point = k === 0 ? this.now : end;
      const from = point.getTime() - PROJECTION_WINDOW_DAYS * DAY_MS;
      const est = estimate(
        this.runs.filter((r) => r.date.getTime() >= from && r.date.getTime() < point.getTime() + 1),
        longestBefore(point.getTime()),
      );
      return { data: isoDay(point), semanas: (point.getTime() - nowMs) / (7 * DAY_MS), tempo_s: est ? Math.round(est.s) : null };
    });

    const longestNow = longestBefore(nowMs);
    const exponent = exponentFor(longestNow);
    const current = estimate(this.within(0, PROJECTION_WINDOW_DAYS), longestNow);
    if (!current) {
      return {
        status: 'sem_dados',
        objetivo,
        serie,
        resumo: `Sem corridas de ${kmTxt(minSource / 1000)} km ou mais nos últimos ${PROJECTION_WINDOW_DAYS} dias para estimar o tempo atual.`,
      };
    }

    const pts = serie.filter((p): p is typeof p & { tempo_s: number } => p.tempo_s !== null && p.semanas >= -TREND_WEEKS);
    let rate = 0;
    let r2 = 0;
    let sigma = 0.02;
    if (pts.length >= 4) {
      const xs = pts.map((p) => p.semanas);
      const ys = pts.map((p) => Math.log(p.tempo_s));
      const mx = xs.reduce((s, v) => s + v, 0) / xs.length;
      const my = ys.reduce((s, v) => s + v, 0) / ys.length;
      const sxy = xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0);
      const sxx = xs.reduce((s, x) => s + (x - mx) ** 2, 0);
      const syy = ys.reduce((s, y) => s + (y - my) ** 2, 0);
      const slope = sxx ? sxy / sxx : 0;
      rate = 1 - Math.exp(slope);
      r2 = sxx && syy ? (sxy * sxy) / (sxx * syy) : 0;
      const residual = ys.reduce((s, y, i) => s + (y - (my + slope * (xs[i] - mx))) ** 2, 0);
      sigma = Math.max(Math.sqrt(residual / Math.max(ys.length - 2, 1)), 0.01);
    }
    const improving = rate > 0.001;
    const limited = rate > MAX_WEEKLY_GAIN;
    const r = Math.min(Math.max(rate, 0), MAX_WEEKLY_GAIN);
    const confianca = pts.length >= 8 && r2 >= 0.5 ? 'alta' : pts.length >= 5 && r2 >= 0.25 ? 'média' : 'baixa';
    const now = current.s;
    const at = (w: number) => now * Math.pow(1 - r, w);

    const longRunTarget = D * 0.9;
    const resistencia = {
      maior_corrida_recente_km: round(longestNow / 1000, 2),
      percentual_da_meta: Math.round((longestNow / D) * 100),
      semanas_para_longao_de_90pct: longestNow > 0 && longestNow < longRunTarget
        ? Math.ceil(Math.log(longRunTarget / longestNow) / Math.log(1.1))
        : 0,
    };
    const enduranceWeeks = resistencia.semanas_para_longao_de_90pct;

    const fastEnough = now <= target;
    const reached = fastEnough && enduranceWeeks === 0;
    const paceWeeks = fastEnough ? 0 : improving ? Math.log(target / now) / Math.log(1 - r) : null;
    /** A meta só é alcançável quando o ritmo chega lá e o longão já cobre quase toda a distância. */
    const weeksToGoal = paceWeeks === null ? null : Math.max(paceWeeks, enduranceWeeks);
    const enduranceLimits = weeksToGoal !== null && enduranceWeeks > (paceWeeks ?? 0);
    const addWeeks = (w: number) => isoDay(new Date(nowMs + w * 7 * DAY_MS));
    const weeksToDeadline = goal.prazo ? (goal.prazo.getTime() - this.today.getTime()) / (7 * DAY_MS) : null;
    const prazo = goal.prazo && weeksToDeadline !== null
      ? {
          data: isoDay(goal.prazo),
          semanas: round(weeksToDeadline, 1),
          tempo_previsto_no_prazo: clock(at(Math.max(weeksToDeadline, 0))),
          tempo_previsto_no_prazo_s: Math.round(at(Math.max(weeksToDeadline, 0))),
          no_prazo: reached || (at(Math.max(weeksToDeadline, 0)) <= target && enduranceWeeks <= weeksToDeadline),
          melhora_necessaria_pct_semana: !fastEnough && weeksToDeadline > 0
            ? round((1 - Math.pow(target / now, 1 / weeksToDeadline)) * 100, 2)
            : null,
        }
      : null;

    const horizon = Math.min(Math.max(Math.ceil(Math.max(weeksToGoal ?? 0, weeksToDeadline ?? 0)) + 2, 8), 60);
    const projecao = Array.from({ length: horizon + 1 }, (_, w) => {
      const spread = sigma * Math.sqrt(1 + w / 2);
      return {
        data: addWeeks(w),
        semanas: w,
        tempo_s: Math.round(at(w)),
        faixa: [Math.round(at(w) * Math.exp(-spread)), Math.round(at(w) * Math.exp(spread))],
      };
    });
    const scenarioWeeks = !fastEnough && !improving
      ? Math.max(Math.log(target / now) / Math.log(1 - SCENARIO_WEEKLY_GAIN), enduranceWeeks)
      : null;
    const cenario = scenarioWeeks !== null
      ? {
          melhora_pct_semana: SCENARIO_WEEKLY_GAIN * 100,
          semanas: round(scenarioWeeks, 1),
          data: addWeeks(scenarioWeeks),
          observacao: 'sem tendência medida; cenário com melhora moderada e treino consistente',
        }
      : null;

    const status = reached ? 'alcancado'
      : prazo && !prazo.no_prazo ? 'fora_do_prazo'
      : !improving ? 'sem_tendencia'
      : weeksToGoal !== null && weeksToGoal > 104 ? 'distante'
      : 'no_caminho';
    const gap = Math.round(now - target);
    const trendTxt = improving
      ? `melhora de ${pct(rate * 100)}% por semana nas últimas ${TREND_WEEKS} semanas${limited ? ` (a projeção usa no máximo ${MAX_WEEKLY_GAIN * 100}%/semana, o ganho considerado realista)` : ''}`
      : 'sem tendência de melhora nas últimas semanas';
    const resumo = [
      `Estimativa atual para ${kmTxt(D / 1000)} km: ${clock(now)} (${perKm(now)}/km), a partir de ${current.base}.`,
      fastEnough
        ? `Isso já está dentro da meta de ${clock(target)}.`
        : `Faltam ${clock(gap)} para a meta de ${clock(target)} (${perKm(target)}/km).`,
      `Tendência: ${trendTxt}; confiança ${confianca}.`,
      !reached && weeksToGoal !== null && weeksToGoal <= 104
        ? enduranceLimits
          ? `${paceWeeks ? `Pelo ritmo, a velocidade da meta viria em ~${Math.ceil(paceWeeks)} semana(s), mas` : 'A velocidade já está lá, mas'} o fator limitante é a resistência: a previsão realista é ${br(addWeeks(weeksToGoal))} (~${Math.ceil(weeksToGoal)} semanas).`
          : `Mantido esse ritmo de evolução, a meta seria atingida por volta de ${br(addWeeks(weeksToGoal))} (~${Math.ceil(weeksToGoal)} semanas).`
        : '',
      prazo && !reached
        ? prazo.no_prazo
          ? `No prazo (${br(prazo.data)}) a previsão é ${prazo.tempo_previsto_no_prazo}: dentro da meta.`
          : `No prazo (${br(prazo.data)}) a previsão é ${prazo.tempo_previsto_no_prazo}; para chegar lá seria preciso melhorar ${prazo.melhora_necessaria_pct_semana === null ? '-' : pct(prazo.melhora_necessaria_pct_semana)}% por semana${(prazo.melhora_necessaria_pct_semana ?? 0) > MAX_WEEKLY_GAIN * 100 ? ', acima do que é realista' : ''}.`
        : '',
      cenario
        ? `Ainda não há tendência de melhora medida; com uma melhora moderada de ${pct(SCENARIO_WEEKLY_GAIN * 100)}% por semana e treino consistente, a meta chegaria por volta de ${br(cenario.data)} (~${Math.ceil(cenario.semanas)} semanas).`
        : '',
      resistencia.semanas_para_longao_de_90pct
        ? `Seu maior treino nas últimas ${ENDURANCE_WINDOW_DAYS / 7} semanas foi de ${kmTxt(resistencia.maior_corrida_recente_km)} km (${resistencia.percentual_da_meta}% da distância da meta), e a estimativa já desconta isso; aumentando o longão cerca de 10% por semana, você chega a ${kmTxt(longRunTarget / 1000)} km em ~${resistencia.semanas_para_longao_de_90pct} semanas.`
        : '',
    ].filter(Boolean).join(' ');

    return {
      status,
      objetivo,
      atual: { tempo: clock(now), tempo_s: Math.round(now), ritmo: perKm(now), base: current.base },
      diferenca_s: gap,
      tendencia: {
        melhora_pct_semana: round(rate * 100, 2),
        usada_na_projecao_pct_semana: round(r * 100, 2),
        limitada: limited,
        r2: round(r2, 2),
        pontos: pts.length,
        confianca,
      },
      previsao: weeksToGoal !== null && weeksToGoal <= 104 ? { data: addWeeks(weeksToGoal), semanas: round(weeksToGoal, 1) } : null,
      prazo,
      cenario,
      resistencia,
      serie: serie.map(({ data, semanas, tempo_s }) => ({ data, semanas: round(semanas, 2), tempo_s })),
      projecao,
      metodo: `melhor desempenho equivalente em janelas de ${PROJECTION_WINDOW_DAYS} dias (fórmula de Riegel com expoente ${round(exponent, 3)}: ${baseExponent} pelo volume de ${round(weekly)} km/semana, mais um ajuste pelo maior treino recente; fontes a partir de ${round(minSource / 1000, 1)} km); tendência por regressão log-linear, faixa = incerteza da tendência`,
      resumo,
    };
  }

  /** Visão geral usada para depuração em GET /coach/context. */
  snapshot() {
    return {
      prontidao: this.readiness(),
      carga: this.weeklyLoad(4),
      ritmos_alvo: TARGET_KINDS.map((k) => this.targetPace(k)),
      limites: (['tiro', 'rodagem', 'longao'] as const).map((t) => this.limits(t)),
      ultimas_corridas: this.recentRuns(7).corridas.map((c) => `${c.data} ${c.km} km ${c.pace_medio}/km ${c.classificacao}`),
    };
  }

  // ---------- auxiliares ----------

  private result(problemas: string[], avisos: string[], resumo: string): PlanValidation {
    return { aprovado: problemas.length === 0, problemas, avisos, resumo };
  }

  private within(from: number, to: number) {
    return this.runs.filter((r) => r.daysAgo >= from && r.daysAgo < to);
  }

  private when(r: Run) {
    return r.daysAgo === 0 ? 'hoje' : r.daysAgo === 1 ? 'ontem' : `há ${r.daysAgo} dias`;
  }

  private describe(r: Run) {
    return `${isoDay(r.date)} (${this.when(r)}), ${round(r.activity.distance / 1000, 2)} km a ${clock(paceOf(r.activity.moving_time, r.activity.distance))}/km, ${r.kind}`;
  }

  private startOfWeek(d: Date) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
    return day;
  }

  /** Carga recente vs. habitual: carga baixa libera volume leve; carga alta pede corte de volume. */
  private loadReading(acwr: number | null) {
    const leitura = acwr === null ? 'sem dados' : acwr < 0.8 ? 'baixa' : acwr <= 1 ? 'normal-baixa' : acwr <= 1.3 ? 'normal-alta' : 'alta';
    return {
      razao_aguda_cronica: acwr,
      km_ultimos_7_dias: round(this.within(0, 7).reduce((s, r) => s + r.activity.distance, 0) / 1000),
      media_semanal_km: round(this.chronicWeeklyKm()),
      leitura,
      orientacao: {
        'sem dados': 'sem histórico suficiente; use distâncias parecidas com as corridas recentes',
        baixa: 'carga abaixo do habitual: há espaço para volume; treinos leves devem ter pelo menos a distância média das corridas (ou mais)',
        'normal-baixa': 'carga um pouco abaixo do habitual: mantenha o volume normal; leve não significa curto',
        'normal-alta': 'carga um pouco acima do habitual: mantenha o volume da sessão dentro da faixa de "limites_treino"; se o nível for livre, uma progressão pequena do longão ainda cabe',
        alta: 'carga acima do habitual: fique no meio ou um pouco abaixo do meio da faixa de "limites_treino"; essa razão de carga já contou para o "nível" em prontidao, então não reduza o ritmo de novo só por causa da carga',
      }[leitura],
    };
  }

  /** 80/20 (Matt Fitzgerald): parcela do tempo em movimento em corridas leves vs moderadas/fortes. */
  private intensityDistribution() {
    const easy = new Set(['leve', 'longo', 'curto/solto']);
    const hard = new Set(['moderado', 'intenso', 'intervalado']);
    const list = this.within(0, 28);
    const sumTime = (set: Set<string>) => list.filter((r) => set.has(r.kind)).reduce((s, r) => s + r.activity.moving_time, 0);
    const e = sumTime(easy);
    const h = sumTime(hard);
    if (e + h === 0) return null;
    const hardPct = Math.round((h / (e + h)) * 100);
    return {
      leve_pct: 100 - hardPct,
      moderado_ou_forte_pct: hardPct,
      corridas: list.length,
      avaliacao: hardPct > 25
        ? 'acima do 80/20: excesso de intensidade; priorize treinos leves até equilibrar'
        : hardPct < 10
          ? 'quase tudo leve: há espaço para 1 a 2 treinos de qualidade por semana'
          : 'dentro do 80/20',
    };
  }

  /** Regras de progressão (Pete Pfitzinger): até ~10% de aumento semanal e semana de recuperação a cada 3 a 4 semanas. */
  private progression() {
    const monday = this.startOfWeek(this.now);
    const weekKm = (i: number) => {
      const start = new Date(monday);
      start.setDate(start.getDate() - i * 7);
      const end = new Date(start);
      end.setDate(end.getDate() + 7);
      return round(this.runs.filter((r) => r.date >= start && r.date < end).reduce((s, r) => s + r.activity.distance, 0) / 1000);
    };
    const [w1, w2, w3, w4] = [1, 2, 3, 4].map(weekKm);
    const growth = w2 > 0 ? Math.round(((w1 - w2) / w2) * 100) : null;
    const building = w1 > w2 && w2 > w3 && w3 > w4;
    return {
      ultimas_semanas_completas_km: [w1, w2, w3, w4],
      aumento_ultima_semana_pct: growth,
      volume_maximo_sugerido_semana_atual_km: round(Math.max(w1, w2) * (building ? 0.8 : 1.1)),
      semana_de_recuperacao_sugerida: building,
      regra: building
        ? '3 semanas seguidas de aumento: esta deve ser uma semana de recuperação (~20% menos volume), com sessões ainda perto da distância habitual'
        : growth !== null && growth > 10
          ? `a última semana subiu ${growth}%; nesta semana mantenha o volume semanal perto da anterior, sem encolher a sessão de hoje abaixo da distância habitual`
          : 'aumente no máximo ~10% por semana',
    };
  }

  private chronicWeeklyKm() {
    return this.within(0, 28).reduce((s, r) => s + r.activity.distance, 0) / 1000 / 4;
  }

  private acwr() {
    const chronic = this.chronicWeeklyKm();
    const acute = this.within(0, 7).reduce((s, r) => s + r.activity.distance, 0) / 1000;
    return chronic > 0 ? round(acute / chronic, 2) : null;
  }

  private avgRunKm() {
    const list = this.within(0, 28).filter((r) => r.activity.distance >= 1000);
    return list.length ? list.reduce((s, r) => s + r.activity.distance, 0) / list.length / 1000 : 0;
  }

  private longestRecentKm() {
    const list = this.within(0, 28);
    return list.length ? round(Math.max(...list.map((r) => r.activity.distance)) / 1000, 2) : null;
  }

  /**
   * Tempo de referência para uma distância: melhor marca dos últimos 90 dias, senão de todo o histórico,
   * senão estimado pela fórmula de Riegel a partir da marca mais próxima disponível.
   */
  private referenceTime(name: string): { seconds: number; source: string } | null {
    const pick = (days?: number) => {
      const times = this.runs
        .filter((r) => !days || r.daysAgo < days)
        .flatMap((r) => r.efforts.filter((e) => e.name === name).map((e) => ({ t: e.elapsed_time, d: r.date })));
      return times.length ? times.reduce((b, x) => (x.t < b.t ? x : b)) : null;
    };
    const exact = pick(REFERENCE_WINDOW_DAYS) ?? pick();
    if (exact) return { seconds: exact.t, source: `melhor ${name} em ${isoDay(exact.d)}: ${clock(exact.t)}` };

    const target = EFFORT_DISTANCES[name];
    const candidates = EFFORT_NAMES.filter((n) => n !== name)
      .map((n) => ({ n, best: this.bestTime(n) }))
      .filter((c): c is { n: string; best: number } => c.best !== null)
      .sort((a, b) => Math.abs(Math.log(EFFORT_DISTANCES[a.n] / target)) - Math.abs(Math.log(EFFORT_DISTANCES[b.n] / target)));
    if (!candidates.length) return null;
    const { n, best } = candidates[0];
    const seconds = best * Math.pow(target / EFFORT_DISTANCES[n], 1.06);
    return { seconds, source: `estimado de ${n} ${clock(best)} pela fórmula de Riegel` };
  }

  private bestTime(name: string): number | null {
    const times = this.runs.flatMap((r) => r.efforts.filter((e) => e.name === name).map((e) => e.elapsed_time));
    return times.length ? Math.min(...times) : null;
  }

  private classify(r: Run, refPace: number | null): string {
    const a = r.activity;
    const longThreshold = Math.max(this.avgRunKm() * 1.4, 8) * 1000;
    if (a.distance < 2000) return 'curto/solto';
    if (a.distance >= longThreshold) return 'longo';
    if (!refPace) return 'sem referência de ritmo';
    const ratio = paceOf(a.moving_time, a.distance) / refPace;
    if (ratio <= 1.06) return 'intenso';
    const paces = r.splits.map((s) => paceOf(s.moving_time, s.distance));
    if (paces.length >= 3) {
      const fastest = Math.min(...paces);
      if (fastest / refPace <= 1.03 && Math.max(...paces) - fastest >= 75) return 'intervalado';
    }
    if (ratio <= 1.15) return 'moderado';
    return 'leve';
  }

  private classificationCriteria() {
    const ref = this.referenceTime('5K');
    return `longo: a partir de ${round(Math.max(this.avgRunKm() * 1.4, 8))} km; ritmo comparado ao melhor 5 km ` +
      `(${ref ? clock(ref.seconds / 5) : '?'}/km): intenso até 6% mais lento, moderado até 15%, leve acima disso; ` +
      'intervalado: km mais rápido perto do ritmo de 5 km e variação de 75 s ou mais entre km';
  }
}
