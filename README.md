# Chill AI 🦎

Din egen AI-kodagent – helt lokal, fristående och tillgänglig **överallt** via kommandot `chill`.
Den **tänker** först (planerar) och **kodar** sedan i full autopilot med verktyg.

## Första gången (eller på en ny dator)

1. Dubbelklicka på **`SETUP.cmd`** – den kontrollerar Node.js och Ollama, skapar modellerna, konfigurationen och `chill`-kommandot.
2. Öppna en ny terminal och kör `chill`.

Krav finns i **`REQUIREMENTS.md`**. Inga npm-paket behövs – appen använder bara Nodes inbyggda moduler.

## Var saker ligger

| Sak | Plats |
| --- | --- |
| Programmet | `I:\ChillAI` |
| Global konfiguration | `C:\Users\Genc\.chill\config.json` |
| Sessioner | `C:\Users\Genc\.chill\sessions` |
| Träningsdata | `C:\Users\Genc\.chill\training\runs.jsonl` |
| Kommandot `chill` | `C:\Users\Genc\bin\chill.cmd` (finns i din PATH) |

Öppna en **ny** terminal (så att PATH läses om) och kör sedan `chill` var som helst – den använder den mapp du står i.

## Använda

```powershell
chill "bygg en todo-app i html"   # en uppgift i full autopilot
chill                            # interaktivt läge
chill web                        # chatta i webbläsaren (http://127.0.0.1:4646)
chill sessions                   # lista sparade sessioner
chill skills                     # lista skills (SKILL.md)
chill skills install <url>       # installera en skill från en URL
chill memory                     # visa persistent minne
chill gateway                    # starta plattforms-gatewayen
chill --resume <id> "fortsätt"   # fortsätt ett tidigare arbete
chill --check                    # visa att Ollama och modellerna finns
chill --plan-only "uppgift"      # visa bara planen
chill --safe "uppgift"           # fråga före varje verktygssteg
chill --dir <mapp> "uppgift"     # arbeta i en annan mapp
chill --max-steps 40 "..."       # tillåt fler steg
```

## Online-läge (valfritt)

Ingen online-AI är helt oändlig, men det finns rejäla gratisnivåer. Chill AI kan köra mot vilken
OpenAI-kompatibel tjänst som helst:

- **OpenRouter** – modeller med `:free`-suffix kostar 0 (rate-limits gäller) · https://openrouter.ai
- **Google Gemini** – gratisnivå för Flash-modellerna · https://ai.google.dev
- **Groq / Mistral** – gratisplaner med snabba modeller

Sätt upp det i `~\.chill\config.json`:

```jsonc
"online": {
  "enabled": true,
  "baseURL": "https://openrouter.ai/api/v1",
  "apiKeyEnv": "OPENROUTER_API_KEY",   // läses från miljövariabeln
  "model": "meta/muse-ember-1.1:free"  // valfri modell id, gärna en :free
}
```

Exempel med Gemini (OpenAI-kompatibel endpoint): `baseURL` =
`https://generativelanguage.googleapis.com/v1beta/openai/`, `apiKeyEnv` = `GEMINI_API_KEY`,
`model` = `gemini-3.5-flash-lite`.

```powershell
chill --online "uppgift"      # använd online-API:t
chill --local "uppgift"       # tvinga lokal Ollama
chill --online --check       # visa online-status
```

Kolla vilka modeller som är gratis just nu på leverantörens modelsida (t.ex. OpenRouter filtrerat
på pris 0). Nyckeln kan också läggas direkt som `"apiKey"` i konfigurationen – men miljövariabel
är säkrare.

Färdiga leverantörsmallar (`chill providers` visar alla):

```powershell
chill --provider openrouter --online-model "meta/muse-ember-1.1:free" "uppgift"
chill --provider huggingface --online-model "Qwen/Qwen2.5-Coder-32B-Instruct" "uppgift"
chill --provider gemini --online-model "gemini-3.5-flash-lite" "uppgift"
chill --provider lmstudio --online-model "min-lokala-modell" "uppgift"
```

| Leverantör | baseURL | nyckel |
| --- | --- | --- |
| openrouter | https://openrouter.ai/api/v1 | `OPENROUTER_API_KEY` |
| huggingface | https://router.huggingface.co/v1 | `HF_TOKEN` |
| gemini | https://generativelanguage.googleapis.com/v1beta/openai/ | `GEMINI_API_KEY` |
| groq | https://api.groq.com/openai/v1 | `GROQ_API_KEY` |
| mistral | https://api.mistral.ai/v1 | `MISTRAL_API_KEY` |
| openai | https://api.openai.com/v1 | `OPENAI_API_KEY` |
| deepseek | https://api.deepseek.com/v1 | `DEEPSEEK_API_KEY` |
| xai | https://api.x.ai/v1 | `XAI_API_KEY` |
| together | https://api.together.xyz/v1 | `TOGETHER_API_KEY` |
| cerebras | https://api.cerebras.ai/v1 | `CEREBRAS_API_KEY` |
| lmstudio | http://127.0.0.1:1234/v1 | `LMSTUDIO_API_KEY` |
| vllm | http://127.0.0.1:8000/v1 | `VLLM_API_KEY` |

Egen baseURL/nyckel? Ange `online.baseURL` och `online.apiKeyEnv` själv – de vinner över mallen.

### Flera egna nycklar – rotation när kvoten tar slut

Har du flera egna nycklar kan Chill AI byta automatiskt när en tar slut:

```jsonc
"online": { "apiKeys": ["{env:OPENROUTER_KEY_1}", "{env:OPENROUTER_KEY_2}"], "model": "…" }
```

Vid HTTP **429** (kvot), **402** (betalning) eller **401** (ogiltig nyckel) byts nyckeln och
körningen fortsätter. `chill keys` visar de konfigurerade nycklarna (maskerade).

Använd bara nycklar du själv äger. Att samla in och använda andras nycklar är stöld av inloggningsuppgifter.

## Frågor går till tänkaren – inte till dig

Under en körning ställer Chill AI aldrig frågor till användaren. När agenten behöver ett beslut
(`{"action":"ask", ...}`) skickas frågan till `chill-ai:thinker`, som svarar med ett konkret beslut
och körningen fortsätter automatiskt. Svaret **streamas** fram live: `? frågar tänkaren: …` följt av `→ …`.

## Stoppknapp och tråd

- **Ctrl+C** under en körning är stoppknappen: den avbryter modellen och går tillbaka till
  prompten i stället för att stänga appen. I webbläsaren (`chill web`) finns en **Stopp**-knapp.
- Efter en avslutad uppgift stängs inget: kör du `chill "…"` i en terminal hamnar du kvar i
  prompten, och `/fortsätt <uppgift>` bygger vidare på resultatet med samma trådkontext.
  I webbläsaren ligger chatten kvar och du kan fortsätta skriva.

## Automatisk uppstyckning

Uppgifterna anpassas efter modellens storlek: planeraren tvingas göra **små mikrosteg** (ett
verktygsanrop per steg), och när en körning når max antal steg fortsätter Chill AI automatiskt i en
**ny etapp** med färsk, kompakt kontext (`maxContinuations`, standard 2). Modellen behöver aldrig
hålla hela historiken i huvudet – varje etapp får en kort lägesbild: vad som gjorts och vad som återstår.

## Lär sig själv

När en körning misslyckas destillerar Chill AI korta lärdomar av felen och sparar dem i
`~\.chill\lessons.md`. Nästa körning läser in dem automatiskt – så samma misstag inte upprepas.
Se vad den lärt sig med `chill lessons`. Stäng av med `"autoLearn": false`.

Dessutom blockeras identiska kommandon som redan misslyckats två gånger (med felet skickat
tillbaka till modellen), så den inte fastnar i en loop.

**Automatisk skill-skrivning:** när en körning först snubblade men sedan lyckades skriver Chill AI
en återanvändbar skill i `SKILL.md`-format till `~/.chill/skills/<namn>/SKILL.md` – så nästa gång
går det direkt. Stäng av med `"autoSkill": false`.

## Persistent minne

Chill AI minns mellan sessioner på två nivåer:

- **Globalt minne** – `~/.chill/memory.md`: fakta om dig och datorn (namn, språk, verktyg, vanor).
- **Projektminne** – `CHILL.md` i projektmappen: beslut, konventioner och sådant som hör till det projektet.

Båda läses in i varje uppgift. Agenten fyller på dem själv med verktyget `remember`
(`"scope": "global"` eller `"project"`), och du kan redigera filerna för hand när du vill.
Visa läget med `chill memory`. Storleken per fil styrs med `memoryMaxChars` (standard 4000).

## Sub-agenter

Stora uppgifter delas upp på ett team: agenten startar flera hjälpagenter **parallellt** med
`{"action":"tool","tool":"subagent","args":{"tasks":["…","…"]}}`. Varje sub-agent har egen kontext
och egna verktygssteg, och lämnar tillbaka en sammanfattning till huvudagenten.

- `maxParallelSubAgents` (standard 4) – hur många som körs samtidigt
- `subAgentMaxSteps` (standard 8) – max steg per sub-agent
- `autoSubagents` (standard true) – påminner modellen att använda subagenter när planen har flera steg

Sub-agenter kan inte starta nya sub-agenter (inget oändligt djup).

## Webbläsare och webbkontroll

Verktyget `browser` styr en riktig (headless) Chrome/Edge via Chrome DevTools Protocol – ingen
npm-dependency behövs:

```
browser { "action": "open", "url": "https://example.com" }   # öppna och läs sidan
browser { "action": "text" }                                  # läsbar text från sidan
browser { "action": "click", "selector": "#login" }           # klicka
browser { "action": "type", "selector": "#q", "text": "chill" } # skriv i fält
browser { "action": "eval", "script": "document.title" }      # kör JS i sidan
browser { "action": "screenshot" }                            # spara skärmdump (png)
browser { "action": "back" } / { "action": "close" }
```

`web_fetch { "url": "..." }` hämtar en sida och gör om HTML till läsbar text utan att starta
webbläsaren – snabbast för enkla sidor. Hittas ingen Chrome/Edge kan `CHILL_CHROME` sättas till
webbläsarens sökväg.

## Gateway – Telegram, Discord, Slack, WhatsApp och Signal

`chill gateway` startar en gateway som tar emot meddelanden och kör dem genom agenten, från alla
plattformar i samma process:

- **Telegram** – direkt via bot-API:t (lång polling): `gateway.telegram.token` och valfri
  `allowedChats`-lista (tom = alla).
- **Discord, Slack, WhatsApp, Signal** – via webhook: `gateway.<plattform>.webhookUrl` används för svaren,
  och inkommande meddelanden postas till `http://127.0.0.1:4790/hook/<plattform>` (eller din port).
  Slack Events API verifieras automatiskt (`url_verification`).
- Skicka JSON som `{ "text": "...", "from": "..." }` till hooken – t.ex. från en Discord-bot, en
  WhatsApp-brygga eller ett eget skript. Svaret går tillbaka till `replyUrl` (om den finns i
  payloaden) eller plattformens `webhookUrl`.

```json
"gateway": {
  "webhookPort": 4790,
  "telegram": { "token": "123:ABC", "allowedChats": [] },
  "discord": { "webhookUrl": "https://discord.com/api/webhooks/..." },
  "slack": { "webhookUrl": "https://hooks.slack.com/services/..." }
}
```

Meddelanden köas och körs en i taget, så en lokal modell inte överbelastas.

## Verktyg

| Verktyg | Gör |
| --- | --- |
| `list_dir`, `read_file`, `search`, `glob` | Utforska filer (`search` med `regex`/`include`, `glob` med `**` och `{a,b}`) |
| `write_file`, `edit_file`, `apply_patch` | Skriva och ändra kod (apply_patch tar unified diff) |
| `copy_path`, `move_path`, `delete_path` | Kopiera, flytta och radera filer/mappar säkert inom arbetskatalogen |
| `diff_files` | Visa radskillnader mellan två textfiler |
| `archive` | Packa till zip / packa upp zip |
| `run` | Köra kommando i PowerShell |
| `git` | `git { "args": ["status","--short"] }` m.fl. |
| `web_fetch`, `http_request` | Hämta en webbsida som text / anropa HTTP- och JSON-API:er (GET, POST, PUT …) |
| `web_search` | Sök på webben (DuckDuckGo) och få titlar, länkar och utdrag |
| `calc` | Räkna ut matematiska uttryck exakt (`(2+3)*sqrt(16)`, `2^10`, `min`, `round` …) |
| `sysinfo` | Tid, OS, CPU, minne, disk, Node-version och installerade verktyg |
| `remember` | Spara en anteckning i minnet: projektets `CHILL.md` eller globala `~/.chill/memory.md` (`"scope": "global"`) |
| `open`, `windows`, `focus`, `send_keys`, `click`, `screenshot`, `clipboard` | Styra datorn (öppna program, fönster, tangenttryck, skärmbild, urklipp) |
| `file_info` | Metadata om filer (storlek, typ, bilddimensioner, valfri `hash`: sha256/sha1/sha512/md5) |
| `view_image` | Skicka en bild (PNG/JPG) till modellen för analys och bedömning |

Allt är begränsat till arbetskatalogen.

**Inbyggda plugins** (följer med i `plugins/` och laddas automatiskt, egna plugins med samma namn vinner):

| Plugin | Gör |
| --- | --- |
| `codec` | Koda/avkoda base64, url, hex samt räkna sha256/md5 (`{ "op": "base64-encode", "text": "..." }`) |
| `todo` | Att-göra-lista för långa uppgifter i `.chill/todo.json` (set/add/done/undone/remove/list/clear) |
| `weather` | Väder just nu för en ort via wttr.in (ingen API-nyckel) |
| `notify` | Skrivbordsavisering när en lång uppgift är klar |
| `speak` | Läs upp en text högt på datorn (Windows SAPI) |

Kör `chill plugins` för att lista alla inbyggda verktyg och plugins (inbyggda, projektets och globala).

**Datorstyrning:** med `open`, `windows`, `focus`, `send_keys`, `click`, `screenshot` och `clipboard`
kan Chill AI styra datorn som en vanlig agent – t.ex. *"öppna notepad och skriv en todo-lista"*,
*"ta en skärmbild"* eller *"fokusera Chrome-fönstret och tryck Enter"*. I `--safe`-läge frågar den
före varje sådant steg.

**Bilder och filer:** `chill-ai:thinker` har inbyggd vision. Med `view_image` tittar Chill AI på
PNG/JPG och kan bedöma innehåll och kvalitet (*"analysera skärmbilden och säg vad som är fel"*),
och `file_info` ger metadata för alla filtyper.

**Projektminne:** om `CHILL.md` finns i mappen läses den in vid varje körning, och `remember`
lägger till bestående anteckningar där.

**Säkerhetsspärr:** i autopilot blockeras destruktiva kommandon (formatering av diskar, radering av
systemmappar, avstängning …) innan de körs. `allowDangerousCommands: true` i konfigurationen stänger av spärren.

**Länkkoll:** innan ett nedladdningskommando (`Invoke-WebRequest`, `curl`, `wget` …) körs kontrolleras
att URL:en svarar – annars avbryts det med ett tydligt fel i stället för att ladda ner skräp.

## Skills, egna verktyg och säkerhet

**Skills** – återanvändbara instruktioner som laddas in i agentens kontext. Chill AI använder
[agentskills.io-standarden](https://agentskills.io): en mapp per skill med en `SKILL.md`
(frontmatter `name`/`description` + markdown). Lägg dem i `~/.chill/skills/` (globala) eller
`.chill/skills/` i projektet – en enkel `.md`-fil fungerar också. Lista med `chill skills`,
installera från en URL med `chill skills install <url>`, eller slå på/av dem i webb-UI:t
(🧩 Skills) / med `disabledSkills` i config.

**Egna verktyg (plugins)** – lägg `.mjs`-filer i `~/.chill/tools/` eller `.chill/tools/`:

```js
export default {
  name: "my_tool",
  description: "Gör något användbart",
  run: async (args, { cwd, config }) => "resultat: " + args.text,
};
```

Verktyget dyker upp i agentens verktygslista automatiskt. Inbyggda exempel att utgå ifrån finns i
`plugins/` (`codec.mjs`, `todo.mjs`, `notify.mjs`, `speak.mjs`, `weather.mjs`). Se hela listan med
`chill plugins` eller i webb-UI:ts 🧩 Skills-panel.

**Säkerhetsskanning** – verktyget `security_scan` (och knappen 🔒 Säkerhet i webb-UI:t) kör
[trivy](https://trivy.dev) på projektet: sårbarheter, hemligheter och felkonfiguration.
Windows: `winget install AquaSecurity.Trivy`.

## Checkpoint och ångra

Före varje körning i webb-UI:t (och i kön) tas en **återställningspunkt** automatiskt – i ett
git-repo med `git` (spårade ändringar via HEAD + kopior av redan ändrade/otrackade filer), annars
som en kopia av mappen. Klicka **↩ Ångra** (eller ↩ Checkpoints i kommandopaletten) för att
rulla tillbaka filerna till senaste punkten. De 20 senaste sparas under `~/.chill/checkpoints`
(ändra med `CHILL_CHECKPOINT_DIR`). API: `GET /api/checkpoints`, `POST /api/checkpoint/undo`.
Kopia-läget hoppar över enorma mappar (över `CHILL_CHECKPOINT_MAX_MB`, standard 200 MB, eller
`CHILL_CHECKPOINT_MAX_FILES`, standard 4000 filer) med en varning i stället för att kopiera
gigabytevis – gör projektet till ett git-repo för snabba git-checkpoints. Stora mappar kan också
uteslutas helt med `"checkpointExclude": ["data", "*.iso"]` i config (gäller både vid skapandet och
vid ångra). Äldre punkter rensas när de tillsammans överstiger `CHILL_CHECKPOINT_TOTAL_MB`
(standard 800 MB).

## MCP (Model Context Protocol)

Externa verktygsservrar över stdio kopplas in via `mcpServers` i `~/.chill/config.json`:

```json
{
  "mcpServers": {
    "filserver": { "command": "npx", "args": ["-y", "@modellcontext/server-filesystem", "C:\\projekt"] }
  }
}
```

Verktygen heter `mcp__<server>__<verktyg>` och syns automatiskt i agentens verktygslista. Slå
på/av servrar i 🔌 MCP-panelen; `disabledMcpServers` i config eller `CHILL_MCP_SERVERS` (JSON)
styr också. Endast stdio-transport stöds i denna version.

## Webbläge

`chill web` startar en lokal server (`http://127.0.0.1:4646`) med chattgränssnitt i webbläsaren.
Ange annan port med `chill web --port 5000`.

Gränssnittet har knappar för alla funktioner: **Plan, Sessions, Lärdomar, Auto, Safe, Check,
Online, Inställningar, Träning, Scan, Filer, Skills, MCP, Subagenter, Kö, Ångra, Checkpoints,
Ny chatt** och **Avsluta** – plus en kommandopalett (`Ctrl+K`), tema-väljare (weed/retro/ljust)
och tangenterna `Esc` (stopp) och `Ctrl+Enter` (kör).

Gränssnittet har fått ett visuellt lyft: glasmorfik-toppfält med aktiv temamarkering, en
välkomstskärm med klickbara förslagschips när chatten är tom, kortliknande chattrader med
färgkodade kanter per radtyp, kompakt modellpanel, scrollbar kommandostrip, rundad skrivyta
med grön kör-knapp och animerad modal/kommandopalett. Alla tre teman (weed, retro, ljust)
delar samma layout men med egna färger och former.

**Agentflöde:** under toppfältet visas en animationsrail för kedjan **Planerare → Tänkare → Byggare →
Översittare**. När en roll tar över tänds dess nod med glöd, en energikula hoppar mellan noderna och
en banner med rollens namn (och i weed-temat ett koniskt ljussvep, rök och ett burst av löv/partiklar)
visas kort. När körningen blir klar vågar alla noder i tur och ordning. Respekterar `prefers-reduced-motion`.

- **Online-modeller:** öppna 🔑 Online, välj leverantör (OpenRouter, Gemini, Groq …), klistra in
  API-nyckeln och hämta modeller. Gratis-modeller markeras. Nycklarna sparas bara lokalt i
  `~/.chill/online-keys.json` – aldrig i projektet. **Auto-fallback till lokal** gör att en
  körning som möter 429/kvot eller serverfel automatiskt fortsätter på en lokal modell; kvoten
  bokförs i `~/.chill/quota.json` och visas i Online-panelen. Vid dygnskvot (t.ex. OpenRouter
  `free-models-per-day`) pausas leverantören till nästa UTC-midnatt och `♻ Nollställ cooldown`
  rensar pausen direkt. Den lokala reserven väljer i första
  hand dina konfigurerade lokala modeller (t.ex. `chill-ai:thinker`/`chill-ai:coder`), inte stora
  `hf.co`-modeller, även om rollvalen i config pekar på online-modeller.
- **Subagent-träd:** 🌳 Subagenter visar alla subagenter live med status och verktyg; klicka på
  en rad för att läsa dess transcript. Trädet sparas i sessionen.
- **Körningskö och scheman:** 📋 Kö lägger uppgifter i en kö som körs i bakgrunden (ett åt
  gången, `jobConcurrency` styr). Status och logg visas per jobb och kan avbrytas. Under
  Scheman läggs återkommande uppgifter till med intervall (`30m`, `2h`) eller dagligen (`08:00`);
  sparas i config (`schedules`) och körs även efter omstart. Jobbhistoriken ligger i
  `~/.chill/jobs.json`. API: `/api/jobs`, `/api/jobs/enqueue`, `/api/jobs/cancel`,
  `/api/jobs/clear` (ta bort avslutade jobb), `/api/jobs/log`, `/api/schedules`,
  `/api/schedules/toggle` (på/av), `/api/schedules/run` (kör nu), `/api/schedules/remove`.
  Hälsokontroll: `GET /api/health`.
- **Checkpoints-panelen:** 🕰 Checkpoints listar alla sparade återställningspunkter med tid,
  etikett, läge och storlek – klicka ↩ Ångra på valfri rad för att rulla tillbaka just den.
  Checkpointen från en körning är också den som ↩ Ångra-knappen använder.
- **Alla tester:** `node test/all.mjs` kör hela testsviten (smoke, chunked, fallback, online,
  checkpoint, mcp, jobs, web) och sammanfattar resultatet.
- **Sessions:** klicka på en session för att visa den eller återuppta arbetet.
- **Inställningar:** ändra modeller, max steg, autopilot och träning direkt i webbläsaren
  (sparas till `~/.chill/config.json`).
- **Fjärrläge (valfritt):** `CHILL_WEB_HOST=0.0.0.0` gör servern nåbar från andra enheter och
  `CHILL_WEB_TOKEN=hemlig` kräver `?token=hemlig` i URL:en. Utan token binds bara 127.0.0.1.

Allt går fortfarande mot din lokala Ollama (eller vald online-leverantör).

Testerna för webb-API:t körs med `node test/web.mjs`.

## Sessioner och träningsdata

Varje körning sparas automatiskt i `~\.chill\sessions` – lista med `chill sessions` och fortsätt med
`chill --resume <id> "nästa steg"` (eller `/sessions` + `/resume <id>` i det interaktiva läget).

Lyckade körningar loggas även som exempel i `~\.chill\training\runs.jsonl` – råmaterial för att
senare finjustera din egen modell på ditt eget arbete. Stäng av med `"saveTrainingData": false`.

## Träna din egen modell

Chill AI sparar automatiskt träningsdata från lyckade körningar och **finjusterar sig själv** när
datasetet är stort nog: efter en avslutad körning startar träningen i bakgrunden (låst så bara en
körs åt gången). Tröskeln är `trainingMinSamples` (standard 100) och kan stängas av med
`"autoTrain": false`.

```powershell
chill training          # exportera dataset + visa status
chill training --auto   # starta träningen nu om det är dags
```

Fullständig guide (miljö, träning, import till Ollama): **`training\README.md`**.

## Modeller

Chill AI använder två lokala modeller via Ollama:

| Roll | Standardmodell | Gör vad |
| --- | --- | --- |
| `planner` | `chill-ai:thinker` | Tänker, delar upp uppgiften i steg |
| `coder` | `chill-ai:thinker` | Skriver kod, använder verktyg, verifierar |

14B-kodaren finns kvar som `chill-ai:coder` – välj den med `chill --coder chill-ai:coder "…"`.

Flera roller (valfritt): `models.thinker` är tänkaren som svarar agenten när den behöver ett beslut,
och `models.overseer` är översittaren som granskar planen innan byggaren startar och slutresultatet
efter körningen (`"oversight": true`, max extra rundor med `maxOversightRounds`). Alla roller kan väljas
i webb-UI:t under Inställningar.

`chill-ai`-modellerna är dina egna Ollama-modeller med Chill AI-identitet, byggda på
`qwen3.5:9b` (thinker) och `qwen2.5-coder:14b` (coder). Modelfilarna ligger i
`I:\ChillAI\models` – ändra personan där och kör sedan
`ollama create chill-ai:thinker -f models\Modelfile.thinker` (samma för coder).

Byt i `C:\Users\Genc\.chill\config.json` eller med flaggor: `--planner <namn> --coder <namn>`.
Saknas en modell: `ollama pull <namn>`.

## Konfiguration (`~/.chill/config.json`)

- `ollama.base` – adress till Ollama-servern
- `models.planner` / `models.coder` / `models.thinker` / `models.overseer` – modellnamn
- `oversight`, `maxOversightRounds` – översittarens granskning av plan och slutresultat
- `autopilot` – `true` = kör utan att fråga
- `maxSteps` (0 = obegränsat), `subAgentMaxSteps`, `maxParallelSubAgents`, `maxContinuations`
- `commandTimeoutMs`, `maxOutputChars`, `modelTimeoutMs`
- `webPort`, `saveSessions`, `saveTrainingData`, `allowDangerousCommands`
- `autoTrain`, `trainingMinSamples`, `autoLearn`, `maxLessonsInPrompt`
- `online.enabled`, `online.baseURL`, `online.apiKeyEnv`, `online.model`

Egen configfil för ett projekt? Sätt miljövariabeln `CHILL_CONFIG` till en JSON-fil.

## Interaktivt läge

```
/plan <uppgift>   visa plan
/sessions         lista sparade sessioner
/resume <id>      fortsätt en tidigare session
/auto  /safe      slå på/av autopilot
/check            kontrollera modeller
/exit             avsluta
```

## Uppdatera programmet

Programmet ligger i `I:\ChillAI` – redigera där, `chill`-kommandot pekar dit.
Test: `node I:\ChillAI\test\smoke.mjs`.

Allt körs lokalt på din maskin. Ingenting skickas till molnet.
