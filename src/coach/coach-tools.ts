import {
  EFFORT_NAMES,
  PlanValidation,
  SESSION_KINDS,
  TARGET_KINDS,
  TargetKind,
  TrainingData,
  WorkoutPlan,
} from './training-data';

const fn = (name: string, description: string, properties: Record<string, unknown>) => ({
  type: 'function' as const,
  function: {
    name,
    description,
    strict: true,
    parameters: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  },
});

export const REGISTER_TOOL = 'registrar_treino';

export const COACH_TOOLS = [
  fn('ultimas_corridas', 'Lista as corridas mais recentes com data, km, ritmo médio, ritmo por km e classificação (leve, moderado, intenso, intervalado, longo, curto/solto).', {
    n: { type: 'integer', description: 'Quantas corridas (1 a 30)' },
    classificacao: {
      type: ['string', 'null'],
      enum: [...SESSION_KINDS, null],
      description: 'Filtra por classificação; null para todas',
    },
  }),
  fn('melhor_tempo', 'Melhor tempo do atleta em uma distância, com as últimas marcas.', {
    distancia: { type: 'string', enum: EFFORT_NAMES },
    periodo_dias: { type: ['integer', 'null'], description: 'Considerar só os últimos N dias; null para todo o histórico' },
  }),
  fn('carga_semanal', 'Volume por semana, km dos últimos 7 e 28 dias, razão de carga aguda/crônica, tendência de ritmo, perfil do atleta, distribuição 80/20 de intensidade e regras de progressão de volume.', {
    semanas: { type: ['integer', 'null'], description: 'Quantas semanas listar (padrão 8)' },
  }),
  fn('prontidao', 'Leitura do dia: nível (livre, moderado ou cansado), motivos, dose do dia, treino indicado hoje e quando foram a última corrida, o último treino forte e o último longão. Chame SEMPRE antes de prescrever qualquer treino.', {}),
  fn('zonas_de_ritmo', 'VDOT do atleta (Jack Daniels) e as cinco zonas de ritmo E, M, T, I e R, com o uso de cada uma, já ajustadas pelo nível do dia.', {}),
  fn('calcular_ritmo_alvo', 'Faixa de ritmo-alvo (min/km) pela zona de Daniels correspondente ao treino (tiro_200m/400m = R, tiro_800m/1km = I, limiar = T, ritmo_maratona = M, rodagem_leve/longao = E), com o tempo por repetição, já deslocada pelo nível do dia. Use sempre esses valores nos treinos.', {
    treino: { type: 'string', enum: TARGET_KINDS },
    considerar_cansaco: {
      type: ['boolean', 'null'],
      description: 'Use null (decide pelo nível de hoje). true força o ajuste de cansado; false ignora o cansaço',
    },
  }),
  fn('limites_treino', 'Limites de volume do tipo de treino já dosados pelo nível do dia (mínimo e máximo de km; no tiro, também aquecimento e desaquecimento).', {
    tipo: { type: 'string', enum: ['tiro', 'rodagem', 'longao'] },
  }),
  fn('projecao_objetivo', 'Projeção do objetivo do atleta: tempo estimado hoje na distância da meta, quanto falta, tendência de melhora por semana, data prevista para atingir a meta e situação em relação ao prazo.', {}),
  fn(REGISTER_TOOL, 'Registra o treino final para validação. Obrigatório antes de responder com um treino. Se reprovar, corrija exatamente os problemas apontados e registre de novo. ATENÇÃO ÀS UNIDADES: aquecimento/desaquecimento em QUILÔMETROS; distancia_m em METROS.', {
    tipo: { type: 'string', enum: ['tiro', 'rodagem', 'longao', 'descanso'] },
    aquecimento_km: { type: 'number', description: 'Em QUILÔMETROS (ex.: 1.5 para 1,5 km). 0 se não houver.' },
    desaquecimento_km: { type: 'number', description: 'Em QUILÔMETROS (ex.: 1 para 1 km). 0 se não houver.' },
    blocos: {
      type: 'array',
      description: 'Parte principal. Tiro: um bloco por série (ex.: 6 x 400 m = repeticoes 6, distancia_m 400). Rodagem e longão: UM bloco com repeticoes 1 e distancia_m = distância contínua em metros (ex.: 5 km = 5000). Descanso: lista vazia.',
      items: {
        type: 'object',
        properties: {
          repeticoes: { type: 'integer', description: 'Número de repetições (1 para corrida contínua)' },
          distancia_m: {
            type: 'number',
            description: 'Distância de CADA repetição em METROS, nunca em km. Exemplos: 400 m = 400; 1 km = 1000; 3 km = 3000; 10 km = 10000.',
          },
          ritmo_alvo: { type: 'string', description: 'Ritmo por km no formato m:ss, dentro da faixa de calcular_ritmo_alvo. Ex.: "5:10"' },
          recuperacao: { type: 'string', description: 'Tiros: ex.: "90 s trotando" (obrigatório). Rodagem/longão: "".' },
        },
        required: ['repeticoes', 'distancia_m', 'ritmo_alvo', 'recuperacao'],
        additionalProperties: false,
      },
    },
  }),
];

export interface ToolOutcome {
  output: unknown;
  validation?: PlanValidation & { plano: WorkoutPlan };
}

export function runTool(
  data: TrainingData,
  name: string,
  args: Record<string, unknown>,
  requestedType: string,
): ToolOutcome {
  switch (name) {
    case 'ultimas_corridas':
      return { output: data.recentRuns(Number(args.n) || 5, args.classificacao as string | null) };
    case 'melhor_tempo':
      return { output: data.bestEffort(String(args.distancia), args.periodo_dias as number | null) };
    case 'carga_semanal':
      return { output: data.weeklyLoad((args.semanas as number | null) ?? 8) };
    case 'prontidao':
      return { output: data.readiness() };
    case 'zonas_de_ritmo':
      return { output: data.paceZones() };
    case 'calcular_ritmo_alvo':
      return { output: data.targetPace(args.treino as TargetKind, args.considerar_cansaco as boolean | null) };
    case 'limites_treino':
      return { output: data.limits(args.tipo as 'tiro' | 'rodagem' | 'longao') };
    case 'projecao_objetivo': {
      return { output: { ...data.goalProjection(), serie: undefined, projecao: undefined } };
    }
    case REGISTER_TOOL: {
      const plan = args as unknown as WorkoutPlan;
      const result = data.validatePlan(plan, requestedType);
      return {
        output: result.aprovado
          ? { ...result, instrucao: 'Plano aprovado. Responda ao atleta apresentando exatamente este plano, com os mesmos ritmos.' }
          : { ...result, instrucao: 'Plano reprovado. Corrija os problemas usando as ferramentas e chame registrar_treino de novo.' },
        validation: { ...result, plano: plan },
      };
    }
    default:
      return { output: { erro: `Ferramenta desconhecida: ${name}` } };
  }
}
