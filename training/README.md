# Träna din egen modell (finjustering)

Chill AI samlar automatiskt in träningsdata från lyckade körningar – varje session sparas med
hela konversationen (system, uppgift, verktygsanrop och svar). Det är råmaterialet för att göra
`chill-ai`-modellerna till *dina* på riktigt.

## Automatisk träning

Träningen startar **av sig själv** när datasetet når `trainingMinSamples` (standard 100) exempel:
efter nästa avslutade `chill`-körning startas `train-qlora.py` i bakgrunden, med låsfil så att
aldrig två träningar körs samtidigt.

- Stäng av med `"autoTrain": false` i `~\.chill\config.json`.
- Se status och starta manuellt: `chill training` / `chill training --auto`.
- Loggar: `~\.chill\training\logs\train-*.log`.
- Kräver att Python-miljön nedan är installerad (annars loggas felet och inget mer händer).

Träningen körs tungt på GPU:n – undvik att köra stora Chill-uppgifter samtidigt.

## 1. Samla data

Använd Chill AI normalt. Varje avslutad körning sparas i `~\.chill\sessions` och loggas i
`~\.chill\training\runs.jsonl`.

## 2. Exportera datasetet

```powershell
chill training
# eller: node training\export-dataset.mjs
```

Skriver `~\.chill\training\dataset.jsonl` (en konversation per rad) och visar status.

**Rekommendation:** minst **100 exempel**, gärna 500+, för en märkbar effekt.
Med färre lär sig modellen nästan inget – eller blir sämre på allt annat.

## 3. Förbered miljön

- NVIDIA-GPU, minst ~10 GB VRAM (RTX 2080 Ti 11 GB räcker för 7B i 4-bit)
- Python 3.10–3.13 (3.15 kan sakna färdiga paket)
- Ca 20 GB ledigt diskutrymme (basmodell + adapter)

```powershell
py -3.13 -m venv training\.venv
training\.venv\Scripts\pip install -r training\requirements.txt
```

## 4. Träna

```powershell
training\.venv\Scripts\python training\train-qlora.py
# valfritt: --dataset <fil> --base <hf-modell> --epochs 3 --max-len 2048
```

Första gången laddas basmodellen `Qwen/Qwen2.5-Coder-7B-Instruct` ner (~15 GB).
LoRA-adaptern sparas i `~\.chill\training\lora-out`.

## 5. Gör om adaptern till en Ollama-modell

```powershell
# a) slå ihop LoRA med basmodellen
training\.venv\Scripts\python -c "from peft import PeftModel; from transformers import AutoModelForCausalLM; m = AutoModelForCausalLM.from_pretrained('Qwen/Qwen2.5-Coder-7B-Instruct', torch_dtype='auto'); m = PeftModel.from_pretrained(m, r'%USERPROFILE%\.chill\training\lora-out').merge_and_unload(); m.save_pretrained(r'%USERPROFILE%\.chill\training\merged')"

# b) konvertera till GGUF med llama.cpp
git clone https://github.com/ggerganov/llama.cpp
python llama.cpp\convert_hf_to_gguf.py %USERPROFILE%\.chill\training\merged --outfile chill-ai-coder.gguf

# c) säkra din nuvarande modell och skapa den tränade
ollama cp chill-ai:coder chill-ai:coder-prompt
ollama create chill-ai:coder -f Modelfile
# Modelfile:
#   FROM ./chill-ai-coder.gguf
#   PARAMETER temperature 0.25
```

Klart – `chill` använder automatiskt den nya `chill-ai:coder`.

## Felsökning

- **bitsandbytes-fel på Windows** – använd Python 3.13 och senaste bitsandbytes.
- **CUDA out of memory** – kör med `--max-len 2048` eller mindre batch.
- **Datasetet tomt** – sessioner sparade före den här funktionen saknar konversationsdata och hoppas över.
