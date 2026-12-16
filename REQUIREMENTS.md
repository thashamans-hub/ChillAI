# Chill AI – krav

## Hård- och mjukvara

| Krav | Detalj |
| --- | --- |
| Operativsystem | Windows 10/11 (x64) |
| Node.js | **18+** (testad med 26) – https://nodejs.org |
| Ollama | Installerat och igång på `http://127.0.0.1:11434` – https://ollama.com |
| Diskutrymme | Ca **16 GB** för modellerna (utöver Ollama) |
| Minne | 8 GB RAM rekommenderas (mer för större modeller) |
| GPU | Valfritt – Ollama använder den om den finns, annars CPU |

## Modeller

Chill AI använder två egna Ollama-modeller som byggs från dessa baser:

| Modell | Bas | Storlek |
| --- | --- | --- |
| `chill-ai:thinker` | `qwen3.5:9b` | ~6,6 GB |
| `chill-ai:coder` | `qwen2.5-coder:14b` | ~9 GB |

Saknas basmodellerna laddar **`SETUP.cmd`** ner dem åt dig (frågar först).

## Installation

1. Extrahera `ChillAI.zip` (eller använd mappen).
2. Dubbelklicka på **`SETUP.cmd`**.
3. Klart – kör `chill` i valfri terminal.

## Inga npm-paket

Chill AI har **noll externa Node-beroenden** – bara inbyggda moduler (`node:fs`, `node:http`, `node:child_process` …).
Det finns därför ingen `npm install` att göra.
