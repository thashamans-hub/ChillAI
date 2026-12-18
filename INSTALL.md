# Installera Chill AI

Chill AI är din egen AI-kodagent. Allt körs lokalt med Node.js + Ollama.

## Krav

- Node.js 18 eller nyare – https://nodejs.org
- Ollama – https://ollama.com
- Modellerna (laddas ner vid behov):
  - `qwen3.5:9b` (~6,6 GB)
  - `qwen2.5-coder:14b` (~9 GB)

## Windows

1. Packa upp zipen (eller klona repot), t.ex. till `I:\ChillAI`.
2. Installera Node.js och Ollama om det saknas, och starta Ollama.
3. Dubbelklicka **SETUP.cmd** – den kollar allt, skapar konfigurationen
   (`%USERPROFILE%\.chill\config.json`) och kommandot `chill`.
4. Öppna en ny terminal och kör `chill` (eller dubbelklicka CHILL.cmd).

Webbgränssnitt: `chill web` → http://127.0.0.1:4646

## Linux / macOS

1. Packa upp zipen (eller klona repot).
2. Kör:

   ```bash
   chmod +x install.sh start_web.sh
   ./install.sh
   ```

3. Kör `chill` (efter att `~/bin` finns i PATH) eller `node chill.mjs`.

Webbgränssnitt: `node chill.mjs web` eller `./start_web.sh`

## Testa installationen

```bash
node chill.mjs --check
```

## Konfiguration

`~/.chill/config.json` (Windows: `%USERPROFILE%\.chill\config.json`) – modeller,
port, autopilot, träning m.m. Se README.md för alla val.
