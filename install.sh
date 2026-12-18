#!/usr/bin/env bash
# Chill AI - installation for Linux/macOS
set -u
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Chill AI setup"
echo "App: $DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "FEL: Node.js 18+ saknas - installera fran https://nodejs.org"
  exit 1
fi
echo "OK  node $(node --version)"

if ! command -v ollama >/dev/null 2>&1; then
  echo "FEL: Ollama saknas - installera fran https://ollama.com"
  exit 1
fi
if ! curl -s --max-time 3 http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  echo "FEL: Ollama svarar inte - starta Ollama forst"
  exit 1
fi
echo "OK  Ollama kor"

mkdir -p "$HOME/.chill" "$HOME/bin"
if [ ! -f "$HOME/.chill/config.json" ]; then
  cp "$DIR/chill.config.json" "$HOME/.chill/config.json"
  echo "OK  skapade $HOME/.chill/config.json"
else
  echo "OK  finns redan: $HOME/.chill/config.json"
fi

cat > "$HOME/bin/chill" <<EOF
#!/usr/bin/env bash
exec node "$DIR/chill.mjs" "\$@"
EOF
chmod +x "$HOME/bin/chill"
echo "OK  skrev $HOME/bin/chill"

case ":$PATH:" in
  *":$HOME/bin:"*) echo "OK  $HOME/bin finns i PATH" ;;
  *) echo "OBS lagg till $HOME/bin i PATH: export PATH=\"\$HOME/bin:\$PATH\"" ;;
esac

create_model() {
  base="$1"; name="$2"; file="$3"
  if ! ollama list | grep -qF "$base" && ! ollama list | grep -qF "$name"; then
    echo "OBS $base saknas - kor: ollama pull $base"
  fi
  if ollama create "$name" -f "$DIR/models/$file" >/dev/null 2>&1; then
    echo "OK  $name"
  else
    echo "OBS kunde inte skapa $name (pull $base forst)"
  fi
}
create_model qwen3.5:9b chill-ai:thinker Modelfile.thinker
create_model qwen2.5-coder:14b chill-ai:coder Modelfile.coder

node "$DIR/chill.mjs" --check || true
echo
echo "Klart! Kor 'chill' i en ny terminal, eller 'node chill.mjs web' for webb-UI:t."
