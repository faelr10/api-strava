# Importador de dados do Strava (NestJS)

Módulo NestJS que conecta contas do Strava via OAuth e importa as atividades
de cada atleta para arquivos JSON locais (`./data/<id-do-atleta>`). Cada sessão
vê e analisa só os próprios dados.

## 1. Criar o app no Strava
1. Acesse https://www.strava.com/settings/api e crie uma aplicação.
2. Em **Authorization Callback Domain** coloque `localhost`.
3. Copie o **Client ID** e o **Client Secret**.

## 2. Instalar no seu projeto Nest
```bash
npm i @nestjs/config
```
- Copie a pasta `src/strava` para o seu projeto.
- Importe `StravaModule` e `ConfigModule.forRoot({ isGlobal: true })` no seu `AppModule`
  (veja `src/app.module.ts`).
- Copie `.env.example` para `.env` e preencha.
- Adicione `.env` e `data/` ao `.gitignore` (tokens ficam em `data/<id-do-atleta>/tokens.json`).
- Preencha `SESSION_SECRET` no `.env` (um texto longo e aleatório). Sem ele, o servidor gera um e grava em `data/.session-secret`.
- Requer Node 22+ (Nest CLI 12 e `@nestjs/*` 12; usa `fetch` nativo).

Para rodar este repositório diretamente: `npm install`, copie `.env.example` para `.env` e preencha.

## 3. Usar
```bash
npm run start:dev
```
1. Abra `http://localhost:3000/strava/connect` no navegador e autorize. O callback cria um cookie de sessão e volta ao painel.
2. Importe: no painel, **Sincronizar com o Strava**, ou `curl -X POST http://localhost:3000/strava/sync --cookie "strava_session=..."`
3. Consulte: `http://localhost:3000/strava/activities?limit=10&sport=Run` (também exige a sessão)
4. Uma atividade (detalhe, se já baixado): `http://localhost:3000/strava/activities/<id>`
5. Outra pessoa entra pelo mesmo `/strava/connect` com a própria conta do Strava. Os dados não se misturam.

Sem sessão, as rotas de dados respondem 401. `POST /strava/logout` encerra a sessão; os arquivos do atleta permanecem.

Opções do sync:
| Chamada | O que faz |
|---|---|
| `POST /strava/sync` | importa só o que é novo desde a última vez |
| `POST /strava/sync?full=true` | baixa tudo de novo |
| `POST /strava/sync?details=true` | também baixa o detalhe de cada atividade (1 requisição por atividade) |

Se o Strava devolver limite de requisições (429) durante o `details=true`, o retorno vem com
`rateLimited: true`; rode de novo mais tarde e ele continua de onde parou.

## 4. Painel e treinador com IA
Abra `http://localhost:3000`: o painel mostra as corridas importadas e, na coluna da direita, o **Treinador**,
um chat que usa a OpenAI para montar treinos (ex.: "monte meu treino de tiro de hoje") a partir
dos seus dados: carga dos últimos 7 e 28 dias, descanso, tendência de ritmo e melhores tempos.

- Configure `OPENAI_API_KEY` e `OPENAI_MODEL` no `.env` e reinicie o `npm run start:dev`
  (o `.env` só é lido na inicialização). A chave fica apenas no servidor.
- **Objetivo:** defina no painel (chip "Definir objetivo" no topo do Treinador) ou com
  `PUT /coach/objetivo` `{ "objetivo": "correr 10 km em 55 min" }` (até 300 caracteres; texto vazio apaga).
  Fica salvo em `data/<id-do-atleta>/objetivo.txt` e é enviado ao modelo em toda conversa. `GET /coach/objetivo` lê o valor atual.
  Escreva distância, tempo e, se quiser, prazo: "10 km em 55 min até 31/03/2027", "meia maratona em 2h10",
  "5 km no ritmo 5:30/km em 12 semanas".
- **Metodologia dos treinos** (regras codificadas em `training-data.ts` e no prompt):
  - Jack Daniels: VDOT a partir do melhor esforço de 1 milha a meia maratona e zonas E, M, T, I e R (ferramenta `zonas_de_ritmo`), com teto de volume por zona.
  - 80/20 (Matt Fitzgerald): distribuição de intensidade dos últimos 28 dias.
  - Pete Pfitzinger: progressão de até ~10% por semana e semana de recuperação.
  - Hal Higdon: regras para o perfil iniciante.
  - Leitura do dia (`prontidao.nivel`: livre, moderado ou cansado): ajusta a dose do treino pedido. Cansado reduz um pouco o volume; o treino continua útil e a rodagem fica perto da distância habitual.
- **Projeção do objetivo** (`GET /coach/projecao` e ferramenta `projecao_objetivo` do treinador):
  estima o tempo atual na distância da meta pelo melhor desempenho equivalente dos últimos 28 dias
  (fórmula de Riegel com expoente ajustado ao volume semanal, usando só corridas e esforços de pelo menos 40% da distância),
  mede a tendência semanal das últimas 12 semanas (regressão log-linear, limitada a 1%/semana na projeção)
  e calcula a data prevista para atingir a meta e a situação no prazo.
- `POST /coach/chat` com `{ "messages": [{ "role": "user", "content": "..." }] }` devolve
  `{ "reply": "...", "workoutType": "...", "label": "..." }`.
- Cada pedido é classificado primeiro em `tiro`, `rodagem`, `longao`, `sugestao` ou `geral`
  (dúvidas que não são treino); a resposta usa o prompt específico do tipo (`src/coach/workout-types.ts`).
  Em `sugestao`, a IA analisa a sequência das últimas sessões e escolhe entre tiro, rodagem, longão ou descanso.
- `OPENAI_CLASSIFIER_MODEL` (opcional) define um modelo mais barato só para a classificação.
- O treinador é um agente com ferramentas (`src/coach/coach-tools.ts`): `ultimas_corridas`, `melhor_tempo`,
  `carga_semanal`, `prontidao`, `zonas_de_ritmo`, `calcular_ritmo_alvo`, `limites_treino`, `projecao_objetivo` e `registrar_treino`. Ritmos-alvo e
  limites de volume são calculados no código (`src/coach/training-data.ts`), não pela IA.
- Validação: todo treino precisa ser registrado com `registrar_treino`; o código confere tipo, volume e ritmos.
  Se reprovar, a IA corrige (até 3 tentativas); a resposta final precisa trazer os ritmos aprovados. Se mesmo
  assim falhar, a resposta sai com um aviso e `validacao.status = "reprovado"`.
- `GET /coach/context` mostra o que as ferramentas calculam agora: prontidão, carga, ritmos-alvo e limites.
- Rode `POST /strava/sync?details=true` antes: os melhores tempos e o ritmo km a km vêm dos detalhes.

## Observações
- O access token dura cerca de 6 horas; a renovação é automática (refresh token).
- O sync incremental reconsulta os últimos 7 dias para pegar atividades enviadas com atraso.
  Edições em atividades antigas (nome, tipo) só são capturadas com `full=true`.
- Os detalhes são baixados apenas para atividades que ainda não têm o arquivo em `data/<id-do-atleta>/details/`.
- Dados no formato antigo (`data/tokens.json`, `data/activities.json`, etc.) são movidos na inicialização para a pasta do atleta.
- Apps novos do Strava começam com capacidade de 1 atleta; no painel da API dá para subir para 10. O limite de requisições é do app, compartilhado entre os usuários.
- Armazenamento em JSON serve para poucos usuários. Para um banco de dados, troque apenas
  a classe `StravaStorage`, mantendo os mesmos métodos.
