// Inbyggd plugin: enkel väderrapport via wttr.in (ingen API-nyckel krävs).
const ICONS = [
  ["sunny", "☀"],
  ["clear", "🌙"],
  ["partly cloudy", "⛅"],
  ["cloudy", "☁"],
  ["overcast", "☁"],
  ["mist", "🌫"],
  ["fog", "🌫"],
  ["heavy rain", "🌧"],
  ["light rain", "🌦"],
  ["rain", "🌧"],
  ["snow", "❄"],
  ["thunder", "⛈"],
];

export default {
  name: "weather",
  description: 'Väder just nu för en ort: args { city: "Stockholm" } (wttr.in, ingen nyckel)',
  run: async (args) => {
    const city = String(args.city ?? "").trim();
    if (!city) throw new Error("weather kräver fältet 'city'.");
    let res;
    try {
      res = await fetch("https://wttr.in/" + encodeURIComponent(city) + "?format=j1&lang=sv", {
        headers: { "user-agent": "ChillAI/1.0" },
        signal: AbortSignal.timeout(12000),
      });
    } catch (err) {
      throw new Error("Kunde inte hämta väder: " + err.message);
    }
    if (!res.ok) throw new Error(`wttr.in svarade HTTP ${res.status} – kontrollera ortsnamnet.`);
    const data = await res.json();
    const cur = data.current_condition?.[0] || {};
    const desc = cur.lang_sv?.[0]?.value || cur.weatherDesc?.[0]?.value || "";
    const area = data.nearest_area?.[0]?.areaName?.[0]?.value || city;
    const icon = ICONS.find(([k]) => desc.toLowerCase().includes(k))?.[1] || "🌡";
    return `${icon} ${area}: ${cur.temp_C ?? "?"}°C (känns som ${cur.FeelsLikeC ?? "?"}°C), ${desc || "okänt väder"} · luftfuktighet ${cur.humidity ?? "?"}% · vind ${cur.windspeedKmph ?? "?"} km/h`;
  },
};
