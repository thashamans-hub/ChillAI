// Inbyggd plugin: koda/avkoda text och räkna kontrollsummor.
import crypto from "node:crypto";

const utf8 = (s) => Buffer.from(String(s), "utf8");

export default {
  name: "codec",
  description: "Koda/avkoda text: base64, url, hex – eller räkna sha256/md5 (args: { op, text })",
  run: async (args) => {
    const op = String(args.op || "").toLowerCase();
    const text = String(args.text ?? "");
    switch (op) {
      case "base64-encode":
        return utf8(text).toString("base64");
      case "base64-decode": {
        const buf = Buffer.from(text.replace(/\s+/g, ""), "base64");
        if (!buf.length && text.trim()) throw new Error("Ogiltig base64-text.");
        return buf.toString("utf8");
      }
      case "url-encode":
        return encodeURIComponent(text);
      case "url-decode":
        return decodeURIComponent(text);
      case "hex-encode":
        return utf8(text).toString("hex");
      case "hex-decode": {
        const hex = text.replace(/\s+/g, "");
        if (!/^[0-9a-f]*$/i.test(hex) || hex.length % 2) throw new Error("Ogiltig hex-sträng.");
        return Buffer.from(hex, "hex").toString("utf8");
      }
      case "sha256":
        return crypto.createHash("sha256").update(text).digest("hex");
      case "md5":
        return crypto.createHash("md5").update(text).digest("hex");
      default:
        throw new Error(
          `Okänt op "${op}" – stöds inte. Använd: base64-encode, base64-decode, url-encode, url-decode, hex-encode, hex-decode, sha256, md5.`
        );
    }
  },
};
