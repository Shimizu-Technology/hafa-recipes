// Rebuild with: node scripts/build-cdc-growth.mjs <folder containing the CDC CSVs> <read date, YYYY-MM-DD>
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [directory, retrieved] = process.argv.slice(2);
if (!directory || !/^\d{4}-\d{2}-\d{2}$/.test(retrieved ?? "")) {
  throw Error("Pass the CSV directory and read date (YYYY-MM-DD).");
}
const names = { weight: "wtage.csv", length: "statage.csv", bmi: "bmiagerev.csv" };
const columns = ["Agemos", "L", "M", "S", "P3", "P10", "P25", "P50", "P75", "P90", "P97"];
const files = {}, sha256 = {}, charts = { boys: {}, girls: {} };

for (const [measure, name] of Object.entries(names)) {
  files[measure] = `https://www.cdc.gov/growthcharts/data/zscore/${name}`;
  const raw = readFileSync(join(directory, name));
  sha256[name] = createHash("sha256").update(raw).digest("hex");
  const [header, ...rows] = raw.toString("utf8").trim().split(/\r?\n/).map(line => line.split(","));
  const indices = columns.map(column => header.indexOf(column));
  if (header[0] !== "Sex" || indices.includes(-1)) throw Error(`${name}: unexpected columns`);

  for (const [sex, code] of [["boys", "1"], ["girls", "2"]]) {
    const values = rows.filter(row => row[0] === code && Number(row[indices[0]]) <= 240)
      .map(row => indices.map(index => row[index]?.trim() ? Number(row[index]) : NaN));
    if (values.length !== 218 || values.some((row, i) => row[0] !== (i === 0 ? 24 : i === 217 ? 240 : 23.5 + i)
      || row.some(value => !Number.isFinite(value)))) throw Error(`${name}: invalid ${sex} data`);
    charts[sex][measure] = values;
  }
}
const source = {
  name: "Centers for Disease Control and Prevention, National Center for Health Statistics, 2000 CDC Growth Charts",
  url: "https://www.cdc.gov/growthcharts/cdc-data-files.htm",
  retrieved, files, sha256,
};
writeFileSync(new URL("../content/cdc_growth.json", import.meta.url), `${JSON.stringify({ source, columns, charts })}\n`);
