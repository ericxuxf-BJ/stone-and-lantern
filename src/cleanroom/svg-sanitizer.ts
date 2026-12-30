import { sanitizeTextField } from "./text-sanitizer.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const ALLOWED_ELEMENTS = new Set([
  "svg",
  "g",
  "defs",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
]);

/**
 * Strict element -> allowed parent container map.
 * Blocks orphan `<tspan>`, `<text>` inside non-rendered/shape elements, and stray shapes inside `<defs>`.
 */
const ALLOWED_PARENTS: Readonly<Record<string, ReadonlySet<string>>> = {
  g: new Set(["svg", "g"]),
  defs: new Set(["svg", "g"]),
  linearGradient: new Set(["svg", "defs", "g"]),
  radialGradient: new Set(["svg", "defs", "g"]),
  stop: new Set(["linearGradient", "radialGradient"]),
  clipPath: new Set(["svg", "defs", "g"]),
  path: new Set(["svg", "g", "clipPath"]),
  circle: new Set(["svg", "g", "clipPath"]),
  ellipse: new Set(["svg", "g", "clipPath"]),
  rect: new Set(["svg", "g", "clipPath"]),
  line: new Set(["svg", "g", "clipPath"]),
  polyline: new Set(["svg", "g", "clipPath"]),
  polygon: new Set(["svg", "g", "clipPath"]),
  text: new Set(["svg", "g"]),
  tspan: new Set(["text", "tspan"]),
};

const STRIPPED_METADATA_ELEMENTS = new Set(["metadata", "title", "desc"]);
const NON_RENDERED_CONTAINERS = new Set(["defs", "clipPath", "linearGradient", "radialGradient", "stop"]);

const ALLOWED_ATTRIBUTES = new Set([
  "xmlns",
  "viewBox",
  "width",
  "height",
  "d",
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "x",
  "y",
  "x1",
  "y1",
  "x2",
  "y2",
  "points",
  "transform",
  "id",
  "offset",
  "gradientUnits",
  "gradientTransform",
  "clip-path",
  "fill",
  "fill-opacity",
  "fill-rule",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "stroke-dasharray",
  "opacity",
  "stop-color",
  "stop-opacity",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
  "letter-spacing",
]);

/**
 * Exact CSS Color 3 / SVG 1.1 named colors (plus `rebeccapurple`).
 * Intentionally excludes `inherit`, `initial`, `unset`, `revert`, `currentcolor`, and arbitrary words.
 */
const SVG_NAMED_COLORS = new Set([
  "aliceblue", "antiquewhite", "aqua", "aquamarine", "azure", "beige", "bisque", "black",
  "blanchedalmond", "blue", "blueviolet", "brown", "burlywood", "cadetblue", "chartreuse",
  "chocolate", "coral", "cornflowerblue", "cornsilk", "crimson", "cyan", "darkblue", "darkcyan",
  "darkgoldenrod", "darkgray", "darkgreen", "darkgrey", "darkkhaki", "darkmagenta",
  "darkolivegreen", "darkorange", "darkorchid", "darkred", "darksalmon", "darkseagreen",
  "darkslateblue", "darkslategray", "darkslategrey", "darkturquoise", "darkviolet", "deeppink",
  "deepskyblue", "dimgray", "dimgrey", "dodgerblue", "firebrick", "floralwhite", "forestgreen",
  "fuchsia", "gainsboro", "ghostwhite", "gold", "goldenrod", "gray", "green", "greenyellow",
  "grey", "honeydew", "hotpink", "indianred", "indigo", "ivory", "khaki", "lavender",
  "lavenderblush", "lawngreen", "lemonchiffon", "lightblue", "lightcoral", "lightcyan",
  "lightgoldenrodyellow", "lightgray", "lightgreen", "lightgrey", "lightpink", "lightsalmon",
  "lightseagreen", "lightskyblue", "lightslategray", "lightslategrey", "lightsteelblue",
  "lightyellow", "lime", "limegreen", "linen", "magenta", "maroon", "mediumaquamarine",
  "mediumblue", "mediumorchid", "mediumpurple", "mediumseagreen", "mediumslateblue",
  "mediumspringgreen", "mediumturquoise", "mediumvioletred", "midnightblue", "mintcream",
  "mistyrose", "moccasin", "navajowhite", "navy", "oldlace", "olive", "olivedrab", "orange",
  "orangered", "orchid", "palegoldenrod", "palegreen", "paleturquoise", "palevioletred",
  "papayawhip", "peachpuff", "peru", "pink", "plum", "powderblue", "purple", "rebeccapurple",
  "red", "rosybrown", "royalblue", "saddlebrown", "salmon", "sandybrown", "seagreen", "seashell",
  "sienna", "silver", "skyblue", "slateblue", "slategray", "slategrey", "snow", "springgreen",
  "steelblue", "tan", "teal", "thistle", "tomato", "turquoise", "violet", "wheat", "white",
  "whitesmoke", "yellow", "yellowgreen",
]);

const ENUM_ATTR_VALUES: Readonly<Record<string, ReadonlySet<string>>> = {
  gradientUnits: new Set(["userSpaceOnUse", "objectBoundingBox"]),
  "fill-rule": new Set(["nonzero", "evenodd"]),
  "stroke-linecap": new Set(["butt", "round", "square"]),
  "stroke-linejoin": new Set(["miter", "round", "bevel"]),
  "text-anchor": new Set(["start", "middle", "end"]),
  "dominant-baseline": new Set([
    "auto",
    "middle",
    "central",
    "hanging",
    "mathematical",
    "alphabetic",
    "ideographic",
    "text-before-edge",
    "text-after-edge",
    "text-top",
    "text-bottom",
  ]),
};

const FONT_WEIGHT_KEYWORDS = new Set(["normal", "bold", "bolder", "lighter"]);
const LARGE_GEOMETRY_ATTRS = new Set(["d", "points"]);
const URL_LOCAL_REF_ATTRS = new Set(["fill", "stroke", "clip-path"]);
const LOCAL_URL_REGEX = /^url\(#([A-Za-z_][A-Za-z0-9_-]{0,63})\)$/;
const DANGEROUS_URI_REGEX = /(?:javascript|vbscript|data|http|https|file|ftp)\s*:/i;
const STRICT_NUMBER_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;
const SVG_ID_REGEX = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const FONT_FAMILY_REGEX = /^[A-Za-z0-9 ,'-]{1,128}$/;

const MAX_ELEMENTS = 2000;
const MAX_DEPTH = 32;
const MAX_CANVAS_DIM = 8192;
const MAX_ASSUMED_RENDER_DIM = 1000;
const MAX_COORD_MAGNITUDE = 100_000;
const MAX_TRANSFORM_LENGTH = 512;
const MAX_PATH_NUMBERS = 32_768;
const MAX_POINTS_NUMBERS = 16_384;
const ROOT_FONT_SIZE_PX = 16;

export interface SvgSanitizeResult {
  readonly ok: boolean;
  readonly svg?: string;
  readonly visibleText?: readonly string[];
  readonly attributeText?: readonly string[];
  readonly notes?: readonly string[];
  readonly error?: string;
}

interface SvgElementNode {
  tag: string;
  attrs: Map<string, string>;
  children: Array<SvgElementNode | string>;
}

/** 2D affine matrix [a, b, c, d, e, f] */
type AffineMatrix = readonly [number, number, number, number, number, number];
const IDENTITY_MATRIX: AffineMatrix = [1, 0, 0, 1, 0, 0];

interface ViewBoxRect {
  readonly minX: number;
  readonly minY: number;
  readonly width: number;
  readonly height: number;
}

interface EffectiveStyle {
  opacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  strokeWidth: number;
  fontSize: number;
  fill: string;
  stroke: string;
  matrix: AffineMatrix;
  insideClipPath: boolean;
}

function multiplyMatrices(m1: AffineMatrix, m2: AffineMatrix): AffineMatrix {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

/**
 * Exact cancellation-free smallest singular value sigma_min of the 2x2 linear submatrix [a c; b d].
 * Prevents shear/anisotropic matrices (e.g. matrix(1, 0, 100, 1, 0, 0)) from hiding microscopic text.
 */
function minScaleOfMatrix(m: AffineMatrix): number {
  const [a, b, c, d] = m;
  const det = Math.abs(a * d - b * c);
  if (!Number.isFinite(det) || det === 0) return 0;
  const p = Math.hypot(a + d, b - c);
  const q = Math.hypot(a - d, b + c);
  const sigmaMax = 0.5 * (p + q);
  if (!Number.isFinite(sigmaMax) || sigmaMax === 0) return 0;
  return det / sigmaMax;
}

function transformPoint(m: AffineMatrix, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/**
 * Strict O(N) sticky linear parser for SVG `transform` and `gradientTransform` lists.
 * Enforces MAX_TRANSFORM_LENGTH to prevent quadratic backtracking or algorithmic DoS.
 */
function parseTransformChain(raw: string): { ok: true; matrix: AffineMatrix } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, matrix: IDENTITY_MATRIX };
  if (trimmed.length > MAX_TRANSFORM_LENGTH) {
    return { ok: false, error: `SVG transform exceeds maximum length (${MAX_TRANSFORM_LENGTH}).` };
  }

  let result: AffineMatrix = IDENTITY_MATRIX;
  const fnRegex = /([a-zA-Z]{1,16})\s*\(([^()]*)\)/y;
  let pos = 0;
  const len = trimmed.length;
  let count = 0;

  while (pos < len) {
    if (count > 0) {
      let sawComma = false;
      while (pos < len) {
        const ch = trimmed[pos]!;
        if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
          pos += 1;
        } else if (ch === "," && !sawComma) {
          sawComma = true;
          pos += 1;
        } else {
          break;
        }
      }
      if (pos >= len) {
        return { ok: false, error: "Malformed trailing SVG transform syntax." };
      }
    }

    fnRegex.lastIndex = pos;
    const match = fnRegex.exec(trimmed);
    if (!match) {
      return { ok: false, error: "Malformed SVG transform syntax." };
    }
    pos = fnRegex.lastIndex;
    count += 1;

    const fnName = match[1]!.toLowerCase();
    const rawArgs = match[2]!
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean);
    const nums = rawArgs.map((tok) => (STRICT_NUMBER_REGEX.test(tok) ? Number.parseFloat(tok) : NaN));
    if (nums.length === 0 || nums.some((n) => !Number.isFinite(n))) {
      return { ok: false, error: `Invalid numeric arguments in SVG transform ${fnName}().` };
    }

    let step: AffineMatrix;
    if (fnName === "matrix") {
      if (nums.length !== 6) return { ok: false, error: "SVG matrix() requires 6 numbers." };
      if (Math.abs(nums[4]!) > MAX_COORD_MAGNITUDE || Math.abs(nums[5]!) > MAX_COORD_MAGNITUDE) {
        return { ok: false, error: "SVG matrix() translation exceeds safe bounds." };
      }
      step = [nums[0]!, nums[1]!, nums[2]!, nums[3]!, nums[4]!, nums[5]!];
    } else if (fnName === "translate") {
      if (nums.length < 1 || nums.length > 2) return { ok: false, error: "SVG translate() requires 1-2 numbers." };
      const tx = nums[0]!;
      const ty = nums[1] ?? 0;
      if (Math.abs(tx) > MAX_COORD_MAGNITUDE || Math.abs(ty) > MAX_COORD_MAGNITUDE) {
        return { ok: false, error: "SVG translate() exceeds safe coordinate bounds." };
      }
      step = [1, 0, 0, 1, tx, ty];
    } else if (fnName === "scale") {
      if (nums.length < 1 || nums.length > 2) return { ok: false, error: "SVG scale() requires 1-2 numbers." };
      const sx = nums[0]!;
      const sy = nums[1] ?? sx;
      if (Math.abs(sx) < 0.1 || Math.abs(sy) < 0.1) {
        return { ok: false, error: "Suspicious near-zero scale transform rejected." };
      }
      step = [sx, 0, 0, sy, 0, 0];
    } else if (fnName === "scalex") {
      if (nums.length !== 1 || Math.abs(nums[0]!) < 0.1) {
        return { ok: false, error: "Suspicious near-zero scaleX transform rejected." };
      }
      step = [nums[0]!, 0, 0, 1, 0, 0];
    } else if (fnName === "scaley") {
      if (nums.length !== 1 || Math.abs(nums[0]!) < 0.1) {
        return { ok: false, error: "Suspicious near-zero scaleY transform rejected." };
      }
      step = [1, 0, 0, nums[0]!, 0, 0];
    } else if (fnName === "rotate") {
      if (nums.length !== 1 && nums.length !== 3) return { ok: false, error: "SVG rotate() requires 1 or 3 numbers." };
      const rad = (nums[0]! * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      if (nums.length === 3) {
        const cx = nums[1]!;
        const cy = nums[2]!;
        if (Math.abs(cx) > MAX_COORD_MAGNITUDE || Math.abs(cy) > MAX_COORD_MAGNITUDE) {
          return { ok: false, error: "SVG rotate() pivot exceeds safe bounds." };
        }
        step = multiplyMatrices(
          multiplyMatrices([1, 0, 0, 1, cx, cy], [cos, sin, -sin, cos, 0, 0]),
          [1, 0, 0, 1, -cx, -cy],
        );
      } else {
        step = [cos, sin, -sin, cos, 0, 0];
      }
    } else if (fnName === "skewx") {
      if (nums.length !== 1) return { ok: false, error: "SVG skewX() requires 1 number." };
      const t = Math.tan((nums[0]! * Math.PI) / 180);
      if (!Number.isFinite(t) || Math.abs(t) > 10) return { ok: false, error: "Extreme skewX() rejected." };
      step = [1, 0, t, 1, 0, 0];
    } else if (fnName === "skewy") {
      if (nums.length !== 1) return { ok: false, error: "SVG skewY() requires 1 number." };
      const t = Math.tan((nums[0]! * Math.PI) / 180);
      if (!Number.isFinite(t) || Math.abs(t) > 10) return { ok: false, error: "Extreme skewY() rejected." };
      step = [1, t, 0, 1, 0, 0];
    } else {
      return { ok: false, error: "Disallowed SVG transform function." };
    }

    result = multiplyMatrices(result, step);
    if (
      !result.every(Number.isFinite) ||
      Math.abs(result[4]) > MAX_COORD_MAGNITUDE ||
      Math.abs(result[5]) > MAX_COORD_MAGNITUDE
    ) {
      return { ok: false, error: "Composed SVG transform exceeds safe coordinate bounds." };
    }
  }

  if (minScaleOfMatrix(result) < 0.1) {
    return { ok: false, error: "Singular or near-zero SVG transform matrix rejected." };
  }
  return { ok: true, matrix: result };
}

/**
 * Strict linear W3C SVG Path BNF validator.
 * Handles implicit repeated commands (M->L, m->l), compact arc flags (e.g. A32 32 0 0180 46),
 * and delimiter-free numbers (M10-20L.5.5) while mathematically forbidding arbitrary words.
 */
function validatePathData(raw: string): string | null {
  const len = raw.length;
  let pos = 0;

  const skipWs = (): void => {
    while (pos < len) {
      const c = raw.charCodeAt(pos);
      if (c === 32 || c === 9 || c === 10 || c === 13) pos += 1;
      else break;
    }
  };

  const skipCommaWs = (): void => {
    skipWs();
    if (pos < len && raw.charCodeAt(pos) === 44) {
      pos += 1;
      skipWs();
    }
  };

  const readNumber = (): number | null => {
    const start = pos;
    if (pos < len && (raw[pos] === "+" || raw[pos] === "-")) pos += 1;
    let digits = 0;
    while (pos < len && raw.charCodeAt(pos) >= 48 && raw.charCodeAt(pos) <= 57) {
      pos += 1;
      digits += 1;
    }
    if (pos < len && raw[pos] === ".") {
      pos += 1;
      while (pos < len && raw.charCodeAt(pos) >= 48 && raw.charCodeAt(pos) <= 57) {
        pos += 1;
        digits += 1;
      }
    }
    if (digits === 0) {
      pos = start;
      return null;
    }
    if (pos < len && (raw[pos] === "e" || raw[pos] === "E")) {
      const expStart = pos;
      pos += 1;
      if (pos < len && (raw[pos] === "+" || raw[pos] === "-")) pos += 1;
      let expDigits = 0;
      while (pos < len && raw.charCodeAt(pos) >= 48 && raw.charCodeAt(pos) <= 57) {
        pos += 1;
        expDigits += 1;
      }
      if (expDigits === 0) {
        pos = expStart;
        return null;
      }
    }
    const num = Number.parseFloat(raw.slice(start, pos));
    if (!Number.isFinite(num) || Math.abs(num) > MAX_COORD_MAGNITUDE) {
      return null;
    }
    return num;
  };

  const readArcFlag = (): boolean => {
    if (pos < len && (raw[pos] === "0" || raw[pos] === "1")) {
      pos += 1;
      return true;
    }
    return false;
  };

  const commandArity = (cmd: string): number => {
    switch (cmd) {
      case "Z":
      case "z":
        return 0;
      case "H":
      case "h":
      case "V":
      case "v":
        return 1;
      case "M":
      case "m":
      case "L":
      case "l":
      case "T":
      case "t":
        return 2;
      case "S":
      case "s":
      case "Q":
      case "q":
        return 4;
      case "C":
      case "c":
        return 6;
      case "A":
      case "a":
        return 7;
      default:
        return -1;
    }
  };

  const canStartNumber = (): boolean => {
    if (pos >= len) return false;
    const ch = raw[pos]!;
    return (ch >= "0" && ch <= "9") || ch === "+" || ch === "-" || ch === ".";
  };

  skipWs();
  if (pos >= len) return null;

  let firstCmd = true;
  let totalNumbers = 0;

  while (pos < len) {
    const cmd = raw[pos]!;
    const arity = commandArity(cmd);
    if (arity === -1) {
      return "Invalid SVG path command syntax in d attribute.";
    }
    if (firstCmd && cmd !== "M" && cmd !== "m") {
      return "SVG path d attribute must begin with moveto (M/m).";
    }
    firstCmd = false;
    pos += 1;
    skipWs();

    if (arity === 0) {
      continue;
    }

    let tuples = 0;
    while (pos < len) {
      if (tuples > 0) {
        const beforeSep = pos;
        skipCommaWs();
        if (!canStartNumber()) {
          // Trailing comma before next command is invalid in SVG Path BNF.
          if (raw.slice(beforeSep, pos).includes(",")) {
            return "Malformed trailing comma in SVG path d attribute.";
          }
          break;
        }
      }

      for (let slot = 0; slot < arity; slot += 1) {
        if (slot > 0) skipCommaWs();
        if ((cmd === "A" || cmd === "a") && (slot === 3 || slot === 4)) {
          if (!readArcFlag()) {
            return "Invalid arc flag in SVG path d attribute.";
          }
        } else {
          const val = readNumber();
          if (val === null) {
            return "Invalid numeric coordinate in SVG path d attribute.";
          }
          if ((cmd === "A" || cmd === "a") && (slot === 0 || slot === 1) && val < 0) {
            return "Negative arc radius in SVG path d attribute.";
          }
        }
        totalNumbers += 1;
        if (totalNumbers > MAX_PATH_NUMBERS) {
          return `SVG path d exceeds maximum coordinate count (${MAX_PATH_NUMBERS}).`;
        }
      }
      tuples += 1;
      skipWs();
      if (pos < len && commandArity(raw[pos]!) !== -1) {
        break;
      }
    }

    if (tuples === 0) {
      return `SVG path command '${cmd}' missing required coordinate arguments.`;
    }
  }

  return null;
}

function validatePointsData(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (!/^[0-9eE.+\-,\s]+$/.test(trimmed)) {
    return "Invalid characters in SVG points attribute.";
  }
  const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
  if (tokens.length > MAX_POINTS_NUMBERS) {
    return `SVG points exceeds maximum coordinate count (${MAX_POINTS_NUMBERS}).`;
  }
  if (tokens.length % 2 !== 0) {
    return "SVG points attribute must contain coordinate pairs.";
  }
  for (const tok of tokens) {
    if (!STRICT_NUMBER_REGEX.test(tok)) {
      return "Invalid numeric value in SVG points attribute.";
    }
    const n = Number.parseFloat(tok);
    if (!Number.isFinite(n) || Math.abs(n) > MAX_COORD_MAGNITUDE) {
      return "SVG points coordinate exceeds safe bounds.";
    }
  }
  return null;
}

function decodeXmlEntities(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  let error: string | null = null;
  const decoded = raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9_-]*);/g, (_match, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const code = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        error = "Invalid hexadecimal XML character reference.";
        return "";
      }
      return String.fromCodePoint(code);
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
        error = "Invalid decimal XML character reference.";
        return "";
      }
      return String.fromCodePoint(code);
    }
    error = "Disallowed named XML entity.";
    return "";
  });

  if (error) {
    return { ok: false, error };
  }
  return { ok: true, value: decoded };
}

function escapeXmlText(raw: string): string {
  return raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeXmlAttr(raw: string): string {
  return escapeXmlText(raw).replace(/"/g, "&quot;");
}

function parseOpacityValue(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.endsWith("%")) {
    const inner = trimmed.slice(0, -1).trim();
    if (!STRICT_NUMBER_REGEX.test(inner)) return NaN;
    const pct = Number.parseFloat(inner);
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : NaN;
  }
  if (!STRICT_NUMBER_REGEX.test(trimmed)) return NaN;
  const num = Number.parseFloat(trimmed);
  return Number.isFinite(num) ? Math.max(0, Math.min(1, num)) : NaN;
}

function parseNonNegativePx(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt)?$/i.exec(trimmed);
  if (!match) return NaN;
  const val = Number.parseFloat(match[1]!);
  if (!Number.isFinite(val) || val < 0) return NaN;
  return match[2] === "pt" ? val * (4 / 3) : val;
}

function parseLengthToken(
  raw: string,
  options: { allowPercent: boolean; allowNegative: boolean; allowRelativeFontUnits?: boolean },
): { value: number; unit: string } | null {
  const trimmed = raw.trim().toLowerCase();
  const unitRe = options.allowRelativeFontUnits
    ? options.allowPercent
      ? "(px|pt|em|rem|%)?"
      : "(px|pt|em|rem)?"
    : options.allowPercent
      ? "(px|pt|%)?"
      : "(px|pt)?";
  const match = new RegExp(`^([+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?)${unitRe}$`, "i").exec(trimmed);
  if (!match) return null;
  const val = Number.parseFloat(match[1]!);
  if (!Number.isFinite(val) || Math.abs(val) > MAX_COORD_MAGNITUDE) return null;
  if (!options.allowNegative && val < 0) return null;
  return { value: val, unit: (match[2] ?? "px").toLowerCase() };
}

function parseFontSizePx(raw: string | undefined, inheritedPx: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|em|rem|%)?$/i.exec(trimmed);
  if (!match) return NaN;
  const value = Number.parseFloat(match[1]!);
  const unit = (match[2] ?? "px").toLowerCase();
  if (!Number.isFinite(value) || value < 0 || value > MAX_CANVAS_DIM) return NaN;
  if (unit === "px") return value;
  if (unit === "pt") return value * (4 / 3);
  if (unit === "em") return value * inheritedPx;
  if (unit === "rem") return value * ROOT_FONT_SIZE_PX;
  if (unit === "%") return (value / 100) * inheritedPx;
  return NaN;
}

function isValidColorChannel(token: string, mode: "rgb" | "hue" | "pct"): boolean {
  const t = token.trim().toLowerCase();
  if (mode === "rgb") {
    const inner = t.endsWith("%") ? t.slice(0, -1) : t;
    return STRICT_NUMBER_REGEX.test(inner) && Number.isFinite(Number.parseFloat(inner));
  }
  if (mode === "hue") {
    const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(deg|rad|grad|turn)?$/i.exec(t);
    return m !== null && Number.isFinite(Number.parseFloat(m[1]!));
  }
  if (!t.endsWith("%")) return false;
  const inner = t.slice(0, -1);
  return STRICT_NUMBER_REGEX.test(inner) && Number.isFinite(Number.parseFloat(inner));
}

/**
 * Extracts effective opacity alpha (0..1) of a strictly validated CSS/SVG color value.
 * Supports hex (#rgb, #rgba, #rrggbb, #rrggbbaa), CSS Color 3 & 4 rgb/rgba/hsl/hsla
 * (with validated channel syntax), transparent, none, exact CSS3/SVG1.1 named colors,
 * and (when allowUrlRef is true) local url(#id) paint servers.
 * Returns NaN for any unrecognized or ambiguous syntax (including inherit/currentcolor).
 */
function parseColorAlpha(colorRaw: string, allowUrlRef = true): number {
  const trimmed = colorRaw.trim();
  const c = trimmed.toLowerCase();
  if (c === "none" || c === "transparent") return 0;
  if (allowUrlRef && LOCAL_URL_REGEX.test(trimmed)) return 1;
  if (SVG_NAMED_COLORS.has(c)) return 1;

  if (/^#[0-9a-f]{3}$/.test(c) || /^#[0-9a-f]{6}$/.test(c)) return 1;
  const hex4 = /^#([0-9a-f]{4})$/.exec(c);
  if (hex4) return Number.parseInt(hex4[1]!.slice(3, 4), 16) / 15;
  const hex8 = /^#([0-9a-f]{8})$/.exec(c);
  if (hex8) return Number.parseInt(hex8[1]!.slice(6, 8), 16) / 255;

  const fnMatch = /^(rgba?|hsla?)\(([^()]+)\)$/.exec(c);
  if (!fnMatch) return NaN;
  const fn = fnMatch[1]!;
  const isRgb = fn.startsWith("rgb");
  const body = fnMatch[2]!.trim();

  const validateTriple = (ch: readonly string[]): boolean => {
    if (ch.length !== 3) return false;
    if (isRgb) {
      return isValidColorChannel(ch[0]!, "rgb") && isValidColorChannel(ch[1]!, "rgb") && isValidColorChannel(ch[2]!, "rgb");
    }
    return isValidColorChannel(ch[0]!, "hue") && isValidColorChannel(ch[1]!, "pct") && isValidColorChannel(ch[2]!, "pct");
  };

  if (body.includes("/")) {
    const slashParts = body.split("/");
    if (slashParts.length !== 2) return NaN;
    const channels = slashParts[0]!.trim().split(/\s+/).filter(Boolean);
    if (!validateTriple(channels)) return NaN;
    const alpha = parseOpacityValue(slashParts[1]);
    return alpha === null ? NaN : alpha;
  }

  if (body.includes(",")) {
    const parts = body.split(",").map((p) => p.trim());
    if (parts.some((p) => p.length === 0)) return NaN;
    if (parts.length === 3) {
      return validateTriple(parts) ? 1 : NaN;
    }
    if (parts.length === 4) {
      if (!validateTriple(parts.slice(0, 3))) return NaN;
      const alpha = parseOpacityValue(parts[3]);
      return alpha === null ? NaN : alpha;
    }
    return NaN;
  }

  const spaceParts = body.split(/\s+/).filter(Boolean);
  if (spaceParts.length === 3) {
    return validateTriple(spaceParts) ? 1 : NaN;
  }
  return NaN;
}

function parseViewBox(raw: string): ViewBoxRect | null {
  const parts = raw.trim().split(/[\s,]+/).filter(Boolean);
  if (parts.length !== 4 || parts.some((p) => !STRICT_NUMBER_REGEX.test(p))) {
    return null;
  }
  const nums = parts.map((p) => Number.parseFloat(p));
  if (
    nums.some((n) => !Number.isFinite(n) || Math.abs(n) > MAX_COORD_MAGNITUDE) ||
    nums[2]! <= 0 ||
    nums[3]! <= 0 ||
    nums[2]! > MAX_COORD_MAGNITUDE ||
    nums[3]! > MAX_COORD_MAGNITUDE
  ) {
    return null;
  }
  return { minX: nums[0]!, minY: nums[1]!, width: nums[2]!, height: nums[3]! };
}

function validateAttributeValue(tag: string, name: string, value: string): string | null {
  if (/^on/i.test(name)) {
    return "Event handler attributes are forbidden.";
  }
  if (!ALLOWED_ATTRIBUTES.has(name)) {
    return `Disallowed attribute on <${tag}>.`;
  }

  if (name === "xmlns") {
    if (tag !== "svg" || value.trim() !== SVG_NS) {
      return `Only xmlns="${SVG_NS}" on root <svg> is allowed.`;
    }
    return null;
  }

  const trimmed = value.trim();
  // Reject CSS backslash escapes (prevents offline CSS parser differentials).
  if (trimmed.includes("\\")) {
    return "Backslash escape sequences are forbidden in SVG attributes.";
  }
  if (DANGEROUS_URI_REGEX.test(trimmed)) {
    return "Disallowed URI scheme in SVG attribute.";
  }
  if (/\burl\s*\(/i.test(trimmed)) {
    if (!URL_LOCAL_REF_ATTRS.has(name) || !LOCAL_URL_REGEX.test(trimmed)) {
      return "Disallowed url(...) reference; only local url(#id) is permitted on fill, stroke, or clip-path.";
    }
  }
  if (/\bexpression\s*\(/i.test(trimmed)) {
    return "Disallowed expression() in SVG attribute.";
  }

  if (name === "id") {
    return SVG_ID_REGEX.test(trimmed) ? null : "Invalid SVG id syntax.";
  }

  if (name === "viewBox") {
    if (tag !== "svg") return "viewBox is only allowed on root <svg>.";
    return parseViewBox(trimmed) ? null : "Invalid SVG viewBox format or bounds.";
  }

  if (name === "width" || name === "height") {
    if (tag === "svg") {
      const parsed = parseNonNegativePx(trimmed);
      if (parsed === null || Number.isNaN(parsed) || parsed <= 0 || parsed > MAX_CANVAS_DIM) {
        return `SVG ${name} exceeds safe canvas bounds (1..${MAX_CANVAS_DIM}).`;
      }
      return null;
    }
    return parseLengthToken(trimmed, { allowPercent: true, allowNegative: false })
      ? null
      : `Invalid SVG ${name} attribute syntax.`;
  }

  if (name === "d") {
    return validatePathData(trimmed);
  }

  if (name === "points") {
    return validatePointsData(trimmed);
  }

  if (name === "transform" || name === "gradientTransform") {
    const parsed = parseTransformChain(trimmed);
    return parsed.ok ? null : parsed.error;
  }

  if (name === "clip-path") {
    if (trimmed.toLowerCase() === "none" || LOCAL_URL_REGEX.test(trimmed)) {
      return null;
    }
    return "Invalid SVG clip-path attribute syntax.";
  }

  if (name === "fill" || name === "stroke") {
    return Number.isNaN(parseColorAlpha(trimmed, true)) ? `Invalid SVG ${name} color syntax.` : null;
  }

  if (name === "stop-color") {
    return Number.isNaN(parseColorAlpha(trimmed, false)) ? "Invalid SVG stop-color syntax." : null;
  }

  if (name === "opacity" || name === "fill-opacity" || name === "stroke-opacity" || name === "stop-opacity") {
    const op = parseOpacityValue(trimmed);
    return op === null || Number.isNaN(op) ? `Invalid SVG ${name} value.` : null;
  }

  if (name === "offset") {
    if (trimmed.endsWith("%")) {
      const inner = trimmed.slice(0, -1).trim();
      if (!STRICT_NUMBER_REGEX.test(inner)) return "Invalid SVG stop offset percentage.";
      const pct = Number.parseFloat(inner);
      return Number.isFinite(pct) && pct >= 0 && pct <= 100 ? null : "SVG stop offset out of range (0%..100%).";
    }
    if (!STRICT_NUMBER_REGEX.test(trimmed)) return "Invalid SVG stop offset number.";
    const num = Number.parseFloat(trimmed);
    return Number.isFinite(num) && num >= 0 && num <= 1 ? null : "SVG stop offset out of range (0..1).";
  }

  if (name === "x" || name === "y") {
    const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 0) return `Empty SVG ${name} attribute.`;
    const maxTokens = tag === "text" || tag === "tspan" ? 64 : 1;
    if (tokens.length > maxTokens) return `Too many coordinates in SVG ${name} attribute.`;
    for (const tok of tokens) {
      if (!parseLengthToken(tok, { allowPercent: true, allowNegative: true, allowRelativeFontUnits: true })) {
        return `Invalid coordinate in SVG ${name} attribute.`;
      }
    }
    return null;
  }

  if (name === "cx" || name === "cy" || name === "x1" || name === "y1" || name === "x2" || name === "y2") {
    return parseLengthToken(trimmed, { allowPercent: true, allowNegative: true, allowRelativeFontUnits: true })
      ? null
      : `Invalid SVG ${name} coordinate syntax.`;
  }

  if (name === "r" || name === "rx" || name === "ry") {
    return parseLengthToken(trimmed, { allowPercent: true, allowNegative: false, allowRelativeFontUnits: true })
      ? null
      : `Invalid SVG ${name} radius syntax.`;
  }

  if (name === "stroke-width") {
    return parseLengthToken(trimmed, { allowPercent: true, allowNegative: false, allowRelativeFontUnits: true })
      ? null
      : "Invalid SVG stroke-width syntax.";
  }

  if (name === "stroke-dasharray") {
    if (trimmed.toLowerCase() === "none") return null;
    const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
    if (tokens.length === 0 || tokens.length > 64) return "Invalid SVG stroke-dasharray length.";
    for (const tok of tokens) {
      if (!parseLengthToken(tok, { allowPercent: true, allowNegative: false, allowRelativeFontUnits: true })) {
        return "Invalid SVG stroke-dasharray value.";
      }
    }
    return null;
  }

  if (name === "font-family") {
    return FONT_FAMILY_REGEX.test(trimmed) ? null : "Invalid SVG font-family syntax.";
  }

  if (name === "font-size") {
    const parsed = parseFontSizePx(trimmed, ROOT_FONT_SIZE_PX);
    return parsed === null || Number.isNaN(parsed) ? "Invalid SVG font-size syntax." : null;
  }

  if (name === "font-weight") {
    const lower = trimmed.toLowerCase();
    if (FONT_WEIGHT_KEYWORDS.has(lower)) return null;
    if (STRICT_NUMBER_REGEX.test(lower)) {
      const n = Number.parseFloat(lower);
      if (Number.isFinite(n) && n >= 1 && n <= 1000) return null;
    }
    return "Invalid SVG font-weight value.";
  }

  if (name === "letter-spacing") {
    if (trimmed.toLowerCase() === "normal") return null;
    const parsed = parseLengthToken(trimmed, {
      allowPercent: false,
      allowNegative: true,
      allowRelativeFontUnits: true,
    });
    if (!parsed) return "Invalid SVG letter-spacing syntax.";
    const approxPx =
      parsed.unit === "em" || parsed.unit === "rem"
        ? parsed.value * ROOT_FONT_SIZE_PX
        : parsed.unit === "pt"
          ? parsed.value * (4 / 3)
          : parsed.value;
    if (approxPx < -2 || approxPx > 50) {
      return "SVG letter-spacing outside safe readable bounds (-2px..50px).";
    }
    return null;
  }

  const allowedEnum = ENUM_ATTR_VALUES[name];
  if (allowedEnum) {
    return allowedEnum.has(trimmed) ? null : `Invalid SVG ${name} enum value.`;
  }

  return null;
}

function serializeNode(node: SvgElementNode): string {
  const attrParts: string[] = [];
  for (const [k, v] of node.attrs.entries()) {
    attrParts.push(`${k}="${escapeXmlAttr(v)}"`);
  }
  const openTag = attrParts.length > 0 ? `<${node.tag} ${attrParts.join(" ")}>` : `<${node.tag}>`;

  if (node.children.length === 0) {
    return attrParts.length > 0 ? `<${node.tag} ${attrParts.join(" ")}/>` : `<${node.tag}/>`;
  }

  const inner = node.children
    .map((child) => (typeof child === "string" ? escapeXmlText(child) : serializeNode(child)))
    .join("");
  return `${openTag}${inner}</${node.tag}>`;
}

function resolveCoordTokens(raw: string | undefined, axisSpan: number | null, fontSizePx: number): number[] {
  if (raw === undefined) return [0];
  const tokens = raw.trim().split(/[\s,]+/).filter(Boolean);
  const out: number[] = [];
  for (const tok of tokens) {
    const parsed = parseLengthToken(tok, {
      allowPercent: true,
      allowNegative: true,
      allowRelativeFontUnits: true,
    });
    if (!parsed) return [NaN];
    if (parsed.unit === "%") {
      out.push(axisSpan !== null ? (parsed.value / 100) * axisSpan : parsed.value);
    } else if (parsed.unit === "em") {
      out.push(parsed.value * fontSizePx);
    } else if (parsed.unit === "rem") {
      out.push(parsed.value * ROOT_FONT_SIZE_PX);
    } else if (parsed.unit === "pt") {
      out.push(parsed.value * (4 / 3));
    } else {
      out.push(parsed.value);
    }
  }
  return out.length > 0 ? out : [0];
}

/**
 * Strict cleanroom static SVG parser and re-serializer implementing SCHEMA.md Section 4 (`cave.svg.v1`).
 * Never throws on user input; always returns `{ ok: false, error }` for invalid/hostile SVGs.
 */
export function sanitizeSvg(rawInput: string): SvgSanitizeResult {
  if (!rawInput.isWellFormed()) {
    return { ok: false, error: "SVG contains ill-formed UTF-16 surrogate code units." };
  }

  const input = rawInput.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  let strippedComments = 0;
  let strippedPis = 0;
  let strippedMetaTags = 0;
  let strippedInvisibleTotal = 0;

  if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(input)) {
    return { ok: false, error: "DOCTYPE and ENTITY declarations are forbidden in cave.svg.v1." };
  }
  if (input.includes("<![CDATA[")) {
    return { ok: false, error: "CDATA sections are forbidden in cave.svg.v1." };
  }

  let pos = 0;
  const len = input.length;
  let elementCount = 0;
  let root: SvgElementNode | null = null;
  const seenIds = new Set<string>();
  const stack: Array<{ node: SvgElementNode | null; tagName: string; stripped: boolean }> = [];

  const skipWhitespace = (): void => {
    while (pos < len && /\s/.test(input[pos]!)) pos += 1;
  };

  while (pos < len) {
    const lt = input.indexOf("<", pos);
    if (lt === -1) {
      if (input.slice(pos).trim().length > 0) {
        return { ok: false, error: "Unexpected text outside root <svg> element." };
      }
      break;
    }

    if (lt > pos) {
      const rawText = input.slice(pos, lt);
      const current = stack[stack.length - 1];
      if (!current) {
        if (rawText.trim().length > 0) {
          return { ok: false, error: "Unexpected text outside root <svg> element." };
        }
      } else if (!current.stripped && current.node) {
        const decoded = decodeXmlEntities(rawText);
        if (!decoded.ok) return { ok: false, error: decoded.error };
        let cleaned: { value: string; strippedInvisibleCount: number };
        try {
          cleaned = sanitizeTextField(decoded.value, { multiline: true, maxLength: 65536 });
        } catch {
          return { ok: false, error: "SVG text node exceeds maximum allowed size or is ill-formed." };
        }
        strippedInvisibleTotal += cleaned.strippedInvisibleCount;
        if (current.node.tag === "text" || current.node.tag === "tspan") {
          current.node.children.push(cleaned.value);
        } else if (cleaned.value.trim().length > 0) {
          return { ok: false, error: "Unexpected character data inside non-text SVG element." };
        }
      }
    }

    pos = lt;

    if (input.startsWith("<!--", pos)) {
      const endComment = input.indexOf("-->", pos + 4);
      if (endComment === -1) return { ok: false, error: "Unterminated XML comment." };
      strippedComments += 1;
      pos = endComment + 3;
      continue;
    }

    if (input.startsWith("<?", pos)) {
      const endPi = input.indexOf("?>", pos + 2);
      if (endPi === -1) return { ok: false, error: "Unterminated XML processing instruction." };
      strippedPis += 1;
      pos = endPi + 2;
      continue;
    }

    if (input.startsWith("<!", pos)) {
      return { ok: false, error: "Disallowed XML declaration in SVG." };
    }

    if (input.startsWith("</", pos)) {
      pos += 2;
      const closeEnd = input.indexOf(">", pos);
      if (closeEnd === -1) return { ok: false, error: "Unterminated closing tag in SVG." };
      const closeTagName = input.slice(pos, closeEnd).trim();
      pos = closeEnd + 1;

      const top = stack.pop();
      if (!top || top.tagName !== closeTagName) {
        return { ok: false, error: "Mismatched closing tag in SVG." };
      }
      continue;
    }

    pos += 1;
    const nameMatch = /^([A-Za-z][A-Za-z0-9:_-]*)/.exec(input.slice(pos));
    if (!nameMatch) return { ok: false, error: "Malformed XML tag name in SVG." };
    const tagName = nameMatch[1]!;
    pos += tagName.length;

    elementCount += 1;
    if (elementCount > MAX_ELEMENTS) {
      return { ok: false, error: `SVG exceeds maximum element count (${MAX_ELEMENTS}).` };
    }

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (pos < len) {
      skipWhitespace();
      if (pos >= len) return { ok: false, error: "Unterminated opening tag in SVG." };
      if (input.startsWith("/>", pos)) {
        selfClosing = true;
        pos += 2;
        break;
      }
      if (input[pos] === ">") {
        pos += 1;
        break;
      }

      const attrNameMatch = /^([A-Za-z_:][A-Za-z0-9:._-]*)/.exec(input.slice(pos));
      if (!attrNameMatch) return { ok: false, error: "Malformed attribute syntax in SVG." };
      const attrName = attrNameMatch[1]!;
      pos += attrName.length;
      skipWhitespace();
      if (input[pos] !== "=") return { ok: false, error: "Missing '=' after SVG attribute." };
      pos += 1;
      skipWhitespace();

      const quote = input[pos];
      if (quote !== '"' && quote !== "'") return { ok: false, error: "SVG attribute value must be quoted." };
      pos += 1;
      const valEnd = input.indexOf(quote, pos);
      if (valEnd === -1) return { ok: false, error: "Unterminated SVG attribute value." };
      const rawAttrVal = input.slice(pos, valEnd);
      pos = valEnd + 1;

      const decodedAttr = decodeXmlEntities(rawAttrVal);
      if (!decodedAttr.ok) return { ok: false, error: decodedAttr.error };

      const maxAttrLen = LARGE_GEOMETRY_ATTRS.has(attrName) ? 65536 : 8192;
      let cleanedAttr: { value: string; strippedInvisibleCount: number };
      try {
        cleanedAttr = sanitizeTextField(decodedAttr.value, { multiline: false, maxLength: maxAttrLen });
      } catch {
        return { ok: false, error: `SVG attribute "${attrName}" exceeds maximum length or is ill-formed.` };
      }
      strippedInvisibleTotal += cleanedAttr.strippedInvisibleCount;

      if (attrs.has(attrName)) return { ok: false, error: "Duplicate attribute on SVG element." };
      attrs.set(attrName, cleanedAttr.value);
    }

    const parentEntry = stack[stack.length - 1];
    const insideStripped = parentEntry?.stripped ?? false;

    if (insideStripped || STRIPPED_METADATA_ELEMENTS.has(tagName.toLowerCase())) {
      if (!insideStripped) strippedMetaTags += 1;
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) return { ok: false, error: "SVG nesting depth exceeds limit." };
        stack.push({ node: null, tagName, stripped: true });
      }
      continue;
    }

    if (!ALLOWED_ELEMENTS.has(tagName)) {
      return { ok: false, error: "Disallowed SVG element." };
    }
    if (stack.length >= MAX_DEPTH) {
      return { ok: false, error: `SVG nesting depth exceeds limit (${MAX_DEPTH}).` };
    }

    for (const [k, v] of attrs.entries()) {
      const attrErr = validateAttributeValue(tagName, k, v);
      if (attrErr) return { ok: false, error: attrErr };
    }

    if (attrs.has("id")) {
      const idVal = attrs.get("id")!;
      if (seenIds.has(idVal)) {
        return { ok: false, error: "Duplicate SVG id attribute." };
      }
      seenIds.add(idVal);
    }

    if (stack.length === 0) {
      if (root !== null) return { ok: false, error: "SVG must contain exactly one root <svg> element." };
      if (tagName !== "svg") return { ok: false, error: "SVG root element must be <svg>." };
      attrs.set("xmlns", SVG_NS);
    } else if (tagName === "svg") {
      return { ok: false, error: "Nested <svg> elements are not permitted in cave.svg.v1." };
    } else {
      const parentTag = parentEntry?.node?.tag;
      const allowedParents = ALLOWED_PARENTS[tagName];
      if (!parentTag || !allowedParents || !allowedParents.has(parentTag)) {
        return { ok: false, error: `SVG element <${tagName}> is not permitted inside <${parentTag ?? "root"}>.` };
      }
    }

    const node: SvgElementNode = { tag: tagName, attrs, children: [] };
    if (!parentEntry) {
      root = node;
    } else if (parentEntry.node) {
      parentEntry.node.children.push(node);
    }

    if (!selfClosing) {
      stack.push({ node, tagName, stripped: false });
    }
  }

  if (stack.length > 0) return { ok: false, error: "Unclosed SVG element." };
  if (!root) return { ok: false, error: "Empty SVG document: root <svg> element is required." };

  // Collect paint server (gradient) IDs, clipPath IDs, and invisible gradients across entire AST (supports forward refs).
  const definedGradientIds = new Set<string>();
  const definedClipPathIds = new Set<string>();
  const invisiblePaintIds = new Set<string>();
  const attributeText: string[] = [];

  function collectDefinitions(node: SvgElementNode): void {
    const idAttr = node.attrs.get("id");
    if (idAttr) {
      attributeText.push(idAttr);
      const foldedId = idAttr.replace(/[_-]+/g, " ").trim();
      if (foldedId && foldedId !== idAttr) attributeText.push(foldedId);
    }
    const fontFamilyAttr = node.attrs.get("font-family");
    if (fontFamilyAttr) {
      attributeText.push(fontFamilyAttr);
      const foldedFont = fontFamilyAttr.replace(/[_-]+/g, " ").trim();
      if (foldedFont && foldedFont !== fontFamilyAttr) attributeText.push(foldedFont);
    }

    if ((node.tag === "linearGradient" || node.tag === "radialGradient") && idAttr) {
      definedGradientIds.add(idAttr);
      const stops = node.children.filter((c): c is SvgElementNode => typeof c !== "string" && c.tag === "stop");
      if (stops.length === 0) {
        invisiblePaintIds.add(idAttr);
      } else {
        const allHidden = stops.every((s) => {
          const stopOp = parseOpacityValue(s.attrs.get("stop-opacity")) ?? 1;
          const stopColorAlpha = s.attrs.has("stop-color") ? parseColorAlpha(s.attrs.get("stop-color")!, false) : 1;
          return Number.isNaN(stopOp) || Number.isNaN(stopColorAlpha) || stopOp * stopColorAlpha < 0.05;
        });
        if (allHidden) invisiblePaintIds.add(idAttr);
      }
    } else if (node.tag === "clipPath" && idAttr) {
      definedClipPathIds.add(idAttr);
    }

    for (const child of node.children) {
      if (typeof child !== "string") collectDefinitions(child);
    }
  }
  collectDefinitions(root);

  // Compute root viewport scaling factor (capped at MAX_ASSUMED_RENDER_DIM to match CSS max-width: 100%).
  const viewBox = root.attrs.has("viewBox") ? parseViewBox(root.attrs.get("viewBox")!) : null;
  let rootScale = 1;
  if (viewBox) {
    const rootW = root.attrs.has("width") ? parseNonNegativePx(root.attrs.get("width")) : null;
    const rootH = root.attrs.has("height") ? parseNonNegativePx(root.attrs.get("height")) : null;
    if (rootW !== null && rootH !== null && rootW > 0 && rootH > 0) {
      const cappedW = Math.min(rootW, MAX_ASSUMED_RENDER_DIM);
      const cappedH = Math.min(rootH, MAX_ASSUMED_RENDER_DIM);
      rootScale = Math.min(cappedW / viewBox.width, cappedH / viewBox.height);
    } else {
      rootScale = Math.min(1, MAX_ASSUMED_RENDER_DIM / Math.max(viewBox.width, viewBox.height));
    }
  }

  // Pass 2: verify url(#id) referential integrity, visibility invariants across all <text>/<tspan>,
  // forbid clip-path on text or its ancestors, compose full 2D affine transforms, and extract logical text.
  const visibleText: string[] = [];

  function inspectNode(
    node: SvgElementNode,
    inherited: EffectiveStyle,
    inNonRenderedContainer: boolean,
    activeTextBuffer: string[] | null,
  ): string | null {
    // Verify url(#id) paint & clipPath target types strictly exist.
    for (const paintAttr of ["fill", "stroke"] as const) {
      const val = node.attrs.get(paintAttr);
      if (val) {
        const ref = LOCAL_URL_REGEX.exec(val.trim());
        if (ref && !definedGradientIds.has(ref[1]!)) {
          return `Dangling or non-gradient url(#id) reference on SVG ${paintAttr}.`;
        }
      }
    }
    const clipAttr = node.attrs.get("clip-path");
    let hasActiveClip = false;
    if (clipAttr && clipAttr.trim().toLowerCase() !== "none") {
      const ref = LOCAL_URL_REGEX.exec(clipAttr.trim());
      if (!ref || !definedClipPathIds.has(ref[1]!)) {
        return "Dangling or invalid url(#id) reference on SVG clip-path.";
      }
      hasActiveClip = true;
    }

    const insideNonRendered = inNonRenderedContainer || NON_RENDERED_CONTAINERS.has(node.tag);
    if (insideNonRendered && (node.tag === "text" || node.tag === "tspan")) {
      return "Hidden SVG text rejected: <text>/<tspan> is forbidden inside non-rendered containers.";
    }

    const nextInsideClip = inherited.insideClipPath || hasActiveClip;
    if (nextInsideClip && (node.tag === "text" || node.tag === "tspan")) {
      return "Hidden SVG text rejected: clip-path is not permitted on text or its ancestors.";
    }

    const rawOpacity = parseOpacityValue(node.attrs.get("opacity"));
    if (rawOpacity !== null && Number.isNaN(rawOpacity)) return "Invalid opacity attribute on SVG element.";

    const rawFillOpacity = parseOpacityValue(node.attrs.get("fill-opacity"));
    if (rawFillOpacity !== null && Number.isNaN(rawFillOpacity)) return "Invalid fill-opacity attribute on SVG element.";

    const rawStrokeOpacity = parseOpacityValue(node.attrs.get("stroke-opacity"));
    if (rawStrokeOpacity !== null && Number.isNaN(rawStrokeOpacity)) return "Invalid stroke-opacity attribute on SVG element.";

    let rawStrokeWidth: number | null = null;
    if (node.attrs.has("stroke-width")) {
      const parsedSw = parseLengthToken(node.attrs.get("stroke-width")!, {
        allowPercent: true,
        allowNegative: false,
        allowRelativeFontUnits: true,
      });
      if (!parsedSw) return "Invalid stroke-width attribute on SVG element.";
      if (parsedSw.unit === "%") {
        const span = viewBox ? Math.hypot(viewBox.width, viewBox.height) / Math.SQRT2 : 100;
        rawStrokeWidth = (parsedSw.value / 100) * span;
      } else if (parsedSw.unit === "em") {
        rawStrokeWidth = parsedSw.value * inherited.fontSize;
      } else if (parsedSw.unit === "rem") {
        rawStrokeWidth = parsedSw.value * ROOT_FONT_SIZE_PX;
      } else if (parsedSw.unit === "pt") {
        rawStrokeWidth = parsedSw.value * (4 / 3);
      } else {
        rawStrokeWidth = parsedSw.value;
      }
    }

    const rawFontSize = parseFontSizePx(node.attrs.get("font-size"), inherited.fontSize);
    if (rawFontSize !== null && Number.isNaN(rawFontSize)) return "Invalid font-size attribute on SVG element.";

    let nextMatrix = inherited.matrix;
    if (node.attrs.has("transform")) {
      const parsed = parseTransformChain(node.attrs.get("transform")!);
      if (!parsed.ok) return parsed.error;
      nextMatrix = multiplyMatrices(inherited.matrix, parsed.matrix);
      if (
        !nextMatrix.every(Number.isFinite) ||
        Math.abs(nextMatrix[4]) > MAX_COORD_MAGNITUDE ||
        Math.abs(nextMatrix[5]) > MAX_COORD_MAGNITUDE
      ) {
        return "Hidden SVG content rejected: composed transform translation exceeds bounds.";
      }
      if (minScaleOfMatrix(nextMatrix) < 0.1) {
        return "Hidden SVG content rejected: composed transform scale < 0.1.";
      }
    }

    const current: EffectiveStyle = {
      opacity: inherited.opacity * (rawOpacity ?? 1),
      fillOpacity: rawFillOpacity ?? inherited.fillOpacity,
      strokeOpacity: rawStrokeOpacity ?? inherited.strokeOpacity,
      strokeWidth: rawStrokeWidth ?? inherited.strokeWidth,
      fontSize: rawFontSize ?? inherited.fontSize,
      fill: node.attrs.get("fill") ?? inherited.fill,
      stroke: node.attrs.get("stroke") ?? inherited.stroke,
      matrix: nextMatrix,
      insideClipPath: nextInsideClip,
    };

    if (node.tag === "text" || node.tag === "tspan") {
      const xs = resolveCoordTokens(node.attrs.get("x"), viewBox?.width ?? null, current.fontSize);
      const ys = resolveCoordTokens(node.attrs.get("y"), viewBox?.height ?? null, current.fontSize);
      const pairCount = Math.max(xs.length, ys.length);
      for (let i = 0; i < pairCount; i += 1) {
        const px = xs[Math.min(i, xs.length - 1)]!;
        const py = ys[Math.min(i, ys.length - 1)]!;
        if (!Number.isFinite(px) || !Number.isFinite(py)) {
          return "Hidden SVG text rejected: invalid text coordinate.";
        }
        const [tx, ty] = transformPoint(current.matrix, px, py);
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || Math.abs(tx) > MAX_COORD_MAGNITUDE || Math.abs(ty) > MAX_COORD_MAGNITUDE) {
          return "Hidden SVG text rejected: off-canvas coordinate exceeds bounds.";
        }
        if (viewBox) {
          const marginX = Math.max(viewBox.width * 0.25, 32);
          const marginY = Math.max(viewBox.height * 0.25, 32);
          if (
            tx < viewBox.minX - marginX ||
            tx > viewBox.minX + viewBox.width + marginX ||
            ty < viewBox.minY - marginY ||
            ty > viewBox.minY + viewBox.height + marginY
          ) {
            return "Hidden SVG text rejected: transformed text position lies outside viewBox.";
          }
        }
      }
    }

    const isTextRoot = node.tag === "text" && activeTextBuffer === null;
    const textBuffer = isTextRoot ? [] : activeTextBuffer;

    for (const child of node.children) {
      if (typeof child === "string") {
        if (child.trim().length > 0) {
          if (node.tag !== "text" && node.tag !== "tspan") {
            return "Unexpected character data inside non-text SVG element.";
          }
          const composedScale = minScaleOfMatrix(current.matrix) * rootScale;
          const effectiveFontSize = current.fontSize * composedScale;
          if (effectiveFontSize < 4) {
            return "Hidden SVG text rejected: effective font-size < 4.";
          }

          const fillRefMatch = LOCAL_URL_REGEX.exec(current.fill.trim());
          const fillAlpha =
            fillRefMatch && invisiblePaintIds.has(fillRefMatch[1]!)
              ? 0
              : parseColorAlpha(current.fill, true);
          if (Number.isNaN(fillAlpha)) {
            return "Unsupported SVG fill color syntax on text.";
          }

          const strokeRefMatch = LOCAL_URL_REGEX.exec(current.stroke.trim());
          const strokeAlpha =
            strokeRefMatch && invisiblePaintIds.has(strokeRefMatch[1]!)
              ? 0
              : parseColorAlpha(current.stroke, true);
          if (Number.isNaN(strokeAlpha)) {
            return "Unsupported SVG stroke color syntax on text.";
          }

          const effectiveFillAlpha = current.opacity * current.fillOpacity * fillAlpha;
          const effectiveStrokeWidth = current.strokeWidth * composedScale;
          const effectiveStrokeVisible =
            current.stroke.trim().toLowerCase() !== "none" &&
            effectiveStrokeWidth >= 1 &&
            current.opacity * current.strokeOpacity * strokeAlpha >= 0.05;

          if (effectiveFillAlpha < 0.05 && !effectiveStrokeVisible) {
            return "Hidden SVG text rejected: effective rendered alpha < 0.05 or hairline stroke.";
          }
        }
        // Structural guarantee: every non-empty text node is always captured into visibleText.
        if (textBuffer !== null) {
          textBuffer.push(child);
        } else if (child.trim().length > 0) {
          visibleText.push(child.trim());
        }
      } else {
        const err = inspectNode(child, current, insideNonRendered, textBuffer);
        if (err) return err;
      }
    }

    if (isTextRoot && textBuffer !== null) {
      const combined = textBuffer.join("").trim();
      if (combined.length > 0) {
        visibleText.push(combined);
      }
    }
    return null;
  }

  const visibilityError = inspectNode(
    root,
    {
      opacity: 1,
      fillOpacity: 1,
      strokeOpacity: 1,
      strokeWidth: 1,
      fontSize: ROOT_FONT_SIZE_PX,
      fill: "#000000",
      stroke: "none",
      matrix: IDENTITY_MATRIX,
      insideClipPath: false,
    },
    false,
    null,
  );
  if (visibilityError) {
    return { ok: false, error: visibilityError };
  }

  const notes: string[] = [];
  if (strippedComments > 0) notes.push(`Stripped ${strippedComments} XML comment(s) from SVG.`);
  if (strippedPis > 0) notes.push(`Stripped ${strippedPis} XML processing instruction(s) from SVG.`);
  if (strippedMetaTags > 0) notes.push(`Stripped ${strippedMetaTags} metadata element(s) from SVG.`);
  if (strippedInvisibleTotal > 0) {
    notes.push(`Stripped ${strippedInvisibleTotal} invisible/BiDi character(s) from SVG.`);
  }

  return {
    ok: true,
    svg: `${serializeNode(root)}\n`,
    visibleText,
    attributeText,
    notes,
  };
}
