import { concat, keccak256, toBytes, toHex } from "viem";
import type { Flag, Hex, LedgerLine, Statement } from "./types.js";

/** JSON-safe line: bigints become decimal strings. */
export interface ExportLine {
  id: string;
  blockNumber: number;
  timestamp: number;
  txHash: Hex;
  logIndex: number;
  direction: "in" | "out";
  counterparty: Hex;
  amount: string;
  balanceAfter: string;
  via: "direct" | "authorization";
  invoiceId?: string;
}

export interface StatementExport {
  version: 1;
  wallet: Hex;
  fromBlock: number;
  toBlock: number;
  generatedAt: number;
  openingBalance: string;
  closingBalance: string;
  lines: ExportLine[];
  /** keccak256 of each line, same order as `lines`. */
  lineHashes: Hex[];
  /** Merkle root of lineHashes. This is the value that gets anchored on chain. */
  root: Hex;
  flags: Flag[];
}

export interface VerifyResult {
  /** true only when nothing was edited and (if given) the root equals the anchored root. */
  ok: boolean;
  /** Ids of lines whose content no longer matches their published hash. */
  editedLines: string[];
  /** true when `root` equals the Merkle root recomputed from `lineHashes`. */
  rootConsistent: boolean;
  /** true when no anchoredRoot was given, or it equals `root`. */
  matchesAnchor: boolean;
  /** Plain sentences an auditor can read, e.g. "Line 0xabc...:3 was edited after the statement was fingerprinted". Empty when ok. */
  problems: string[];
}

const EMPTY_ROOT: Hex = toHex(0, { size: 32 });
const TUSD8_SCALE = 1_000_000n;
const HEX_RE = /^0x[0-9a-fA-F]+$/;
const BYTES32_HEX_RE = /^0x[0-9a-fA-F]{64}$/;
const DECIMAL_INT_RE = /^-?\d+$/;

const CSV_HEADERS = [
  "id",
  "blockNumber",
  "timestamp",
  "txHash",
  "logIndex",
  "direction",
  "counterparty",
  "amount",
  "balanceAfter",
  "via",
  "invoiceId",
  "lineHash",
] as const;

export function toExportLine(line: LedgerLine): ExportLine {
  const exported: ExportLine = {
    id: line.id,
    blockNumber: line.blockNumber,
    timestamp: line.timestamp,
    txHash: line.txHash,
    logIndex: line.logIndex,
    direction: line.direction,
    counterparty: line.counterparty,
    amount: line.amount.toString(10),
    balanceAfter: line.balanceAfter.toString(10),
    via: line.via,
  };
  if (line.invoiceId !== undefined) {
    exported.invoiceId = line.invoiceId;
  }
  return exported;
}

/** Stable JSON: keys in the fixed order listed in ExportLine, no spaces, `invoiceId` omitted when undefined. */
export function canonicalLine(line: ExportLine): string {
  const ordered: ExportLine = {
    id: line.id,
    blockNumber: line.blockNumber,
    timestamp: line.timestamp,
    txHash: line.txHash,
    logIndex: line.logIndex,
    direction: line.direction,
    counterparty: line.counterparty,
    amount: line.amount,
    balanceAfter: line.balanceAfter,
    via: line.via,
  };
  if (line.invoiceId !== undefined) {
    ordered.invoiceId = line.invoiceId;
  }
  return JSON.stringify(ordered);
}

export function lineHash(line: ExportLine): Hex {
  return keccak256(toBytes(canonicalLine(line)));
}

/** Empty list returns 0x followed by 64 zeros. One hash returns itself. Otherwise pair left+right as keccak256(concat([l, r])); an odd node at the end of a level is carried up unchanged. */
export function merkleRoot(hashes: Hex[]): Hex {
  if (hashes.length === 0) {
    return EMPTY_ROOT;
  }
  let level: Hex[] = [...hashes];
  while (level.length > 1) {
    const next: Hex[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      if (left === undefined) {
        break;
      }
      const right = level[i + 1];
      if (right === undefined) {
        next.push(left);
      } else {
        next.push(keccak256(concat([left, right])));
      }
    }
    level = next;
  }
  return level[0] ?? EMPTY_ROOT;
}

export function exportStatement(s: Statement): StatementExport {
  const lines = [...s.lines]
    .sort((a, b) => a.blockNumber - b.blockNumber || a.logIndex - b.logIndex)
    .map(toExportLine);
  const lineHashes = lines.map(lineHash);
  const root = merkleRoot(lineHashes);
  const flags: Flag[] = s.flags.map((flag) => {
    const copy: Flag = {
      kind: flag.kind,
      severity: flag.severity,
      lineIds: [...flag.lineIds],
      message: flag.message,
    };
    if (flag.invoiceId !== undefined) {
      copy.invoiceId = flag.invoiceId;
    }
    return copy;
  });

  return {
    version: 1,
    wallet: s.wallet,
    fromBlock: s.fromBlock,
    toBlock: s.toBlock,
    generatedAt: s.generatedAt,
    openingBalance: s.openingBalance.toString(10),
    closingBalance: s.closingBalance.toString(10),
    lines,
    lineHashes,
    root,
    flags,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isHexString(value: unknown): value is Hex {
  return typeof value === "string" && HEX_RE.test(value);
}

function isBytes32Hex(value: unknown): value is Hex {
  return typeof value === "string" && BYTES32_HEX_RE.test(value);
}

function isDecimalIntString(value: unknown): value is string {
  return typeof value === "string" && DECIMAL_INT_RE.test(value);
}

function hexEqual(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

function isJsonPrimitive(value: unknown): boolean {
  if (
    value === undefined ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return true;
  }
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  return false;
}

function isHashableLine(value: unknown): value is ExportLine {
  if (!isRecord(value) || typeof value.id !== "string") {
    return false;
  }
  return (
    isJsonPrimitive(value.blockNumber) &&
    isJsonPrimitive(value.timestamp) &&
    isJsonPrimitive(value.txHash) &&
    isJsonPrimitive(value.logIndex) &&
    isJsonPrimitive(value.direction) &&
    isJsonPrimitive(value.counterparty) &&
    isJsonPrimitive(value.amount) &&
    isJsonPrimitive(value.balanceAfter) &&
    isJsonPrimitive(value.via) &&
    isJsonPrimitive(value.invoiceId)
  );
}

function isValidExportLine(line: ExportLine): boolean {
  return (
    typeof line.id === "string" &&
    typeof line.blockNumber === "number" &&
    Number.isFinite(line.blockNumber) &&
    typeof line.timestamp === "number" &&
    Number.isFinite(line.timestamp) &&
    isHexString(line.txHash) &&
    typeof line.logIndex === "number" &&
    Number.isFinite(line.logIndex) &&
    (line.direction === "in" || line.direction === "out") &&
    isHexString(line.counterparty) &&
    isDecimalIntString(line.amount) &&
    isDecimalIntString(line.balanceAfter) &&
    (line.via === "direct" || line.via === "authorization") &&
    (line.invoiceId === undefined || typeof line.invoiceId === "string")
  );
}

function areAllBytes32Hex(values: unknown[]): values is Hex[] {
  return values.every(isBytes32Hex);
}

export function verifyStatement(
  exp: StatementExport,
  anchoredRoot?: Hex,
): VerifyResult {
  try {
    const raw: unknown = exp;
    if (!isRecord(raw)) {
      const matchesAnchor = anchoredRoot === undefined;
      const problems = ["Statement export is malformed: expected an object."];
      if (!matchesAnchor) {
        problems.push("Statement root does not match the anchored root.");
      }
      return {
        ok: false,
        editedLines: [],
        rootConsistent: false,
        matchesAnchor,
        problems,
      };
    }

    const problems: string[] = [];
    const editedLines: string[] = [];

    if (raw.version !== 1) {
      problems.push("Statement export version must be 1.");
    }
    if (!isHexString(raw.wallet)) {
      problems.push("Statement wallet address is invalid.");
    }
    if (
      typeof raw.fromBlock !== "number" ||
      !Number.isFinite(raw.fromBlock) ||
      typeof raw.toBlock !== "number" ||
      !Number.isFinite(raw.toBlock)
    ) {
      problems.push("Statement block range is invalid.");
    }
    if (
      typeof raw.generatedAt !== "number" ||
      !Number.isFinite(raw.generatedAt)
    ) {
      problems.push("Statement generatedAt timestamp is invalid.");
    }
    if (
      !isDecimalIntString(raw.openingBalance) ||
      !isDecimalIntString(raw.closingBalance)
    ) {
      problems.push("Statement opening or closing balance is invalid.");
    }
    if (!Array.isArray(raw.flags)) {
      problems.push("Statement flags must be an array.");
    }

    const rootValue = raw.root;
    const hasValidRoot = isBytes32Hex(rootValue);
    if (!hasValidRoot) {
      problems.push("Statement root is not a valid 32-byte hex hash.");
    }

    const rawHashes = raw.lineHashes;
    let rootConsistent = false;
    if (!Array.isArray(rawHashes)) {
      problems.push("Statement lineHashes must be an array.");
    } else if (!areAllBytes32Hex(rawHashes)) {
      problems.push(
        "Statement lineHashes contains an invalid 32-byte hex hash.",
      );
    } else if (hasValidRoot) {
      const recomputedRoot = merkleRoot(rawHashes);
      rootConsistent = hexEqual(rootValue, recomputedRoot);
      if (!rootConsistent) {
        problems.push(
          "Statement root does not match the Merkle root recomputed from lineHashes.",
        );
      }
    }

    let matchesAnchor = true;
    if (anchoredRoot !== undefined) {
      const rawAnchor: unknown = anchoredRoot;
      if (!isBytes32Hex(rawAnchor)) {
        matchesAnchor = false;
        problems.push("Anchored root is not a valid 32-byte hex hash.");
      } else if (!hasValidRoot || !hexEqual(rootValue, rawAnchor)) {
        matchesAnchor = false;
        problems.push(
          "Statement root does not match the on-chain anchored root.",
        );
      }
    }

    const rawLines = raw.lines;
    if (!Array.isArray(rawLines)) {
      problems.push("Statement lines must be an array.");
    } else if (Array.isArray(rawHashes)) {
      if (rawLines.length !== rawHashes.length) {
        problems.push(
          `Statement has ${rawLines.length} lines but ${rawHashes.length} line hashes.`,
        );
      } else {
        for (let i = 0; i < rawLines.length; i++) {
          const item: unknown = rawLines[i];
          const published: unknown = rawHashes[i];
          if (!isHashableLine(item)) {
            problems.push(`Line at index ${i} is malformed.`);
            continue;
          }
          if (!isBytes32Hex(published)) {
            continue;
          }
          const actual = lineHash(item);
          if (!hexEqual(actual, published)) {
            editedLines.push(item.id);
            problems.push(
              `Line ${item.id} was edited after the statement was fingerprinted.`,
            );
          } else if (!isValidExportLine(item)) {
            problems.push(`Line ${item.id || `#${i}`} has invalid fields.`);
          }
        }
      }
    }

    const ok =
      problems.length === 0 &&
      editedLines.length === 0 &&
      rootConsistent &&
      matchesAnchor;

    return {
      ok,
      editedLines,
      rootConsistent,
      matchesAnchor,
      problems: ok ? [] : problems,
    };
  } catch {
    return {
      ok: false,
      editedLines: [],
      rootConsistent: false,
      matchesAnchor: false,
      problems: ["Statement export is malformed and could not be verified."],
    };
  }
}

function formatTusd8(rawDecimal: string): string {
  const value = BigInt(rawDecimal);
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / TUSD8_SCALE;
  const fraction = (abs % TUSD8_SCALE).toString(10).padStart(6, "0");
  return `${negative ? "-" : ""}${whole.toString(10)}.${fraction}`;
}

function escapeCsvCell(raw: string): string {
  // A cell that starts with = + - @ (or tab/CR) runs as a formula in Excel and Sheets. The invoice id comes from a user's CSV.
  const value = /^[=+\-@\t\r]/.test(raw) && !/^-?\d+(\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/** CSV with a header row; amounts as plain tUSD8 with 6 decimals (e.g. 12.500000); includes the line hash column. Escape quotes and commas properly. */
export function toCsv(exp: StatementExport): string {
  const rows: string[] = [CSV_HEADERS.join(",")];
  for (let i = 0; i < exp.lines.length; i++) {
    const line = exp.lines[i];
    if (line === undefined) {
      continue;
    }
    const hash = exp.lineHashes[i] ?? lineHash(line);
    const cells = [
      line.id,
      String(line.blockNumber),
      String(line.timestamp),
      line.txHash,
      String(line.logIndex),
      line.direction,
      line.counterparty,
      formatTusd8(line.amount),
      formatTusd8(line.balanceAfter),
      line.via,
      line.invoiceId ?? "",
      hash,
    ];
    rows.push(cells.map(escapeCsvCell).join(","));
  }
  return rows.join("\n");
}
