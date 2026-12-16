#!/usr/bin/env node
// Fristående export: node training\export-dataset.mjs [--min 100]
import path from "node:path";
import { fileURLToPath } from "node:url";
import { exportDataset } from "../lib/training.mjs";

const args = process.argv.slice(2);
const minIndex = args.indexOf("--min");
const minSamples = minIndex >= 0 ? Number(args[minIndex + 1]) : 100;

const stats = await exportDataset({ minSamples });
console.log(`Sessioner:        ${stats.total}`);
console.log(`Användbara:       ${stats.samples}`);
console.log(`Överhoppade:      ${stats.skipped}`);
console.log(`Dataset:          ${stats.outFile}`);
console.log(
  stats.ready
    ? `Redo för finjustering (minst ${minSamples} exempel). Se training\\README.md.`
    : `Behöver minst ${minSamples} exempel innan finjustering är meningsfull (har ${stats.samples}).`
);
