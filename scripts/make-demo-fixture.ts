import { mkdirSync, writeFileSync } from "node:fs";
import { demoInvoicesCsv, demoStatement } from "../src/demoFixture.js";
mkdirSync("examples", { recursive: true });
writeFileSync("examples/synthetic-statement.json", JSON.stringify(demoStatement(), null, 2));
writeFileSync("examples/synthetic-invoices.csv", demoInvoicesCsv);
console.log("wrote examples/synthetic-statement.json and examples/synthetic-invoices.csv (SYNTHETIC data)");
