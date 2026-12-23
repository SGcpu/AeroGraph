const useColor =
  !process.env.NO_COLOR &&
  process.env.FORCE_COLOR !== "0" &&
  (process.stdout.isTTY || process.env.FORCE_COLOR === "1");

const wrap = (code: string) => (useColor ? code : "");

export const ansi = {
  reset: wrap("\x1b[0m"),
  bold: wrap("\x1b[1m"),
  dim: wrap("\x1b[90m"),
  white: wrap("\x1b[97m"),
  silver: wrap("\x1b[37m"),
  amber: wrap("\x1b[33m"),
  brightAmber: wrap("\x1b[1;33m"),
  green: wrap("\x1b[32m"),
  red: wrap("\x1b[31m")
};

export const icons = {
  dotOn: `${ansi.green}●${ansi.reset}`,
  dotOff: `${ansi.dim}○${ansi.reset}`,
  dotWarn: `${ansi.amber}◆${ansi.reset}`,
  ok: `${ansi.green}✓${ansi.reset}`,
  err: `${ansi.red}✗${ansi.reset}`,
  arrow: `${ansi.amber}▸${ansi.reset}`,
  bullet: `${ansi.dim}•${ansi.reset}`
};

function stripAnsi(input: string): string {
  // eslint-disable-next-line no-control-regex
  return input.replace(/\x1b\[[0-9;]*m/g, "");
}

export function renderBox(title: string, lines: string[], minWidth = 66): string {
  const maxContent = Math.max(
    minWidth,
    stripAnsi(title).length + 4,
    ...lines.map((l) => stripAnsi(l).length + 2)
  );
  const innerWidth = maxContent;
  const titleText = title ? ` ${title} ` : "";
  const titlePad = Math.max(0, innerWidth - stripAnsi(titleText).length - 1);

  const top = `${ansi.dim}╭─${ansi.reset}${ansi.bold}${ansi.white}${titleText}${ansi.reset}${ansi.dim}${"─".repeat(titlePad)}╮${ansi.reset}`;
  const bottom = `${ansi.dim}╰${"─".repeat(innerWidth)}╯${ansi.reset}`;
  const body = lines.map((line) => {
    const visible = stripAnsi(line).length;
    const pad = Math.max(0, innerWidth - visible - 2);
    return `${ansi.dim}│${ansi.reset} ${line}${" ".repeat(pad)} ${ansi.dim}│${ansi.reset}`;
  });

  return [top, ...body, bottom].join("\n");
}

type RGB = readonly [number, number, number];
type PixelKey = "F" | "B" | "N";

// Carbon Monochrome + Signal Amber palette matching the Web Studio and aerorepl CLI.
const LOGO_PALETTE: Record<PixelKey, { rgb: RGB; ansi256: number }> = {
  F: { rgb: [244, 244, 245], ansi256: 255 }, // feathers (zinc-100)
  B: { rgb: [245, 158, 11], ansi256: 214 },  // edges + node cores (signal amber)
  N: { rgb: [63, 63, 70], ansi256: 239 }     // node rings (zinc-700)
};

const GAP = 3;
const MIN_COLS = 24; // below this the graph is no longer readable
const MAX_COLS = 64;
const DEFAULT_MAX_COLS = 48;

// The artwork is stored as shapes (in a 1000x1000 space) and drawn at any size.
const VIEW = { x: 172, y: 224, w: 644, h: 560 };

type Point = readonly [number, number];
type Curve = readonly [Point, Point, Point]; // control 1, control 2, end
type Segment = Point | Curve;

const FEATHERS: Segment[][] = [
  [[810, 227], [590, 322], [[570, 385], [545, 410], [515, 428]], [[580, 420], [630, 412], [668, 402]], [[750, 375], [800, 310], [810, 227]]],
  [[573, 328], [390, 408], [[330, 435], [290, 485], [272, 535]], [[330, 512], [370, 490], [410, 468]], [[500, 440], [550, 400], [573, 328]]],
  [[780, 391], [520, 452], [405, 478], [[470, 505], [560, 515], [630, 514]], [[710, 508], [760, 455], [780, 391]]],
  [[712, 530], [520, 527], [398, 522], [[460, 570], [510, 598], [575, 601]], [[640, 600], [685, 565], [712, 530]]],
  [[612, 636], [500, 600], [415, 575], [320, 610], [332, 680], [420, 650], [[470, 665], [560, 680], [612, 636]]],
  [[517, 705], [430, 655], [357, 688], [[420, 720], [480, 725], [517, 705]]]
];

const NODES: Record<string, Point> = {
  a: [263, 548], b: [380, 490], c: [670, 366], d: [524, 534], e: [437, 648],
  h: [314, 610], t: [198, 757], k: [329, 683]
};
const RINGED = ["a", "b", "c", "d", "e"];
const DOTS = ["h", "t"];
const EDGES = ["bc", "bd", "cd", "de", "ab", "ah", "at", "ht", "tk", "hk", "ke", "hb", "hd", "he", "be"];

function flatten(segments: Segment[]): Point[] {
  const out: Point[] = [];
  for (const seg of segments) {
    if (typeof seg[0] === "number") {
      out.push(seg as Point);
      continue;
    }
    const [c1, c2, end] = seg as Curve;
    const start = out[out.length - 1];
    for (let i = 1; i <= 16; i++) {
      const t = i / 16;
      const u = 1 - t;
      const at = (axis: 0 | 1) =>
        u * u * u * start[axis] + 3 * u * u * t * c1[axis] +
        3 * u * t * t * c2[axis] + t * t * t * end[axis];
      out.push([at(0), at(1)]);
    }
  }
  return out;
}

function inside([x, y]: Point, polygon: Point[]): boolean {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

/** Node sprites change with size so they stay round and don't merge. */
function sprites(cols: number): { ring: string[]; dot: string[] } {
  if (cols >= 58) {
    return {
      ring: ["  NNN  ", " NBBBN ", "NBBBBBN", "NBBBBBN", "NBBBBBN", " NBBBN ", "  NNN  "],
      dot: [" B ", "BBB", " B "]
    };
  }
  if (cols >= 40) {
    return { ring: [" NNN ", "NBBBN", "NBBBN", "NBBBN", " NNN "], dot: [" B ", "BBB", " B "] };
  }
  return { ring: [" N ", "NBN", " N "], dot: ["B"] };
}

function drawLogo(cols: number): string[] {
  const width = cols;
  const height = 2 * Math.round((cols * VIEW.h) / VIEW.w / 2);
  const grid: string[][] = Array.from({ length: height }, () => Array<string>(width).fill("."));
  const put = (x: number, y: number, key: string) => {
    if (x >= 0 && x < width && y >= 0 && y < height) grid[y][x] = key;
  };

  // Feathers: fill a pixel when at least half of its 16 samples are covered.
  for (const polygon of FEATHERS.map(flatten)) {
    // Only visit pixels inside the feather's bounding box.
    const range = (axis: 0 | 1, origin: number, span: number, size: number) => {
      const values = polygon.map((p) => ((p[axis] - origin) / span) * size);
      return [Math.max(0, Math.floor(Math.min(...values))), Math.min(size, Math.ceil(Math.max(...values)))];
    };
    const [left, right] = range(0, VIEW.x, VIEW.w, width);
    const [first, last] = range(1, VIEW.y, VIEW.h, height);
    for (let y = first; y < last; y++) {
      for (let x = left; x < right; x++) {
        let covered = 0;
        for (let i = 0; i < 16; i++) {
          const sx = VIEW.x + ((x + ((i % 4) + 0.5) / 4) / width) * VIEW.w;
          const sy = VIEW.y + ((y + (Math.floor(i / 4) + 0.5) / 4) / height) * VIEW.h;
          if (inside([sx, sy], polygon)) covered++;
        }
        if (covered >= 8) put(x, y, "F");
      }
    }
  }

  const pixel = (name: string): [number, number] => [
    Math.floor(((NODES[name][0] - VIEW.x) / VIEW.w) * width),
    Math.floor(((NODES[name][1] - VIEW.y) / VIEW.h) * height)
  ];

  // Edges: one-pixel Bresenham lines, so they never break apart.
  for (const [from, to] of EDGES) {
    let [x, y] = pixel(from);
    const [x1, y1] = pixel(to);
    const dx = Math.abs(x1 - x);
    const dy = -Math.abs(y1 - y);
    const stepX = x < x1 ? 1 : -1;
    const stepY = y < y1 ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      put(x, y, "B");
      if (x === x1 && y === y1) break;
      const doubled = 2 * error;
      if (doubled >= dy) { error += dy; x += stepX; }
      if (doubled <= dx) { error += dx; y += stepY; }
    }
  }

  const { ring, dot } = sprites(cols);
  const stamp = (name: string, art: string[]) => {
    const [cx, cy] = pixel(name);
    const half = Math.floor(art.length / 2);
    art.forEach((row, j) => {
      [...row].forEach((key, i) => {
        if (key !== " ") put(cx + i - half, cy + j - half, key);
      });
    });
  };
  RINGED.forEach((name) => stamp(name, ring));
  DOTS.forEach((name) => stamp(name, dot));

  return grid.map((row) => row.join(""));
}

/** Largest logo width that fits both limits, or 0 if none is readable. */
function fitLogoCols(width: number, maxRows: number, maxCols: number): number {
  for (let cols = Math.min(maxCols, width - 4); cols >= MIN_COLS; cols--) {
    if (Math.round((cols * VIEW.h) / VIEW.w / 2) <= maxRows) return cols;
  }
  return 0;
}

function wrapText(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function colorCode(key: PixelKey, layer: 38 | 48, truecolor: boolean): string {
  const { rgb, ansi256 } = LOGO_PALETTE[key];
  return truecolor
    ? `\x1b[${layer};2;${rgb.join(";")}m`
    : `\x1b[${layer};5;${ansi256}m`;
}

function supportsTruecolor(): boolean {
  const { COLORTERM = "", TERM = "", TERM_PROGRAM = "", WT_SESSION } = process.env;
  return (
    /truecolor|24bit/i.test(COLORTERM) ||
    /kitty|ghostty|direct/i.test(TERM) ||
    /iTerm\.app|WezTerm|vscode|ghostty/.test(TERM_PROGRAM) ||
    Boolean(WT_SESSION)
  );
}

/** Renders the logo with Unicode half-blocks: two square-ish pixels per cell. */
export function renderPixelLogo(
  cols = DEFAULT_MAX_COLS,
  truecolor = supportsTruecolor()
): string[] {
  const grid = drawLogo(cols);
  const rows: string[] = [];
  for (let y = 0; y < grid.length; y += 2) {
    let line = "";
    for (let x = 0; x < cols; x++) {
      const top = grid[y][x] as PixelKey | ".";
      const bot = grid[y + 1][x] as PixelKey | ".";
      if (top === "." && bot === ".") {
        line += " ";
        continue;
      }
      if (top === bot) {
        line += `${colorCode(top as PixelKey, 38, truecolor)}█`;
      } else if (top === ".") {
        line += `${colorCode(bot as PixelKey, 38, truecolor)}▄`;
      } else if (bot === ".") {
        line += `${colorCode(top, 38, truecolor)}▀`;
      } else {
        line += `${colorCode(top, 38, truecolor)}${colorCode(bot, 48, truecolor)}▀`;
      }
      line += "\x1b[0m";
    }
    rows.push(line);
  }
  return rows;
}

type ImageProtocol = "kitty" | "iterm" | null;

function detectImageProtocol(): ImageProtocol {
  const { TERM = "", TERM_PROGRAM = "", KITTY_WINDOW_ID, TMUX } = process.env;
  // Multiplexers need extra passthrough handling, so use text blocks there.
  if (!process.stdout.isTTY || TMUX || /^(screen|tmux)/.test(TERM)) return null;
  if (KITTY_WINDOW_ID || /kitty|ghostty/i.test(TERM) || TERM_PROGRAM === "ghostty") {
    return "kitty";
  }
  if (TERM_PROGRAM === "iTerm.app" || TERM_PROGRAM === "WezTerm") return "iterm";
  return null;
}

/** Escape sequence that draws the real PNG into a cols x rows cell area. */
function imageSequence(
  protocol: "kitty" | "iterm",
  png: Buffer,
  cols: number,
  rows: number
): string {
  const data = png.toString("base64");
  if (protocol === "iterm") {
    return `\x1b]1337;File=inline=1;size=${png.length};width=${cols};height=${rows};preserveAspectRatio=1:${data}\x07`;
  }
  // Kitty requires payloads split into chunks of at most 4096 bytes.
  const chunks = data.match(/.{1,4096}/g) ?? [];
  return chunks
    .map((chunk, i) => {
      const more = i < chunks.length - 1 ? 1 : 0;
      const control = i === 0
        ? `a=T,f=100,q=2,C=1,c=${cols},r=${rows},m=${more}`
        : `m=${more}`;
      return `\x1b_G${control};${chunk}\x1b\\`;
    })
    .join("");
}

export interface BannerOptions {
  /** Real artwork (aerograph-logo-cli.png) for terminals with inline images. */
  logoPng?: Buffer;
  /** Terminal size; defaults to the current process.stdout size. */
  columns?: number;
  rows?: number;
  /** Largest logo width in columns (24 to 64, default 48). */
  maxLogoCols?: number;
}

/**
 * Sizes the banner to the terminal at the moment it is called.
 * AEROGRAPH_LOGO_SIZE=<24-64> changes the maximum width; 0 hides the logo.
 */
export function renderStudioBanner(version: string, options: BannerOptions = {}): string {
  const title = "AeroGraph Studio";
  const tagline = "Local-first Flight Recorder & Deterministic Replay Studio";
  const services = "Collector · Orchestrator · Replay Proxy · Web UI · aerorepl";

  if (!useColor) {
    return ["", `  ${title} v${version}`, `  ${tagline}`, `  ${services}`, ""].join("\n");
  }

  const width = options.columns ?? (process.stdout.columns || 80);
  const height = options.rows ?? (process.stdout.rows || 30);

  // Text wrapped to a given width, so the terminal never has to break it.
  const textBlock = (limit: number): string[] => {
    const heading = title.length + version.length + 2 <= limit
      ? [`${ansi.bold}${ansi.white}${title}${ansi.reset} ${ansi.amber}v${version}${ansi.reset}`]
      : [`${ansi.bold}${ansi.white}${title}${ansi.reset}`, `${ansi.amber}v${version}${ansi.reset}`];
    return [
      ...heading,
      ...wrapText(tagline, limit).map((t) => `${ansi.silver}${t}${ansi.reset}`),
      ...wrapText(services, limit).map((t) => `${ansi.dim}${t}${ansi.reset}`)
    ];
  };
  // One spare column avoids auto-wrap at the right edge.
  const stackedText = textBlock(Math.max(10, width - 3)).map((text) => `  ${text}`);

  const env = process.env.AEROGRAPH_LOGO_SIZE;
  const requested = env && Number.isFinite(Number(env))
    ? Number(env)
    : options.maxLogoCols ?? DEFAULT_MAX_COLS;
  const maxCols = Math.min(MAX_COLS, Math.floor(requested));

  // Leave room for the prompt and the log lines that follow the banner.
  const cols = fitLogoCols(width, Math.floor(height * 0.65), maxCols);
  if (!cols) return ["", ...stackedText, ""].join("\n");

  const logo = renderPixelLogo(cols);
  const logoRows = logo.length;

  // Beside the logo if there is room for a readable text column, else below.
  const sideWidth = width - (2 + cols + GAP) - 1;
  const sideText = sideWidth >= 28 ? textBlock(sideWidth) : null;
  const sideBySide = sideText !== null && sideText.length <= logoRows;
  const info = sideBySide && sideText ? sideText : [];
  const textTop = Math.floor((logoRows - info.length) / 2);

  const protocol = options.logoPng ? detectImageProtocol() : null;
  if (protocol && options.logoPng) {
    // Reserve space first so scrolling cannot misplace the image or the text.
    const reserve = `${"\n".repeat(logoRows)}\x1b[${logoRows}A`;
    const image = `${reserve}  \x1b7${imageSequence(protocol, options.logoPng, cols, logoRows)}\x1b8\r`;
    const area = Array.from({ length: logoRows }, (_, i) => {
      const text = info[i - textTop];
      return text ? `\x1b[${2 + cols + GAP}C${text}` : "";
    }).join("\n");
    return ["", image + area, ...(sideBySide ? [] : ["", ...stackedText]), ""].join("\n");
  }

  if (!sideBySide) {
    return ["", ...logo.map((row) => `  ${row}`), "", ...stackedText, ""].join("\n");
  }
  return [
    "",
    ...logo.map((row, i) => `  ${row}${" ".repeat(GAP)}${info[i - textTop] ?? ""}`),
    ""
  ].join("\n");
}