type RGB = readonly [number, number, number];

// "Aero" in crisp zinc-100, "repl" in signal amber to match the Carbon Monochrome + Amber studio.
const SILVER: { rgb: RGB; ansi256: number } = { rgb: [244, 244, 245], ansi256: 255 };
const BLUE: { rgb: RGB; ansi256: number } = { rgb: [245, 158, 11], ansi256: 214 };

const LARGE_FONT: Record<string, string[]> = {
  A: [
    "...####...",
    "..######..",
    ".###..###.",
    ".##....##.",
    "##......##",
    "##......##",
    "##########",
    "##########",
    "##......##",
    "##......##",
    "..........",
    ".........."
  ],
  e: [
    "........",
    "........",
    "........",
    ".######.",
    "##....##",
    "##....##",
    "########",
    "##......",
    "##....##",
    ".######.",
    "........",
    "........"
  ],
  r: [
    ".......",
    ".......",
    ".......",
    "##.####",
    "#######",
    "###....",
    "##.....",
    "##.....",
    "##.....",
    "##.....",
    ".......",
    "......."
  ],
  o: [
    "........",
    "........",
    "........",
    ".######.",
    "##....##",
    "##....##",
    "##....##",
    "##....##",
    "##....##",
    ".######.",
    "........",
    "........"
  ],
  p: [
    "........",
    "........",
    "........",
    "#######.",
    "##....##",
    "##....##",
    "##....##",
    "##....##",
    "##....##",
    "#######.",
    "##......",
    "##......"
  ],
  l: [
    "##..",
    "##..",
    "##..",
    "##..",
    "##..",
    "##..",
    "##..",
    "##..",
    "##..",
    ".###",
    "....",
    "...."
  ]
};

const SMALL_FONT: Record<string, string[]> = {
  A: [
    ".###.",
    "#...#",
    "#...#",
    "#####",
    "#...#",
    "#...#",
    ".....",
    "....."
  ],
  e: [
    "....",
    "....",
    ".##.",
    "#..#",
    "####",
    "#...",
    ".###",
    "...."
  ],
  r: [
    "....",
    "....",
    "#.##",
    "##..",
    "#...",
    "#...",
    "#...",
    "...."
  ],
  o: [
    "....",
    "....",
    ".##.",
    "#..#",
    "#..#",
    "#..#",
    ".##.",
    "...."
  ],
  p: [
    "....",
    "....",
    "###.",
    "#..#",
    "#..#",
    "###.",
    "#...",
    "#..."
  ],
  l: [
    "#.",
    "#.",
    "#.",
    "#.",
    "#.",
    "#.",
    ".#",
    ".."
  ]
};

const WORD = "Aerorepl";
const SPLIT = 4; // letters before this index are "Aero"
const INDENT = 2;

function wordWidth(font: Record<string, string[]>, gap: number): number {
  return [...WORD].reduce((sum, ch) => sum + font[ch][0].length, 0) + gap * (WORD.length - 1);
}

function drawWord(font: Record<string, string[]>, gap: number, truecolor: boolean): string[] {
  const fg = (color: typeof SILVER) =>
    truecolor ? `\x1b[38;2;${color.rgb.join(";")}m` : `\x1b[38;5;${color.ansi256}m`;
  const lines: string[] = [];

  // Two pixel rows become one terminal row using half-block characters.
  for (let y = 0; y < font.A.length; y += 2) {
    let line = " ".repeat(INDENT);
    [...WORD].forEach((letter, index) => {
      const top = font[letter][y];
      const bottom = font[letter][y + 1];
      let cells = "";
      for (let x = 0; x < top.length; x++) {
        const t = top[x] === "#";
        const b = bottom[x] === "#";
        cells += t && b ? "█" : t ? "▀" : b ? "▄" : " ";
      }
      line += `${fg(index < SPLIT ? SILVER : BLUE)}${cells}\x1b[0m`;
      if (index < WORD.length - 1) line += " ".repeat(gap);
    });
    lines.push(line);
  }
  return lines;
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

/** Builds the Aerorepl landing banner, sized to the terminal width. */
export function renderAereplBanner(
  version: string,
  columns: number = process.stdout.columns || 80
): string {
  const useColor =
    !process.env.NO_COLOR &&
    process.env.FORCE_COLOR !== "0" &&
    (Boolean(process.stdout.isTTY) || process.env.FORCE_COLOR === "1");
  const paint = (code: string, text: string) => (useColor ? `${code}${text}\x1b[0m` : text);

  const tagline = "Flight Recorder for Autonomous AI Workflows";
  const textWidth = Math.max(10, columns - INDENT - 1);
  const oneLine = `${tagline} · v${version}`;
  const caption =
    oneLine.length <= textWidth
      ? [`${paint("\x1b[37m", tagline)} ${paint("\x1b[90m", `· v${version}`)}`]
      : [
          ...wrapText(tagline, textWidth).map((t) => paint("\x1b[37m", t)),
          paint("\x1b[90m", `v${version}`)
        ];

  let word = [`${" ".repeat(INDENT)}${paint("\x1b[1m", WORD)}`];
  if (useColor) {
    // Pick the largest lettering that fits with a spare column.
    if (columns > INDENT + wordWidth(LARGE_FONT, 2)) {
      word = drawWord(LARGE_FONT, 2, supportsTruecolor());
    } else if (columns > INDENT + wordWidth(SMALL_FONT, 1)) {
      word = drawWord(SMALL_FONT, 1, supportsTruecolor());
    }
  }

  return ["", ...word, "", ...caption.map((c) => `${" ".repeat(INDENT)}${c}`), ""].join("\n");
}