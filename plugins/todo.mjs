// Inbyggd plugin: att-göra-lista för långa uppgifter, sparad i projektets .chill/todo.json.
import fs from "node:fs/promises";
import path from "node:path";

function fmt(items) {
  if (!items.length) return "(att-göra-listan är tom)";
  return items.map((it, i) => `${it.done ? "[x]" : "[ ]"} ${i + 1}. ${it.text}`).join("\n");
}

async function load(file) {
  try {
    const raw = JSON.parse(await fs.readFile(file, "utf8"));
    if (!Array.isArray(raw.items)) return [];
    return raw.items
      .filter((i) => i && typeof i.text === "string")
      .map((i) => ({ text: i.text, done: Boolean(i.done) }));
  } catch {
    return [];
  }
}

async function save(file, items) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify({ updatedAt: new Date().toISOString(), items }, null, 2), "utf8");
}

export default {
  name: "todo",
  description:
    "Att-göra-lista för långa uppgifter (sparas i .chill/todo.json): action set/add/done/undone/remove/list/clear, items/text, index (1-baserat)",
  run: async (args, ctx) => {
    const root = ctx?.cwd || process.cwd();
    const file = path.join(root, ".chill", "todo.json");
    const action = String(args.action || "list").toLowerCase();
    let items = await load(file);
    const idx = () => {
      const n = Number(args.index ?? args.id);
      if (!Number.isInteger(n) || n < 1 || n > items.length) {
        throw new Error(`Ange index 1–${items.length || 0} för ${action}.`);
      }
      return n - 1;
    };
    if (action === "list") return fmt(items);
    if (action === "set") {
      const list = Array.isArray(args.items) ? args.items : typeof args.text === "string" ? [args.text] : [];
      items = list
        .map((t) => (typeof t === "string" ? { text: t, done: false } : { text: String(t?.text ?? ""), done: Boolean(t?.done) }))
        .filter((t) => t.text.trim());
      await save(file, items);
      return "Att-göra-lista satt:\n" + fmt(items);
    }
    if (action === "add") {
      const list = Array.isArray(args.items) ? args.items : typeof args.text === "string" ? [args.text] : [];
      const added = list
        .map((t) => (typeof t === "string" ? { text: t, done: false } : { text: String(t?.text ?? ""), done: Boolean(t?.done) }))
        .filter((t) => t.text.trim());
      if (!added.length) throw new Error("todo add kräver 'text' eller 'items'.");
      items.push(...added);
      await save(file, items);
      return "Att-göra:\n" + fmt(items);
    }
    if (action === "done" || action === "undone") {
      const i = idx();
      items[i].done = action === "done";
      await save(file, items);
      return "Att-göra:\n" + fmt(items);
    }
    if (action === "remove") {
      const i = idx();
      const [gone] = items.splice(i, 1);
      await save(file, items);
      return `Tog bort "${gone.text}".\n` + fmt(items);
    }
    if (action === "clear") {
      await save(file, []);
      return "Rensade att-göra-listan.";
    }
    throw new Error(`Okänd action "${action}". Använd: set, add, done, undone, remove, list, clear.`);
  },
};
