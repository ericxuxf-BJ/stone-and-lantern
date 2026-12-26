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

const STRIPPED_METADATA_ELEMENTS = new Set(["metadata", "title", "desc"]);
const NON_RENDERED_CONTAINERS = new Set(["defs", "clipPath"]);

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

const LARGE_GEOMETRY_ATTRS = new Set(["d", "points"]);
const URL_LOCAL_REF_ATTRS = new Set(["fill", "stroke", "clip-path"]);
const LOCAL_URL_REGEX = /^url\(#([A-Za-z_][A-Za-z0-9_-]{0,63})\)$/;
const DANGEROUS_URI_REGEX = /(?:javascript|vbscript|data|http|https|file|ftp)\s*:/i;
const STRICT_NUMBER_REGEX = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

const MAX_ELEMENTS = 2000;
const MAX_DEPTH = 32;
const MAX_CANVAS_DIM = 8192;
const MAX_COORD_MAGNITUDE = 100_000;
const ROOT_FONT_SIZE_PX = 16;

export interface SvgSanitizeResult {
  readonly ok: boolean;
  readonly svg?: string;
  readonly visibleText?: readonly string[];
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

interface EffectiveStyle {
  opacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  strokeWidth: number;
  fontSize: number;
  fill: string;
  stroke: string;
  matrix: AffineMatrix;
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

function minScaleOfMatrix(m: AffineMatrix): number {
  const sx = Math.hypot(m[0], m[1]);
  const sy = Math.hypot(m[2], m[3]);
  const det = Math.abs(m[0] * m[3] - m[1] * m[2]);
  if (sx === 0 || sy === 0 || det === 0) return 0;
  return Math.min(sx, sy, Math.sqrt(det));
}

function parseTransformChain(raw: string): { ok: true; matrix: AffineMatrix } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: true, matrix: IDENTITY_MATRIX };

  let result: AffineMatrix = IDENTITY_MATRIX;
  const fnRegex = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = fnRegex.exec(trimmed)) !== null) {
    const gap = trimmed.slice(lastIndex, match.index).trim();
    if (gap && gap !== ",") {
      return { ok: false, error: "Malformed SVG transform syntax." };
    }
    lastIndex = fnRegex.lastIndex;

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
  }

  if (trimmed.slice(lastIndex).trim() !== "") {
    return { ok: false, error: "Malformed trailing SVG transform syntax." };
  }

  if (minScaleOfMatrix(result) < 0.1) {
    return { ok: false, error: "Singular or near-zero SVG transform matrix rejected." };
  }
  return { ok: true, matrix: result };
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
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
        error = "Invalid hexadecimal XML character reference.";
        return "";
      }
      return String.fromCodePoint(code);
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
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

function parseNonNegativePx(raw: string | undefined, fallback: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt)?$/i.exec(trimmed);
  if (!match) return NaN;
  const val = Number.parseFloat(match[1]!);
  if (!Number.isFinite(val) || val < 0) return NaN;
  return match[2] === "pt" ? val * (4 / 3) : val || fallback;
}

function parseFontSizePx(raw: string | undefined, inheritedPx: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|pt|em|rem|%)?$/i.exec(trimmed);
  if (!match) return NaN;
  const value = Number.parseFloat(match[1]!);
  const unit = (match[2] ?? "px").toLowerCase();
  if (!Number.isFinite(value) || value < 0) return NaN;
  if (unit === "px") return value;
  if (unit === "pt") return value * (4 / 3);
  if (unit === "em") return value * inheritedPx;
  if (unit === "rem") return value * ROOT_FONT_SIZE_PX;
  if (unit === "%") return (value / 100) * inheritedPx;
  return NaN;
}

/**
 * Extracts effective opacity alpha (0..1) of a CSS/SVG color value.
 * Supports hex (#rgb, #rgba, #rrggbb, #rrggbbaa), CSS Color 3 & 4 rgb/rgba/hsl/hsla
 * (comma and slash syntax, scientific notation), transparent, none, named colors, and local url(#id).
 * Returns NaN for unrecognized functional color expressions.
 */
function parseColorAlpha(colorRaw: string): number {
  const c = colorRaw.trim().toLowerCase();
  if (c === "none" || c === "transparent") return 0;
  if (LOCAL_URL_REGEX.test(colorRaw.trim())) return 1;
  if (/^[a-z]{3,20}$/.test(c)) return 1;

  const hex3 = /^#[0-9a-f]{3}$/.exec(c);
  if (hex3) return 1;
  const hex6 = /^#[0-9a-f]{6}$/.exec(c);
  if (hex6) return 1;
  const hex4 = /^#([0-9a-f]{4})$/.exec(c);
  if (hex4) return Number.parseInt(hex4[1]!.slice(3, 4), 16) / 15;
  const hex8 = /^#([0-9a-f]{8})$/.exec(c);
  if (hex8) return Number.parseInt(hex8[1]!.slice(6, 8), 16) / 255;

  // CSS Color 4 slash syntax: rgb(r g b / alpha) or hsl(h s l / alpha)
  const slashFn = /^(?:rgba?|hsla?)\(([^/)]+)\/\s*([^)]+)\)$/.exec(c);
  if (slashFn) {
    const alpha = parseOpacityValue(slashFn[2]);
    return alpha === null ? NaN : alpha;
  }

  // Comma syntax: rgb(r,g,b) or rgb(r,g,b,a) or rgba/hsl/hsla
  const commaFn = /^(?:rgba?|hsla?)\(([^)]+)\)$/.exec(c);
  if (commaFn) {
    const parts = commaFn[1]!.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length === 3) return 1;
    if (parts.length === 4) {
      const alpha = parseOpacityValue(parts[3]);
      return alpha === null ? NaN : alpha;
    }
    // Space syntax without slash (3 channels): rgb(0 0 0)
    const spaceParts = commaFn[1]!.trim().split(/\s+/).filter(Boolean);
    if (spaceParts.length === 3) return 1;
    return NaN;
  }

  return NaN;
}

function validateCanvasBounds(tag: string, name: string, value: string): string | null {
  if (tag === "svg" && (name === "width" || name === "height")) {
    const parsed = parseNonNegativePx(value, 0);
    if (parsed !== null && (Number.isNaN(parsed) || parsed <= 0 || parsed > MAX_CANVAS_DIM)) {
      return `SVG ${name} exceeds safe canvas bounds (1..${MAX_CANVAS_DIM}).`;
    }
  }
  if (tag === "svg" && name === "viewBox") {
    const parts = value.trim().split(/[\s,]+/).filter(Boolean);
    if (parts.length !== 4 || parts.some((p) => !STRICT_NUMBER_REGEX.test(p))) {
      return "Invalid SVG viewBox format.";
    }
    const nums = parts.map((p) => Number.parseFloat(p));
    if (
      nums.some((n) => !Number.isFinite(n) || Math.abs(n) > MAX_COORD_MAGNITUDE) ||
      nums[2]! <= 0 ||
      nums[3]! <= 0 ||
      nums[2]! > MAX_COORD_MAGNITUDE ||
      nums[3]! > MAX_COORD_MAGNITUDE
    ) {
      return "SVG viewBox dimensions out of safe bounds.";
    }
  }
  return null;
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

  if (name === "id" && !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(trimmed)) {
    return "Invalid SVG id syntax.";
  }

  const canvasErr = validateCanvasBounds(tag, name, trimmed);
  if (canvasErr) return canvasErr;

  if (name === "transform") {
    const parsed = parseTransformChain(trimmed);
    if (!parsed.ok) return parsed.error;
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

/**
 * Strict cleanroom static SVG parser and re-serializer implementing SCHEMA.md Section 4 (`cave.svg.v1`).
 * Never throws on user input; always returns `{ ok: false, error }` for invalid/hostile SVGs.
 */
export function sanitizeSvg(rawInput: string): SvgSanitizeResult {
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
          return { ok: false, error: "SVG text node exceeds maximum allowed size." };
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
        return { ok: false, error: `SVG attribute "${attrName}" exceeds maximum length.` };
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

    if (stack.length === 0) {
      if (root !== null) return { ok: false, error: "SVG must contain exactly one root <svg> element." };
      if (tagName !== "svg") return { ok: false, error: "SVG root element must be <svg>." };
      attrs.set("xmlns", SVG_NS);
    } else if (tagName === "svg") {
      return { ok: false, error: "Nested <svg> elements are not permitted in cave.svg.v1." };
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

  // Collect gradient visibility map so <text fill="url(#zeroAlphaGrad)"> cannot hide text.
  const invisiblePaintIds = new Set<string>();
  function collectGradients(node: SvgElementNode): void {
    if ((node.tag === "linearGradient" || node.tag === "radialGradient") && node.attrs.has("id")) {
      const stops = node.children.filter((c): c is SvgElementNode => typeof c !== "string" && c.tag === "stop");
      if (stops.length === 0) {
        invisiblePaintIds.add(node.attrs.get("id")!);
      } else {
        const allHidden = stops.every((s) => {
          const stopOp = parseOpacityValue(s.attrs.get("stop-opacity")) ?? 1;
          const stopColorAlpha = s.attrs.has("stop-color") ? parseColorAlpha(s.attrs.get("stop-color")!) : 1;
          return Number.isNaN(stopOp) || Number.isNaN(stopColorAlpha) || stopOp * stopColorAlpha < 0.05;
        });
        if (allHidden) invisiblePaintIds.add(node.attrs.get("id")!);
      }
    }
    for (const child of node.children) {
      if (typeof child !== "string") collectGradients(child);
    }
  }
  collectGradients(root);

  // Pass 2: verify visibility invariants across all <text>/<tspan> nodes, forbid text inside
  // <defs>/<clipPath>, compose full 2D affine transforms, and extract logical document-order text.
  const visibleText: string[] = [];

  function inspectTextVisibility(
    node: SvgElementNode,
    inherited: EffectiveStyle,
    inNonRenderedContainer: boolean,
    activeTextBuffer: string[] | null,
  ): string | null {
    const insideNonRendered = inNonRenderedContainer || NON_RENDERED_CONTAINERS.has(node.tag);
    if (insideNonRendered && (node.tag === "text" || node.tag === "tspan")) {
      return "Hidden SVG text rejected: <text>/<tspan> is forbidden inside <defs> or <clipPath>.";
    }

    const rawOpacity = parseOpacityValue(node.attrs.get("opacity"));
    if (rawOpacity !== null && Number.isNaN(rawOpacity)) return "Invalid opacity attribute on SVG element.";

    const rawFillOpacity = parseOpacityValue(node.attrs.get("fill-opacity"));
    if (rawFillOpacity !== null && Number.isNaN(rawFillOpacity)) return "Invalid fill-opacity attribute on SVG element.";

    const rawStrokeOpacity = parseOpacityValue(node.attrs.get("stroke-opacity"));
    if (rawStrokeOpacity !== null && Number.isNaN(rawStrokeOpacity)) return "Invalid stroke-opacity attribute on SVG element.";

    const rawStrokeWidth = node.attrs.has("stroke-width")
      ? parseNonNegativePx(node.attrs.get("stroke-width"), 0)
      : null;
    if (rawStrokeWidth !== null && Number.isNaN(rawStrokeWidth)) return "Invalid stroke-width attribute on SVG element.";

    const rawFontSize = parseFontSizePx(node.attrs.get("font-size"), inherited.fontSize);
    if (rawFontSize !== null && Number.isNaN(rawFontSize)) return "Invalid font-size attribute on SVG element.";

    let nextMatrix = inherited.matrix;
    if (node.attrs.has("transform")) {
      const parsed = parseTransformChain(node.attrs.get("transform")!);
      if (!parsed.ok) return parsed.error;
      nextMatrix = multiplyMatrices(inherited.matrix, parsed.matrix);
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
    };

    if (node.tag === "text" || node.tag === "tspan") {
      for (const coordAttr of ["x", "y"] as const) {
        const rawCoord = node.attrs.get(coordAttr);
        if (rawCoord !== undefined) {
          const firstToken = rawCoord.trim().split(/[\s,]+/)[0] ?? "";
          if (STRICT_NUMBER_REGEX.test(firstToken)) {
            const val = Number.parseFloat(firstToken);
            if (!Number.isFinite(val) || Math.abs(val) > MAX_COORD_MAGNITUDE) {
              return "Hidden SVG text rejected: off-canvas coordinate exceeds bounds.";
            }
          }
        }
      }
    }

    const isTextRoot = node.tag === "text" && activeTextBuffer === null;
    const textBuffer = isTextRoot ? [] : activeTextBuffer;

    for (const child of node.children) {
      if (typeof child === "string") {
        if ((node.tag === "text" || node.tag === "tspan") && child.trim().length > 0) {
          const composedScale = minScaleOfMatrix(current.matrix);
          const effectiveFontSize = current.fontSize * composedScale;
          if (effectiveFontSize < 4) {
            return "Hidden SVG text rejected: effective font-size < 4.";
          }

          const fillRefMatch = LOCAL_URL_REGEX.exec(current.fill.trim());
          const fillAlpha =
            fillRefMatch && invisiblePaintIds.has(fillRefMatch[1]!)
              ? 0
              : parseColorAlpha(current.fill);
          if (Number.isNaN(fillAlpha)) {
            return "Unsupported SVG fill color syntax on text.";
          }

          const strokeRefMatch = LOCAL_URL_REGEX.exec(current.stroke.trim());
          const strokeAlpha =
            strokeRefMatch && invisiblePaintIds.has(strokeRefMatch[1]!)
              ? 0
              : parseColorAlpha(current.stroke);
          if (Number.isNaN(strokeAlpha)) {
            return "Unsupported SVG stroke color syntax on text.";
          }

          const effectiveFillAlpha = current.opacity * current.fillOpacity * fillAlpha;
          const effectiveStrokeVisible =
            current.stroke.trim().toLowerCase() !== "none" &&
            current.strokeWidth > 0 &&
            current.opacity * current.strokeOpacity * strokeAlpha >= 0.05;

          if (effectiveFillAlpha < 0.05 && !effectiveStrokeVisible) {
            return "Hidden SVG text rejected: effective rendered alpha < 0.05.";
          }
        }
        if (textBuffer !== null) {
          textBuffer.push(child);
        }
      } else {
        const err = inspectTextVisibility(child, current, insideNonRendered, textBuffer);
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

  const visibilityError = inspectTextVisibility(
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
    notes,
  };
}
