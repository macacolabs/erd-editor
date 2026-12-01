// Reads CREATE TABLE DDL (MySQL / PostgreSQL, including mysqldump --no-data and pg_dump --schema-only output)
// into a diagram file. Pure (no DOM). Statements it does not model are skipped and reported as warnings.
import type { Column, DiagramFile, Entity, FkAction, Relationship, TableIndex } from "./types";

export interface ImportWarning {
  /** i18n key under `ddl.warn.` */
  code:
    | "skipped"
    | "unparsed"
    | "unknownTable"
    | "unknownColumn"
    | "fkUnknownParent"
    | "fkNotPk"
    | "fkColumnShared"
    | "exprIndex"
    | "generatedColumn"
    | "unsigned"
    | "duplicateTable"
    | "noTables";
  vars?: Record<string, string | number>;
}

export interface ImportResult {
  file: DiagramFile;
  warnings: ImportWarning[];
  /** dialect guessed from quoting and syntax */
  dialect: "mysql" | "postgresql";
}

// ---------------- tokenizer ----------------

type TokKind = "word" | "qident" | "string" | "number" | "punct" | "op";
interface Tok {
  k: TokKind;
  /** unquoted value for qident / string; raw text otherwise */
  v: string;
  start: number;
  end: number;
}

function tokenize(src: string): { toks: Tok[]; backtick: boolean; dollar: boolean } {
  const toks: Tok[] = [];
  let i = 0;
  let backtick = false;
  let dollar = false;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    // psql meta command (\connect …) on its own line
    if (ch === "\\" && (i === 0 || src[i - 1] === "\n")) {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "-" && src[i + 1] === "-") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "#") {
      while (i < n && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const e = src.indexOf("*/", i + 2);
      i = e < 0 ? n : e + 2;
      continue;
    }
    const start = i;
    if (ch === "'" || ((ch === "E" || ch === "e" || ch === "N" || ch === "n") && src[i + 1] === "'")) {
      if (ch !== "'") i++;
      i++;
      let v = "";
      while (i < n) {
        if (src[i] === "'" && src[i + 1] === "'") {
          v += "'";
          i += 2;
        } else if (src[i] === "\\" && i + 1 < n) {
          const nx = src[i + 1];
          v += nx === "n" ? "\n" : nx === "t" ? "\t" : nx === "0" ? "\0" : nx;
          i += 2;
        } else if (src[i] === "'") {
          i++;
          break;
        } else v += src[i++];
      }
      toks.push({ k: "string", v, start, end: i });
      continue;
    }
    if (ch === "$") {
      const m = /^\$([A-Za-z_]\w*)?\$/.exec(src.slice(i));
      if (m) {
        dollar = true;
        const close = src.indexOf(m[0], i + m[0].length);
        const end = close < 0 ? n : close + m[0].length;
        toks.push({ k: "string", v: src.slice(i + m[0].length, close < 0 ? n : close), start, end });
        i = end;
        continue;
      }
    }
    if (ch === "`" || ch === '"') {
      if (ch === "`") backtick = true;
      i++;
      let v = "";
      while (i < n) {
        if (src[i] === ch && src[i + 1] === ch) {
          v += ch;
          i += 2;
        } else if (src[i] === ch) {
          i++;
          break;
        } else v += src[i++];
      }
      toks.push({ k: "qident", v, start, end: i });
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(src[i + 1] ?? ""))) {
      const m = /^(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?/.exec(src.slice(i)) as RegExpExecArray;
      i += m[0].length;
      toks.push({ k: "number", v: m[0], start, end: i });
      continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(ch)) {
      while (i < n && /[\w$\u0080-￿]/.test(src[i])) i++;
      toks.push({ k: "word", v: src.slice(start, i), start, end: i });
      continue;
    }
    if ("(),;.".includes(ch)) {
      toks.push({ k: "punct", v: ch, start, end: ++i });
      continue;
    }
    if (ch === ":" && src[i + 1] === ":") {
      toks.push({ k: "op", v: "::", start, end: (i += 2) });
      continue;
    }
    // any other operator character run
    while (i < n && /[=<>!+\-*/%^&|~:@?]/.test(src[i])) i++;
    if (i === start) i++;
    toks.push({ k: "op", v: src.slice(start, i), start, end: i });
  }
  return { toks, backtick, dollar };
}

function splitStatements(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  let cur: Tok[] = [];
  for (const t of toks) {
    if (t.k === "punct" && t.v === ";") {
      if (cur.length) out.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) out.push(cur);
  return out;
}

// ---------------- statement cursor ----------------

class Cursor {
  toks: Tok[];
  src: string;
  i = 0;
  constructor(toks: Tok[], src: string) {
    this.toks = toks;
    this.src = src;
  }
  get done() {
    return this.i >= this.toks.length;
  }
  peek(o = 0): Tok | undefined {
    return this.toks[this.i + o];
  }
  /** keyword test (unquoted word, case-insensitive) */
  is(word: string, o = 0) {
    const t = this.peek(o);
    return !!t && t.k === "word" && t.v.toUpperCase() === word;
  }
  isP(p: string, o = 0) {
    const t = this.peek(o);
    return !!t && (t.k === "punct" || t.k === "op") && t.v === p;
  }
  accept(...words: string[]) {
    for (let o = 0; o < words.length; o++) if (!this.is(words[o], o)) return false;
    this.i += words.length;
    return true;
  }
  /** accept one of several single keywords */
  acceptOne(...words: string[]) {
    return words.some((w) => this.accept(w));
  }
  acceptP(p: string) {
    if (!this.isP(p)) return false;
    this.i++;
    return true;
  }
  next() {
    return this.toks[this.i++];
  }
  /** identifier (quoted or not) */
  ident(): string | null {
    const t = this.peek();
    if (!t || (t.k !== "word" && t.k !== "qident" && t.k !== "string")) return null;
    this.i++;
    return t.v;
  }
  /** possibly qualified name: a.b → { schema: a, name: b } */
  qname(): { schema: string; name: string } | null {
    const a = this.ident();
    if (a === null) return null;
    if (this.isP(".")) {
      this.i++;
      const b = this.ident();
      if (b !== null) {
        if (this.isP(".")) {
          // db.schema.table: keep the last two
          this.i++;
          const c = this.ident();
          if (c !== null) return { schema: b, name: c };
        }
        return { schema: a, name: b };
      }
    }
    return { schema: "", name: a };
  }
  /** skip a balanced (…) group; returns the inner tokens */
  group(): Tok[] | null {
    if (!this.isP("(")) return null;
    let depth = 0;
    const start = this.i;
    while (!this.done) {
      const t = this.next();
      if (t.k === "punct" && t.v === "(") depth++;
      else if (t.k === "punct" && t.v === ")" && --depth === 0) return this.toks.slice(start + 1, this.i - 1);
    }
    return this.toks.slice(start + 1);
  }
  text(from: Tok, to: Tok) {
    return this.src.slice(from.start, to.end);
  }
}

/** split tokens at top-level commas */
function splitTop(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [];
  let cur: Tok[] = [];
  let depth = 0;
  for (const t of toks) {
    if (t.k === "punct" && t.v === "(") depth++;
    if (t.k === "punct" && t.v === ")") depth--;
    if (depth === 0 && t.k === "punct" && t.v === ",") {
      out.push(cur);
      cur = [];
    } else cur.push(t);
  }
  if (cur.length) out.push(cur);
  return out;
}

const stripOuterParens = (s: string) => {
  let x = s.trim();
  for (;;) {
    if (!(x.startsWith("(") && x.endsWith(")"))) return x;
    // only when the first ( closes at the very end
    let depth = 0;
    let closesAtEnd = true;
    for (let i = 0; i < x.length; i++) {
      if (x[i] === "(") depth++;
      else if (x[i] === ")") depth--;
      if (depth === 0 && i < x.length - 1) {
        closesAtEnd = false;
        break;
      }
    }
    if (!closesAtEnd) return x;
    x = x.slice(1, -1).trim();
  }
};

// ---------------- type mapping ----------------

const SIZE_OK = /^\d+(\s*,\s*\d+)?$/;

/** DDL type text → model type + size (+ auto increment for serial). Unknown types are kept as written. */
export function mapType(raw: string): { type: string; size: string; ai?: boolean; unsigned?: boolean } {
  let t = raw.trim().replace(/\s+/g, " ");
  const unsigned = /\bunsigned\b/i.test(t);
  t = t.replace(/\b(unsigned|signed|zerofill)\b/gi, "").trim();
  const m = /^([A-Za-z_][\w ]*?)\s*(?:\(([^()]*)\))?\s*(with(?:out)? time zone)?\s*(\[\])?$/i.exec(t);
  if (!m || m[4]) return { type: t, size: "", unsigned };
  const base = m[1].trim().toLowerCase();
  const args = (m[2] ?? "").replace(/\s+/g, "");
  const sized = (type: string) => ({ type, size: SIZE_OK.test(args) ? args : "", unsigned });
  switch (base) {
    case "int":
    case "integer":
    case "int4":
    case "mediumint":
      return { type: "INT", size: "", unsigned };
    case "bigint":
    case "int8":
      return { type: "BIGINT", size: "", unsigned };
    case "smallint":
    case "int2":
      return { type: "SMALLINT", size: "", unsigned };
    case "tinyint":
      return args === "1" ? { type: "BOOLEAN", size: "" } : { type: "TINYINT", size: "", unsigned };
    case "serial":
    case "serial4":
      return { type: "INT", size: "", ai: true };
    case "bigserial":
    case "serial8":
      return { type: "BIGINT", size: "", ai: true };
    case "smallserial":
    case "serial2":
      return { type: "SMALLINT", size: "", ai: true };
    case "bool":
    case "boolean":
      return { type: "BOOLEAN", size: "" };
    case "bit":
      return args === "" || args === "1" ? { type: "BOOLEAN", size: "" } : { type: t, size: "" };
    case "varchar":
    case "character varying":
    case "nvarchar":
    case "varchar2":
      return sized("VARCHAR");
    case "char":
    case "character":
    case "bpchar":
    case "nchar":
      return sized("CHAR");
    case "text":
    case "tinytext":
    case "mediumtext":
    case "longtext":
    case "citext":
      return { type: "TEXT", size: "" };
    case "date":
      return { type: "DATE", size: "" };
    case "datetime":
      return { type: "DATETIME", size: "" };
    case "timestamp":
    case "timestamptz":
      // time zone handling is not modeled
      return { type: "TIMESTAMP", size: "" };
    case "decimal":
    case "numeric":
    case "dec":
      return sized("DECIMAL");
    case "float":
    case "real":
    case "float4":
      return { type: "FLOAT", size: base === "float" && SIZE_OK.test(args) ? args : "", unsigned };
    case "double":
    case "double precision":
    case "float8":
      return { type: "FLOAT", size: "53", unsigned };
    case "uuid":
      return { type: "UUID", size: "" };
    case "json":
    case "jsonb":
      return { type: "JSON", size: "" };
    case "blob":
    case "tinyblob":
    case "mediumblob":
    case "longblob":
    case "bytea":
      return { type: "BLOB", size: "" };
    default:
      return { type: t, size: "", unsigned };
  }
}

const ACTIONS: FkAction[] = ["NO ACTION", "RESTRICT", "CASCADE", "SET NULL", "SET DEFAULT"];

// ---------------- parsed model ----------------

interface PCol {
  name: string;
  type: string;
  size: string;
  nn: boolean;
  pk: boolean;
  unique: boolean;
  ai: boolean;
  def?: string;
  comment?: string;
}
interface PFk {
  name?: string;
  cols: string[];
  ref: { schema: string; name: string };
  refCols: string[];
  onDelete?: FkAction;
  onUpdate?: FkAction;
}
interface PTable {
  schema: string;
  name: string;
  cols: PCol[];
  pk: string[];
  uniques: { name?: string; cols: string[] }[];
  checks: { name?: string; expr: string }[];
  indexes: { name?: string; unique: boolean; cols: { name: string; desc: boolean; length?: number }[] }[];
  fks: PFk[];
  comment?: string;
}

const STOP = new Set([
  "NOT", "NULL", "PRIMARY", "UNIQUE", "REFERENCES", "CHECK", "CONSTRAINT", "COMMENT", "AUTO_INCREMENT", "ON",
  "GENERATED", "COLLATE", "CHARACTER", "CHARSET", "DEFAULT", "KEY", "VISIBLE", "INVISIBLE", "STORAGE", "COLUMN_FORMAT",
]);

const NUMERIC_TYPES = new Set(["INT", "BIGINT", "SMALLINT", "TINYINT", "DECIMAL", "FLOAT"]);

/** normalize a DEFAULT expression read from DDL to what the editor would hold */
function normalizeDefault(expr: string, type: string): { value?: string; ai?: boolean } {
  let v = expr.trim();
  if (/^nextval\s*\(/i.test(v)) return { ai: true };
  // drop trailing PostgreSQL casts: 'x'::character varying, (0)::numeric
  for (let prev = ""; prev !== v; ) {
    prev = v;
    v = v.replace(/::\s*("[^"]+"|[A-Za-z_][\w ]*?)(\s*\(\s*\d+(\s*,\s*\d+)?\s*\))?(\[\])?\s*$/i, "").trim();
    v = stripOuterParens(v);
  }
  if (/^NULL$/i.test(v)) return {};
  if (type === "BOOLEAN" && /^b?'?[01]'?$/i.test(v)) return { value: v.replace(/[^01]/g, "") === "1" ? "TRUE" : "FALSE" };
  const q = /^'((?:[^']|'')*)'$/.exec(v);
  if (q) {
    const inner = q[1].replace(/''/g, "'");
    // numeric columns: '0' → 0; text: 'abc' → abc unless the bare text would read as something else
    if (NUMERIC_TYPES.has(type) && /^[+-]?\d+(\.\d+)?$/.test(inner)) return { value: inner };
    if (inner && !/^[+-]?(\d|\.\d)/.test(inner) && !/^(NULL|TRUE|FALSE|CURRENT_\w+|LOCAL\w+)$/i.test(inner) && !/^[\w.]+\s*\([\s\S]*\)$/.test(inner) && !/^\([\s\S]*\)$/.test(inner))
      return { value: inner };
    return { value: v };
  }
  return { value: v };
}

function parseFkActions(c: Cursor, fk: PFk) {
  for (;;) {
    if (c.accept("ON", "DELETE") || c.accept("ON", "UPDATE")) {
      const which = c.peek(-1)?.v.toUpperCase() === "DELETE" ? "onDelete" : "onUpdate";
      let act = "";
      if (c.accept("NO", "ACTION")) act = "NO ACTION";
      else if (c.accept("SET", "NULL")) act = "SET NULL";
      else if (c.accept("SET", "DEFAULT")) act = "SET DEFAULT";
      else act = (c.next()?.v ?? "").toUpperCase();
      if ((ACTIONS as string[]).includes(act) && act !== "NO ACTION") fk[which] = act as FkAction;
    } else if (c.accept("MATCH")) c.next();
    else if (c.accept("NOT", "DEFERRABLE") || c.accept("DEFERRABLE") || c.accept("INITIALLY", "DEFERRED") || c.accept("INITIALLY", "IMMEDIATE") || c.accept("NOT", "VALID")) continue;
    else return;
  }
}

function identList(toks: Tok[], src: string) {
  const out: { name: string; desc: boolean; length?: number; expr?: boolean }[] = [];
  for (const part of splitTop(toks)) {
    const c = new Cursor(part, src);
    const t = c.peek();
    if (!t) continue;
    if (t.k !== "word" && t.k !== "qident") {
      out.push({ name: "", desc: false, expr: true });
      continue;
    }
    const name = c.ident() as string;
    let length: number | undefined;
    if (c.isP("(")) {
      const g = c.group() ?? [];
      if (g.length === 1 && g[0].k === "number") length = Number(g[0].v);
      else {
        out.push({ name, desc: false, expr: true });
        continue;
      }
    }
    // collation / operator class are dropped
    if (c.accept("COLLATE")) c.qname();
    let desc = false;
    if (c.accept("DESC")) desc = true;
    else c.accept("ASC");
    if (c.accept("NULLS")) c.next();
    if (!c.done && !desc) {
      // e.g. lower(x) parsed as name + group, or an operator class
      const rest = c.peek() as Tok;
      if (rest.k === "word" && !c.is("ASC") && !c.is("DESC")) {
        c.next();
        if (c.accept("DESC")) desc = true;
      }
    }
    out.push({ name, desc, ...(length ? { length } : {}) });
  }
  return out;
}

const tkey = (schema: string, name: string) => `${schema.toLowerCase()}.${name.toLowerCase()}`;

/**
 * Parse DDL into a diagram. Entity / column ids start with `idPrefix` (unique per import), so the result can
 * sit next to other entities. Tables are laid out on a simple grid; the editor may run auto layout after.
 */
export function importDdl(src: string, idPrefix = `imp${Date.now().toString(36)}`): ImportResult {
  const { toks, backtick, dollar } = tokenize(src);
  const warnings: ImportWarning[] = [];
  const tables = new Map<string, PTable>();
  const order: string[] = [];
  let pgHints = dollar ? 1 : 0;
  let myHints = backtick ? 1 : 0;
  const skipped = new Map<string, number>();
  const skip = (what: string) => skipped.set(what, (skipped.get(what) ?? 0) + 1);
  /** "public" is PostgreSQL's default schema: imported as no schema */
  const schemaOf = (s: string) => (s.toLowerCase() === "public" ? "" : s);
  const findTable = (q: { schema: string; name: string }) => {
    const exact = tables.get(tkey(schemaOf(q.schema), q.name));
    if (exact) return exact;
    if (!q.schema) {
      const same = [...tables.values()].filter((t) => t.name.toLowerCase() === q.name.toLowerCase());
      if (same.length === 1) return same[0];
    }
    return undefined;
  };
  const colOf = (t: PTable, name: string) => t.cols.find((c) => c.name.toLowerCase() === name.toLowerCase());
  const names = (ts: Tok[]) => identList(ts, src);

  /** table-level constraint or index inside CREATE TABLE / ALTER TABLE ADD. Returns false if not one. */
  function tableConstraint(c: Cursor, t: PTable, viaAlter: boolean): boolean {
    let cname: string | undefined;
    if (c.accept("CONSTRAINT")) cname = c.isP("(") || c.is("PRIMARY") || c.is("UNIQUE") || c.is("FOREIGN") || c.is("CHECK") ? undefined : (c.ident() ?? undefined);
    if (c.accept("PRIMARY", "KEY")) {
      c.accept("USING", "BTREE");
      t.pk = names(c.group() ?? []).map((x) => x.name);
      return true;
    }
    if (c.is("UNIQUE")) {
      c.next();
      c.acceptOne("KEY", "INDEX");
      c.accept("NULLS", "NOT", "DISTINCT");
      let name = cname;
      if (!c.isP("(")) name = c.ident() ?? name;
      c.accept("USING", "BTREE");
      const cols = names(c.group() ?? []);
      if (cols.some((x) => x.expr)) warnings.push({ code: "exprIndex", vars: { table: t.name, name: name ?? "" } });
      else t.uniques.push({ name, cols: cols.map((x) => x.name) });
      return true;
    }
    if (c.accept("FOREIGN", "KEY")) {
      if (!c.isP("(")) c.ident(); // MySQL index name
      const cols = names(c.group() ?? []).map((x) => x.name);
      if (!c.accept("REFERENCES")) return true;
      const ref = c.qname() ?? { schema: "", name: "" };
      const refCols = c.isP("(") ? names(c.group() ?? []).map((x) => x.name) : [];
      const fk: PFk = { name: cname, cols, ref, refCols };
      parseFkActions(c, fk);
      t.fks.push(fk);
      return true;
    }
    if (c.accept("CHECK")) {
      const g = c.group();
      if (g && g.length) t.checks.push({ name: cname, expr: stripOuterParens(c.text(g[0], g[g.length - 1])) });
      return true;
    }
    if (!viaAlter && (c.is("KEY") || c.is("INDEX") || c.is("FULLTEXT") || c.is("SPATIAL"))) {
      const kind = c.next().v.toUpperCase();
      if (kind === "FULLTEXT" || kind === "SPATIAL") {
        c.acceptOne("KEY", "INDEX");
        warnings.push({ code: "skipped", vars: { what: `${kind} INDEX ${c.peek()?.v ?? ""}`.trim() } });
        return true;
      }
      const name = c.isP("(") ? undefined : (c.ident() ?? undefined);
      c.accept("USING", "BTREE");
      const cols = names(c.group() ?? []);
      if (cols.some((x) => x.expr)) warnings.push({ code: "exprIndex", vars: { table: t.name, name: name ?? "" } });
      else t.indexes.push({ name, unique: false, cols: cols.map(({ name, desc, length }) => ({ name, desc, length })) });
      return true;
    }
    if (c.is("EXCLUDE") || c.is("LIKE")) {
      warnings.push({ code: "skipped", vars: { what: `${c.peek()?.v.toUpperCase()} (${t.name})` } });
      return true;
    }
    return cname !== undefined;
  }

  function columnDef(c: Cursor, t: PTable) {
    const name = c.ident() as string;
    // type: words / groups until a column keyword
    const first = c.peek();
    let last = first;
    while (!c.done) {
      const p = c.peek() as Tok;
      if (p.k === "word" && STOP.has(p.v.toUpperCase()) && p !== first) {
        // "character varying", "double precision", "timestamp with time zone" contain no STOP words
        break;
      }
      if (p.k === "punct" && p.v === "(") {
        c.group();
        last = c.peek(-1);
        continue;
      }
      if (p.k === "punct" && p.v === ".") {
        c.next();
        last = c.next();
        continue;
      }
      if (p.k === "word" || (p.k === "op" && p.v === "[") || p.k === "qident") {
        if (p !== first && p.k === "word" && /^(UNSIGNED|SIGNED|ZEROFILL|VARYING|PRECISION|WITH|WITHOUT|TIME|ZONE|ARRAY)$/i.test(p.v) === false) break;
        last = c.next();
        continue;
      }
      break;
    }
    const rawType = first && last ? c.text(first, last) : "";
    const mt = mapType(rawType.replace(/^"|"$/g, ""));
    if (mt.unsigned) warnings.push({ code: "unsigned", vars: { table: t.name, column: name } });
    const col: PCol = { name, type: mt.type, size: mt.size, nn: false, pk: false, unique: false, ai: !!mt.ai };
    while (!c.done) {
      if (c.accept("NOT", "NULL")) col.nn = true;
      else if (c.accept("NULL")) col.nn = false;
      else if (c.accept("PRIMARY", "KEY")) {
        col.pk = true;
        col.nn = true;
      } else if (c.accept("UNIQUE")) {
        c.accept("KEY");
        col.unique = true;
      } else if (c.accept("AUTO_INCREMENT") || c.accept("AUTOINCREMENT")) col.ai = true;
      else if (c.accept("DEFAULT")) {
        const from = c.peek() as Tok;
        let to = from;
        if (c.isP("(")) {
          c.group();
          to = c.peek(-1) as Tok;
        } else {
          c.next();
          to = from;
          // unary sign: DEFAULT -1
          if (from.k === "op" && (from.v === "-" || from.v === "+") && !c.done) to = c.next();
        }
        // function call / cast / operator continuation
        while (!c.done) {
          if (c.isP("(")) {
            c.group();
            to = c.peek(-1) as Tok;
          } else if (c.isP("::")) {
            c.next();
            to = c.next();
            while (c.is("VARYING") || c.is("PRECISION") || c.is("WITHOUT") || c.is("WITH") || c.is("TIME") || c.is("ZONE")) to = c.next();
            if (c.isP("(")) {
              c.group();
              to = c.peek(-1) as Tok;
            }
          } else if ((c.peek() as Tok).k === "op" || c.isP(".")) {
            c.next();
            to = c.next() ?? to;
          } else break;
        }
        const d = normalizeDefault(c.text(from, to), col.type);
        if (d.ai) col.ai = true;
        else col.def = d.value;
      } else if (c.accept("COMMENT")) {
        const s = c.next();
        if (s?.k === "string") col.comment = s.v;
      } else if (c.accept("GENERATED")) {
        if (c.accept("ALWAYS") || c.accept("BY", "DEFAULT")) c.accept("ON", "NULL");
        if (c.accept("AS", "IDENTITY")) {
          col.ai = true;
          if (c.isP("(")) c.group();
        } else {
          c.accept("AS");
          c.group();
          c.acceptOne("STORED", "VIRTUAL");
          warnings.push({ code: "generatedColumn", vars: { table: t.name, column: name } });
        }
      } else if (c.accept("AS")) {
        // MySQL generated column: col type AS (expr)
        c.group();
        c.acceptOne("STORED", "VIRTUAL");
        warnings.push({ code: "generatedColumn", vars: { table: t.name, column: name } });
      } else if (c.accept("REFERENCES")) {
        const ref = c.qname() ?? { schema: "", name: "" };
        const refCols = c.isP("(") ? names(c.group() ?? []).map((x) => x.name) : [];
        const fk: PFk = { cols: [name], ref, refCols };
        parseFkActions(c, fk);
        t.fks.push(fk);
      } else if (c.accept("CHECK")) {
        const g = c.group();
        if (g && g.length) t.checks.push({ expr: stripOuterParens(c.text(g[0], g[g.length - 1])) });
      } else if (c.accept("CONSTRAINT")) c.ident();
      else if (c.accept("COLLATE")) c.qname();
      else if (c.accept("CHARACTER", "SET") || c.accept("CHARSET")) c.ident();
      else if (c.accept("ON", "UPDATE")) {
        c.next();
        if (c.isP("(")) c.group();
      } else if (c.accept("VISIBLE") || c.accept("INVISIBLE")) continue;
      else if (c.accept("COLUMN_FORMAT") || c.accept("STORAGE")) c.next();
      else c.next(); // unknown attribute: ignore
    }
    if (col.pk) t.pk = [name];
    t.cols.push(col);
  }

  function createTable(c: Cursor) {
    c.accept("IF", "NOT", "EXISTS");
    const q = c.qname();
    if (!q) return false;
    const schema = schemaOf(q.schema);
    const key = tkey(schema, q.name);
    if (tables.has(key)) {
      warnings.push({ code: "duplicateTable", vars: { table: q.name } });
      return true;
    }
    const t: PTable = { schema, name: q.name, cols: [], pk: [], uniques: [], checks: [], indexes: [], fks: [] };
    const body = c.group();
    if (!body) {
      warnings.push({ code: "unparsed", vars: { what: `CREATE TABLE ${q.name}` } });
      return true;
    }
    for (const part of splitTop(body)) {
      const pc = new Cursor(part, src);
      if (pc.done) continue;
      if (!tableConstraint(pc, t, false)) {
        pc.i = 0;
        columnDef(pc, t);
      }
    }
    // table options
    while (!c.done) {
      if (c.accept("COMMENT")) {
        c.acceptP("=");
        const s = c.next();
        if (s?.k === "string") t.comment = s.v;
      } else c.next();
    }
    tables.set(key, t);
    order.push(key);
    return true;
  }

  function createIndex(c: Cursor, unique: boolean) {
    c.accept("CONCURRENTLY");
    c.accept("IF", "NOT", "EXISTS");
    const name = c.isP("(") || c.is("ON") ? undefined : (c.qname()?.name ?? undefined);
    if (!c.accept("ON")) return false;
    c.accept("ONLY");
    const tq = c.qname();
    if (!tq) return false;
    const t = findTable(tq);
    if (!t) {
      warnings.push({ code: "unknownTable", vars: { table: tq.name, what: `INDEX ${name ?? ""}`.trim() } });
      return true;
    }
    if (c.accept("USING")) c.next();
    const cols = names(c.group() ?? []);
    if (cols.some((x) => x.expr) || c.is("WHERE")) {
      warnings.push({ code: "exprIndex", vars: { table: t.name, name: name ?? "" } });
      return true;
    }
    t.indexes.push({ name, unique, cols: cols.map(({ name, desc, length }) => ({ name, desc, length })) });
    return true;
  }

  function alterTable(c: Cursor) {
    c.accept("IF", "EXISTS");
    c.accept("ONLY");
    const tq = c.qname();
    if (!tq) return false;
    const t = findTable(tq);
    const parts = splitTop(c.toks.slice(c.i));
    for (const part of parts) {
      const pc = new Cursor(part, src);
      if (pc.is("OWNER") || pc.is("REPLICA") || pc.is("ENABLE") || pc.is("DISABLE") || pc.is("SET") || pc.is("CLUSTER")) continue;
      if (!t) {
        warnings.push({ code: "unknownTable", vars: { table: tq.name, what: "ALTER TABLE" } });
        return true;
      }
      if (pc.accept("ADD")) {
        if (pc.is("COLUMN") || !(pc.is("CONSTRAINT") || pc.is("PRIMARY") || pc.is("UNIQUE") || pc.is("FOREIGN") || pc.is("CHECK") || pc.is("KEY") || pc.is("INDEX"))) {
          pc.accept("COLUMN");
          pc.accept("IF", "NOT", "EXISTS");
          columnDef(pc, t);
          continue;
        }
        if (pc.is("KEY") || pc.is("INDEX")) {
          pc.next();
          const name = pc.isP("(") ? undefined : (pc.ident() ?? undefined);
          const cols = names(pc.group() ?? []);
          if (!cols.some((x) => x.expr)) t.indexes.push({ name, unique: false, cols: cols.map(({ name, desc, length }) => ({ name, desc, length })) });
          continue;
        }
        if (!tableConstraint(pc, t, true)) warnings.push({ code: "unparsed", vars: { what: `ALTER TABLE ${t.name} ${pc.text(part[0], part[part.length - 1])}`.slice(0, 120) } });
        continue;
      }
      if (pc.accept("ALTER")) {
        pc.accept("COLUMN");
        const cn = pc.ident();
        const col = cn ? colOf(t, cn) : undefined;
        if (col && pc.accept("ADD", "GENERATED")) {
          col.ai = true;
          continue;
        }
        if (col && pc.accept("SET", "DEFAULT")) {
          const rest = pc.toks.slice(pc.i);
          if (rest.length) {
            const d = normalizeDefault(pc.text(rest[0], rest[rest.length - 1]), col.type);
            if (d.ai) col.ai = true;
            else col.def = d.value;
          }
          continue;
        }
        if (col && pc.accept("SET", "NOT", "NULL")) {
          col.nn = true;
          continue;
        }
      }
      warnings.push({ code: "unparsed", vars: { what: `ALTER TABLE ${t.name} ${part.length ? pc.text(part[0], part[part.length - 1]) : ""}`.slice(0, 120) } });
    }
    return true;
  }

  function commentOn(c: Cursor) {
    if (c.accept("TABLE")) {
      const q = c.qname();
      const t = q ? findTable(q) : undefined;
      if (t && c.accept("IS")) {
        const s = c.next();
        if (s?.k === "string") t.comment = s.v;
      }
      pgHints++;
      return true;
    }
    if (c.accept("COLUMN")) {
      const parts: string[] = [];
      for (let id = c.ident(); id !== null; id = c.acceptP(".") ? c.ident() : null) parts.push(id);
      if (parts.length >= 2) {
        const cn = parts[parts.length - 1];
        const t = findTable({ schema: parts.length >= 3 ? parts[parts.length - 3] : "", name: parts[parts.length - 2] });
        const col = t ? colOf(t, cn) : undefined;
        if (col && c.accept("IS")) {
          const s = c.next();
          if (s?.k === "string") col.comment = s.v;
        }
      }
      pgHints++;
      return true;
    }
    return false;
  }

  const SILENT = new Set(["SET", "SELECT", "BEGIN", "COMMIT", "START", "USE", "LOCK", "UNLOCK", "INSERT", "DROP", "GRANT", "REVOKE", "ROLLBACK", "DELIMITER", "TRUNCATE", "UPDATE", "DELETE", "ANALYZE", "VACUUM", "REINDEX"]);
  for (const st of splitStatements(toks)) {
    const c = new Cursor(st, src);
    const head = (c.peek()?.v ?? "").toUpperCase();
    if (SILENT.has(head)) continue;
    let ok = false;
    if (c.accept("CREATE")) {
      c.accept("OR", "REPLACE");
      c.acceptOne("GLOBAL", "LOCAL");
      c.acceptOne("TEMPORARY", "TEMP", "UNLOGGED");
      if (c.accept("TABLE")) ok = createTable(c);
      else if (c.accept("UNIQUE", "INDEX")) ok = createIndex(c, true);
      else if (c.accept("INDEX")) ok = createIndex(c, false);
      else if (c.is("SCHEMA") || c.is("DATABASE") || c.is("SEQUENCE") || c.is("EXTENSION")) ok = true;
      else {
        skip(`CREATE ${(c.peek()?.v ?? "").toUpperCase()}`);
        ok = true;
      }
    } else if (c.accept("ALTER")) {
      if (c.accept("TABLE")) ok = alterTable(c);
      else ok = true; // ALTER SEQUENCE / SCHEMA / DATABASE …
    } else if (c.accept("COMMENT", "ON")) ok = commentOn(c) || true;
    if (!ok) warnings.push({ code: "unparsed", vars: { what: c.text(st[0], st[Math.min(st.length - 1, 8)]).slice(0, 120) } });
  }
  for (const [what, n] of skipped) warnings.push({ code: "skipped", vars: { what: n > 1 ? `${what} ×${n}` : what } });

  // ---------------- build the diagram ----------------
  const list = order.map((k) => tables.get(k) as PTable);
  if (list.length === 0) warnings.push({ code: "noTables" });
  let seq = 0;
  const nid = () => `${idPrefix}-${(++seq).toString(36)}`;
  const entityIds = new Map<PTable, string>();
  const colIds = new Map<PCol, string>();
  for (const t of list) {
    entityIds.set(t, nid());
    for (const col of t.cols) colIds.set(col, nid());
  }

  const entities: Entity[] = [];
  const relationships: Relationship[] = [];
  const pgAutoName = (t: PTable, col: string) => `${t.name}_${col}_key`.slice(0, 63).toLowerCase();
  for (const t of list) {
    const pkSet = new Set(t.pk.map((n) => n.toLowerCase()));
    for (const n of t.pk) if (!colOf(t, n)) warnings.push({ code: "unknownColumn", vars: { table: t.name, column: n } });
    const columns: Column[] = t.cols.map((col) => {
      const isPK = pkSet.has(col.name.toLowerCase());
      return {
        id: colIds.get(col) as string,
        name: col.name,
        logicalName: col.comment ?? "",
        type: col.type,
        size: col.size,
        isPK,
        isFK: false,
        isNN: col.nn || isPK,
        isUnique: col.unique && !isPK,
        ...(col.def !== undefined && col.def !== "" ? { defaultValue: col.def } : {}),
        ...(col.ai ? { autoIncrement: true } : {}),
      };
    });
    const byName = (n: string) => columns.find((c) => c.name.toLowerCase() === n.toLowerCase());
    const entity: Entity = {
      id: entityIds.get(t) as string,
      name: t.name,
      logicalName: "",
      description: "",
      color: "#3b82f6",
      columns,
      ...(t.schema ? { schema: t.schema } : {}),
    };
    // table comment: "logical — description" (the format the exporter writes)
    if (t.comment) {
      const [a, ...b] = t.comment.split(" — ");
      entity.logicalName = a.trim();
      entity.description = b.join(" — ").trim();
    }
    // single-column UNIQUE with the name the database gives an inline UNIQUE → the column flag
    const uniques: NonNullable<Entity["uniques"]> = [];
    for (const u of t.uniques) {
      const cols = u.cols.map(byName);
      if (cols.some((c) => !c)) {
        warnings.push({ code: "unknownColumn", vars: { table: t.name, column: u.cols.join(", ") } });
        continue;
      }
      const only = cols.length === 1 ? cols[0] : undefined;
      if (only && (!u.name || u.name.toLowerCase() === only.name.toLowerCase() || u.name.toLowerCase() === pgAutoName(t, only.name))) {
        if (!only.isPK) only.isUnique = true;
        continue;
      }
      uniques.push({ id: nid(), ...(u.name ? { name: u.name } : {}), columnIds: cols.map((c) => (c as Column).id) });
    }
    if (uniques.length) entity.uniques = uniques;
    if (t.checks.length) entity.checks = t.checks.map((ck) => ({ id: nid(), ...(ck.name ? { name: ck.name } : {}), expression: ck.expr }));
    const fkNames = new Set(t.fks.map((f) => f.name?.toLowerCase()).filter(Boolean));
    const indexes: TableIndex[] = [];
    for (const x of t.indexes) {
      // MySQL creates an index for every FK, named after the constraint: not part of the model
      if (!x.unique && x.name && fkNames.has(x.name.toLowerCase())) continue;
      const cols = x.cols.map((ic) => ({ ic, col: byName(ic.name) }));
      if (cols.some((c) => !c.col)) {
        warnings.push({ code: "unknownColumn", vars: { table: t.name, column: x.cols.map((c) => c.name).join(", ") } });
        continue;
      }
      // a unique index on one column with the inline name is the same as the column flag
      indexes.push({
        id: nid(),
        ...(x.name ? { name: x.name } : {}),
        ...(x.unique ? { unique: true } : {}),
        columns: cols.map(({ ic, col }) => ({ columnId: (col as Column).id, ...(ic.desc ? { desc: true } : {}), ...(ic.length ? { length: ic.length } : {}) })),
      });
    }
    if (indexes.length) entity.indexes = indexes;
    entities.push(entity);
  }

  // foreign keys → relationships (the FK must reference the parent's primary key)
  for (const t of list) {
    const child = entities.find((e) => e.id === entityIds.get(t)) as Entity;
    for (const fk of t.fks) {
      const parentT = findTable(fk.ref);
      if (!parentT) {
        warnings.push({ code: "fkUnknownParent", vars: { table: t.name, parent: fk.ref.name } });
        continue;
      }
      const parent = entities.find((e) => e.id === entityIds.get(parentT)) as Entity;
      const pk = parent.columns.filter((c) => c.isPK);
      const refNames = fk.refCols.length ? fk.refCols : pk.map((c) => c.name);
      const refCols = refNames.map((n) => parent.columns.find((c) => c.name.toLowerCase() === n.toLowerCase()));
      const childCols = fk.cols.map((n) => child.columns.find((c) => c.name.toLowerCase() === n.toLowerCase()));
      if (childCols.some((c) => !c) || refCols.some((c) => !c) || childCols.length !== refCols.length) {
        warnings.push({ code: "unknownColumn", vars: { table: t.name, column: fk.cols.join(", ") } });
        continue;
      }
      const refSet = new Set(refCols.map((c) => (c as Column).id));
      if (pk.length === 0 || refSet.size !== pk.length || pk.some((c) => !refSet.has(c.id))) {
        warnings.push({ code: "fkNotPk", vars: { table: t.name, parent: parent.name } });
        continue;
      }
      if (childCols.some((c) => (c as Column).isFK)) {
        warnings.push({ code: "fkColumnShared", vars: { table: t.name, column: fk.cols.join(", ") } });
        continue;
      }
      const relId = nid();
      const cols = childCols as Column[];
      const childPk = child.columns.filter((c) => c.isPK);
      const identifying = cols.every((c) => c.isPK);
      const fkSet = new Set(cols.map((c) => c.id));
      const sameSet = (ids: string[]) => ids.length === fkSet.size && ids.every((id) => fkSet.has(id));
      const one =
        sameSet(childPk.map((c) => c.id)) ||
        (cols.length === 1 && cols[0].isUnique) ||
        (child.uniques ?? []).some((u) => sameSet(u.columnIds));
      const childOptional = cols.some((c) => !c.isNN);
      cols.forEach((c, i) => {
        c.isFK = true;
        c.refEntityId = parent.id;
        c.refColumnId = (refCols[i] as Column).id;
        c.fkRelationshipId = relId;
      });
      const card = one ? "ONE_TO_ONE" : "ONE_TO_MANY";
      const kind = childOptional ? "OPTIONAL" : identifying ? "IDENTIFYING" : "NON_IDENTIFYING";
      relationships.push({
        id: relId,
        sourceId: parent.id,
        targetId: child.id,
        type: `${card}_${kind}` as Relationship["type"],
        parentOptional: true,
        childOptional,
        childCardinality: one ? "one" : "many",
        identifying: identifying && !childOptional,
        ...(fk.onDelete ? { onDelete: fk.onDelete } : {}),
        ...(fk.onUpdate ? { onUpdate: fk.onUpdate } : {}),
      });
    }
  }

  // grid layout (the editor can run auto layout afterwards)
  const perRow = Math.max(1, Math.ceil(Math.sqrt(entities.length)));
  let y = 0;
  const file: DiagramFile = { version: "1.0", entities: [], relationships, memos: [] };
  for (let r = 0; r * perRow < entities.length; r++) {
    const row = entities.slice(r * perRow, (r + 1) * perRow);
    row.forEach((e, i) => file.entities.push({ entity: e, position: { x: i * 320, y } }));
    y += 80 + 26 * Math.max(...row.map((e) => e.columns.length));
  }
  if (/\bAUTO_INCREMENT\b|\bENGINE\s*=/i.test(src)) myHints += 2;
  if (/::|\bSERIAL\b|\bnextval\b|\bIDENTITY\b|\bCOMMENT ON\b/i.test(src)) pgHints += 2;
  return { file, warnings, dialect: pgHints > myHints ? "postgresql" : "mysql" };
}
