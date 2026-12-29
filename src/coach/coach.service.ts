import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { StravaStorage } from '../strava/strava.storage';
import { COACH_TOOLS, REGISTER_TOOL, runTool, ToolOutcome } from './coach-tools';
import { GoalStorage } from './goal.storage';
import { ActivityDetail, TrainingData, WorkoutPlan } from './training-data';
import {
  BASE_PROMPT,
  CLASSIFIER_PROMPT,
  REQUIRES_PLAN,
  WORKOUT_LABELS,
  WORKOUT_PROMPTS,
  WORKOUT_TYPES,
  WorkoutType,
} from './workout-types';

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatReply {
  reply: string;
  workoutType: WorkoutType;
  label: string;
  validacao: {
    status: 'aprovado' | 'reprovado' | 'nao_aplicavel';
    tentativas: number;
    resumo?: string;
    problemas?: string[];
    avisos?: string[];
    plano?: WorkoutPlan;
  };
  ferramentas: string[];
}

interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

type OpenAIMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };

interface OpenAIResponse {
  choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] } }[];
  usage?: { total_tokens?: number };
}

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const MAX_MESSAGES = 20;
const MAX_CONTENT = 4000;
const CLASSIFIER_HISTORY = 6;
const REQUEST_TIMEOUT_MS = 90_000;
const MAX_AGENT_STEPS = 10;
const MAX_PLAN_ATTEMPTS = 3;
const MAX_CORRECTIONS = 2;

@Injectable()
export class CoachService {
  private readonly logger = new Logger(CoachService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly storage: StravaStorage,
    private readonly goals: GoalStorage,
  ) {}

  async chat(athleteId: number, messages: unknown): Promise<ChatReply> {
    const history = this.validate(messages);
    const apiKey = this.config.get<string>('OPENAI_API_KEY');
    if (!apiKey) {
      throw new ServiceUnavailableException('OPENAI_API_KEY não configurada no .env');
    }

    const [workoutType, data] = await Promise.all([
      this.classify(apiKey, history),
      this.trainingData(athleteId),
    ]);
    const goal = data.goalText;
    return this.runAgent(apiKey, workoutType, data, history, goal);
  }

  async trainingData(athleteId: number): Promise<TrainingData> {
    const activities = await this.storage.getActivities(athleteId);
    const details = new Map<number, ActivityDetail>();
    await Promise.all(
      activities.map(async (a) => {
        const d = await this.storage.getDetail(athleteId, a.id);
        if (d) details.set(a.id, d as ActivityDetail);
      }),
    );
    const data = new TrainingData(activities, details);
    data.goalText = await this.goals.get(athleteId);
    return data;
  }

  /**
   * Laço do agente: o modelo consulta as ferramentas até registrar um treino aprovado pela validação
   * e então responde. Respostas sem plano aprovado ou com ritmos diferentes dos aprovados são devolvidas para correção.
   */
  private async runAgent(
    apiKey: string,
    workoutType: WorkoutType,
    data: TrainingData,
    history: ChatMessage[],
    goal: string | null,
  ): Promise<ChatReply> {
    const today = new Date().toLocaleDateString('pt-BR', {
      weekday: 'long',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });
    const messages: OpenAIMessage[] = [
      { role: 'system', content: BASE_PROMPT },
      { role: 'system', content: WORKOUT_PROMPTS[workoutType] },
      { role: 'system', content: `Hoje é ${today}.` },
      ...(goal
        ? [
            {
              role: 'system' as const,
              content: `Objetivo do atleta: "${goal}". Considere-o em toda análise: use a ferramenta "projecao_objetivo" para saber a estimativa atual, a tendência e a previsão de quando a meta será atingida, e cite esses números (não calcule por conta própria) e escolha treinos que contribuam para ele, sem passar por cima da prontidão e dos limites.`,
            },
          ]
        : []),
      ...history,
    ];
    const needsPlan = REQUIRES_PLAN.has(workoutType);
    const toolsUsed: string[] = [];
    let attempts = 0;
    let corrections = 0;
    let lastValidation: ToolOutcome['validation'];
    /** Quando o servidor assume o plano, o modelo só redige a resposta e não pode registrar outro. */
    let locked = false;
    let tokens = 0;

    const useFallback = (): boolean => {
      const plan = this.fallbackFor(data, workoutType, lastValidation?.plano.tipo);
      if (!plan) return false;
      lastValidation = { ...data.validatePlan(plan, workoutType), plano: plan };
      locked = true;
      this.logger.warn(`Tentativas esgotadas; usando plano do servidor: ${lastValidation.resumo}`);
      messages.push({
        role: 'system',
        content:
          `O sistema definiu e aprovou o plano final: ${lastValidation.resumo}. Plano completo: ${JSON.stringify(plan)}. ` +
          'Responda ao atleta apresentando EXATAMENTE este plano (mesmas distâncias e ritmos m:ss/km), seguindo o formato pedido. ' +
          'Não mencione validação, tentativas, reprovação nem planos anteriores.',
      });
      return true;
    };
    const finish = (text: string, step: number) => {
      this.logger.log(
        `Resposta "${workoutType}" em ${step + 1} passos, ${attempts} validações, ${tokens} tokens${locked ? ' (plano do servidor)' : ''}; ferramentas: ${toolsUsed.join(', ') || 'nenhuma'}`,
      );
      return this.buildReply(text, workoutType, lastValidation, attempts, toolsUsed);
    };

    for (let step = 0; step < MAX_AGENT_STEPS; step++) {
      const res = await this.callOpenAI(apiKey, {
        model: this.model,
        temperature: 0.2,
        max_tokens: 1800,
        messages,
        tools: COACH_TOOLS,
        tool_choice: locked ? 'none' : 'auto',
      });
      tokens += res.usage?.total_tokens ?? 0;
      const msg = res.choices?.[0]?.message;
      if (!msg) throw new BadGatewayException('A OpenAI não devolveu resposta');

      if (msg.tool_calls?.length && !locked) {
        messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });
        for (const call of msg.tool_calls) {
          const outcome = this.executeTool(data, call, workoutType);
          toolsUsed.push(call.function.name);
          if (outcome.validation) {
            attempts++;
            lastValidation = outcome.validation;
            this.logger.log(
              `Plano ${attempts}: ${outcome.validation.aprovado ? 'aprovado' : `reprovado (${outcome.validation.problemas.join('; ')})`} - ${outcome.validation.resumo}`,
            );
          }
          messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(outcome.output) });
        }
        if (attempts >= MAX_PLAN_ATTEMPTS && !lastValidation?.aprovado) useFallback();
        continue;
      }

      const text = msg.content?.trim() ?? '';
      const correction = this.reviewAnswer(text, needsPlan, lastValidation);
      if (!correction) return finish(text, step);

      const planMissing = !lastValidation?.aprovado;
      if (planMissing && !locked && attempts >= MAX_PLAN_ATTEMPTS && useFallback()) continue;
      if (corrections < MAX_CORRECTIONS) {
        corrections++;
        this.logger.warn(`Resposta devolvida para correção: ${correction}`);
        messages.push({ role: 'assistant', content: text }, { role: 'system', content: correction });
        continue;
      }
      break;
    }

    // O modelo não entregou um texto correto a tempo: a resposta é montada a partir do plano aprovado.
    if (!lastValidation?.aprovado && (needsPlan || lastValidation)) useFallback();
    if (lastValidation?.aprovado) {
      return finish(this.planText(lastValidation, data), MAX_AGENT_STEPS - 1);
    }
    throw new BadGatewayException('O treinador não conseguiu concluir a resposta. Tente de novo');
  }

  /** Tipo do plano de segurança: o tipo pedido, ou o que o modelo estava tentando, ou rodagem leve. */
  private fallbackFor(data: TrainingData, workoutType: WorkoutType, attempted?: WorkoutPlan['tipo']) {
    const fixed = workoutType === 'tiro' || workoutType === 'rodagem' || workoutType === 'longao' ? workoutType : null;
    const candidates: WorkoutPlan['tipo'][] = fixed ? [fixed] : [...new Set([attempted ?? 'rodagem', 'rodagem', 'descanso'] as const)];
    for (const tipo of candidates) {
      const plan = data.fallbackPlan(tipo, workoutType);
      if (plan) return plan;
    }
    return null;
  }

  private planText(validation: NonNullable<ToolOutcome['validation']>, data: TrainingData): string {
    const p = validation.plano;
    const km = (n: number) => n.toLocaleString('pt-BR', { maximumFractionDigits: 2 });
    const readiness = data.readiness();
    const intro = readiness.nivel === 'cansado'
      ? `Você está com sinais de cansaço (${readiness.motivos.join('; ')}), então este treino está na versão leve: mais curto e mais lento.`
      : readiness.nivel === 'moderado'
        ? `Há sinais de carga recente (${readiness.motivos.join('; ')}), então o treino está em dose moderada, sem progredir volume.`
        : 'Você está pronto para treinar hoje; este é o treino indicado pelos seus dados recentes.';
    if (p.tipo === 'descanso') {
      return `${intro}\n\n### Treino de hoje\n- **Descanso.** Recuperação ativa leve (caminhada, mobilidade) é opcional.`;
    }
    const lines = p.blocos.map((b) =>
      b.repeticoes > 1
        ? `- Parte principal: **${b.repeticoes} × ${b.distancia_m} m** a **${b.ritmo_alvo}/km**${b.recuperacao ? `, recuperação de ${b.recuperacao}` : ''}`
        : `- Parte principal: **${km(b.distancia_m / 1000)} km** contínuos a **${b.ritmo_alvo}/km**`,
    );
    const total = p.aquecimento_km + p.desaquecimento_km + p.blocos.reduce((s, b) => s + (b.repeticoes * b.distancia_m) / 1000, 0);
    return [
      intro,
      '',
      `### ${WORKOUT_LABELS[p.tipo]}`,
      ...(p.aquecimento_km ? [`- Aquecimento: ${km(p.aquecimento_km)} km leve`] : []),
      ...lines,
      ...(p.desaquecimento_km ? [`- Desaquecimento: ${km(p.desaquecimento_km)} km leve`] : []),
      `- Total: ${km(total)} km`,
      ...(validation.avisos.length ? ['', ...validation.avisos.map((a) => `- Atenção: ${a}`)] : []),
      '',
      '### Sinais para encurtar ou parar',
      '- Dor persistente ou desconforto fora do normal.',
      '- Cansaço extremo, tontura ou falta de ar desproporcional.',
    ].join('\n');
  }

  private executeTool(data: TrainingData, call: ToolCall, workoutType: WorkoutType): ToolOutcome {
    let args: Record<string, unknown>;
    try {
      args = JSON.parse(call.function.arguments || '{}');
    } catch {
      return { output: { erro: 'Argumentos em JSON inválido' } };
    }
    try {
      return runTool(data, call.function.name, args, workoutType);
    } catch (err) {
      this.logger.warn(`Ferramenta ${call.function.name} falhou: ${(err as Error).message}`);
      return { output: { erro: `Falha ao executar ${call.function.name}` } };
    }
  }

  /** Devolve uma instrução de correção, ou null se a resposta pode ir para o atleta. */
  private reviewAnswer(
    text: string,
    needsPlan: boolean,
    validation: ToolOutcome['validation'],
  ): string | null {
    if (!text) return 'Sua resposta veio vazia. Responda ao atleta.';
    if (!needsPlan && !validation) return null;
    if (!validation) {
      return `Você respondeu sem registrar o treino. Chame "${REGISTER_TOOL}" com o plano e só responda depois que ele for aprovado.`;
    }
    if (!validation.aprovado) {
      return `O último plano foi reprovado (${validation.problemas.join('; ')}). Corrija exatamente esses pontos e chame "${REGISTER_TOOL}" de novo antes de responder. Lembre: distancia_m em METROS, aquecimento/desaquecimento em km.`;
    }
    if (/reprovad|não (foi )?aprovad|valida[çc][ãa]o|tentativa/i.test(text)) {
      return 'Reescreva a resposta sem mencionar validação, aprovação, reprovação ou tentativas: apresente apenas o plano aprovado como o treino de hoje.';
    }
    const missing = validation.plano.blocos
      .map((b) => b.ritmo_alvo.trim())
      .filter((pace) => !text.includes(pace));
    if (missing.length) {
      return `A resposta não mostra os ritmos do plano aprovado (${missing.join(', ')}/km). Reescreva apresentando exatamente o plano aprovado: ${validation.resumo}.`;
    }
    return null;
  }

  private buildReply(
    text: string,
    workoutType: WorkoutType,
    validation: ToolOutcome['validation'],
    attempts: number,
    toolsUsed: string[],
  ): ChatReply {
    return {
      reply: text,
      workoutType,
      label: WORKOUT_LABELS[workoutType],
      validacao: validation?.aprovado
        ? {
            status: 'aprovado',
            tentativas: attempts,
            resumo: validation.resumo,
            problemas: [],
            avisos: validation.avisos,
            plano: validation.plano,
          }
        : { status: 'nao_aplicavel', tentativas: attempts },
      ferramentas: [...new Set(toolsUsed)],
    };
  }

  private get model(): string {
    return this.config.get<string>('OPENAI_MODEL') || 'gpt-4.1';
  }

  /** Identifica o tipo de treino pedido; o histórico permite manter o tipo em mensagens de ajuste. */
  private async classify(apiKey: string, history: ChatMessage[]): Promise<WorkoutType> {
    const transcript = history
      .slice(-CLASSIFIER_HISTORY)
      .map((m) => `${m.role === 'user' ? 'Atleta' : 'Treinador'}: ${m.content.slice(0, 600)}`)
      .join('\n\n');

    try {
      const res = await this.callOpenAI(apiKey, {
        model: this.config.get<string>('OPENAI_CLASSIFIER_MODEL') || this.model,
        temperature: 0,
        max_tokens: 20,
        messages: [
          { role: 'system', content: CLASSIFIER_PROMPT },
          { role: 'user', content: transcript },
        ],
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'tipo_de_treino',
            strict: true,
            schema: {
              type: 'object',
              properties: { tipo: { type: 'string', enum: WORKOUT_TYPES } },
              required: ['tipo'],
              additionalProperties: false,
            },
          },
        },
      });
      const tipo = JSON.parse(res.choices?.[0]?.message?.content ?? '{}').tipo;
      if (WORKOUT_TYPES.includes(tipo)) return tipo;
      this.logger.warn(`Classificação inesperada: ${tipo}`);
    } catch (err) {
      if (!(err instanceof BadGatewayException) && !(err instanceof SyntaxError)) throw err;
      this.logger.warn(`Falha ao classificar o pedido: ${(err as Error).message}`);
    }
    return 'geral';
  }

  private validate(messages: unknown): ChatMessage[] {
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new BadRequestException('Envie "messages": [{ role, content }]');
    }
    const valid = messages.every(
      (m) =>
        m &&
        (m.role === 'user' || m.role === 'assistant') &&
        typeof m.content === 'string' &&
        m.content.trim().length > 0 &&
        m.content.length <= MAX_CONTENT,
    );
    if (!valid) {
      throw new BadRequestException(
        `Cada mensagem precisa de role "user" ou "assistant" e content com até ${MAX_CONTENT} caracteres`,
      );
    }
    if (messages[messages.length - 1].role !== 'user') {
      throw new BadRequestException('A última mensagem precisa ser do usuário');
    }
    return messages
      .slice(-MAX_MESSAGES)
      .map((m: ChatMessage) => ({ role: m.role, content: m.content }));
  }

  private async callOpenAI(
    apiKey: string,
    body: { model: string; messages: OpenAIMessage[]; [key: string]: unknown },
  ) {
    let res: Response;
    try {
      res = await fetch(OPENAI_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      const cause = (err as Error & { cause?: Error }).cause?.message ?? (err as Error).message;
      throw new BadGatewayException(`Não foi possível conectar à OpenAI (${cause})`);
    }

    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      const detail = data?.error?.message ?? `HTTP ${res.status}`;
      this.logger.warn(`OpenAI respondeu ${res.status}: ${detail}`);
      if (res.status === 401) throw new BadGatewayException('Chave da OpenAI inválida ou revogada');
      if (res.status === 429) {
        throw new BadGatewayException(`OpenAI recusou por limite ou falta de créditos: ${detail}`);
      }
      throw new BadGatewayException(`Erro da OpenAI: ${detail}`);
    }
    return (await res.json()) as OpenAIResponse;
  }
}
