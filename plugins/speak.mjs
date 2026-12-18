// Inbyggd plugin: läs upp en text högt (Windows SAPI via PowerShell).
import { spawn } from "node:child_process";

export default {
  name: "speak",
  description: "Läs upp en text högt på datorn: args { text } (Windows-röst via SAPI)",
  run: async (args) => {
    const text = String(args.text ?? "").trim();
    if (!text) throw new Error("speak kräver fältet 'text'.");
    if (process.platform === "win32") {
      const safe = text.slice(0, 2000).replace(/'/g, "''");
      const script = `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; $s.Speak('${safe}')`;
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")],
        { detached: true, stdio: "ignore", windowsHide: true }
      );
      child.unref();
      return `Läser upp: ${text.slice(0, 120)}`;
    }
    const cmd = process.platform === "darwin" ? "say" : "espeak";
    try {
      const child = spawn(cmd, [text.slice(0, 2000)], { detached: true, stdio: "ignore" });
      child.unref();
      return `Läser upp: ${text.slice(0, 120)}`;
    } catch {
      throw new Error("Kunde inte läsa upp – saknar talsyntes (say/espeak).");
    }
  },
};
