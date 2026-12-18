// Inbyggd plugin: skrivbordsavisering när en lång uppgift är klar.
import { spawn } from "node:child_process";

const psEncoded = (script) => Buffer.from(script, "utf16le").toString("base64");
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";

export default {
  name: "notify",
  description: "Visa en skrivbordsavisering: args { title, message } – t.ex. när en lång uppgift är klar",
  run: async (args) => {
    const title = String(args.title || "Chill AI").slice(0, 80);
    const message = String(args.message ?? args.text ?? "Uppgiften är klar!").slice(0, 240);
    if (process.platform === "win32") {
      const script =
        "Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; " +
        "$n = New-Object System.Windows.Forms.NotifyIcon; " +
        "$n.Icon = [System.Drawing.SystemIcons]::Information; $n.Visible = $true; " +
        `$n.ShowBalloonTip(5000, ${psQuote(title)}, ${psQuote(message)}, [System.Windows.Forms.ToolTipIcon]::Info); ` +
        "Start-Sleep -Seconds 6; $n.Dispose()";
      const child = spawn(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", psEncoded(script)],
        { detached: true, stdio: "ignore", windowsHide: true }
      );
      child.unref();
      return `Avisering skickad: ${title} – ${message}`;
    }
    const cmd = process.platform === "darwin" ? "osascript" : "notify-send";
    const argv =
      process.platform === "darwin"
        ? ["-e", `display notification ${JSON.stringify(message)} with title ${JSON.stringify(title)}`]
        : [title, message];
    try {
      const child = spawn(cmd, argv, { detached: true, stdio: "ignore" });
      child.unref();
    } catch {
      throw new Error("Kunde inte visa avisering på den här plattformen.");
    }
    return `Avisering skickad: ${title} – ${message}`;
  },
};
