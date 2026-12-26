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

const ALLOWED_ATTRIBUTES = new Set([
  // Structure & geometry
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
  // Presentation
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

const URL_LOCAL_REF_ATTRS = new Set(["fill", "stroke", "clip-path"]);
const LOCAL_URL_REGEX = /^url\(#([A-Za-z_][A-Za-z0-9_-]{0,63})\)$/;
const DANGEROUS_URI_REGEX = /(?:javascript|vbscript|data|http|https|file|ftp)\s*:/i;

const MAX_ELEMENTS = 2000;
const MAX_DEPTH = 32;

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

interface EffectiveStyle {
  opacity: number;
  fillOpacity: number;
  fontSize: number;
  fill: string;
  stroke: string;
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
        error = `Invalid hexadecimal XML character reference &${entity};`;
        return "";
      }
      return String.fromCodePoint(code);
    }
    if (entity.startsWith("#")) {
      const code = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
        error = `Invalid decimal XML character reference &${entity};`;
        return "";
      }
      return String.fromCodePoint(code);
    }
    error = `Disallowed named XML entity &${entity};`;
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
    const pct = Number.parseFloat(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? Math.max(0, Math.min(1, pct / 100)) : NaN;
  }
  const num = Number.parseFloat(trimmed);
  if (!Number.isFinite(num) || String(num) !== trimmed.replace(/^\+/, "").replace(/\.0+$/, "").replace(/^0+(\d)/, "$1") && !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) {
    return NaN;
  }
  return Math.max(0, Math.min(1, num));
}

function parseFontSizePx(raw: string | undefined, inheritedPx: number): number | null {
  if (raw === undefined) return null;
  const trimmed = raw.trim().toLowerCase();
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+))(px|pt|em|rem|%)?$/.exec(trimmed);
  if (!match) {
    return NaN;
  }
  const value = Number.parseFloat(match[1]!);
  const unit = match[2] ?? "px";
  if (!Number.isFinite(value) || value < 0) return NaN;
  if (unit === "px") return value;
  if (unit === "pt") return value * (4 / 3);
  if (unit === "em" || unit === "rem") return value * inheritedPx;
  if (unit === "%") return (value / 100) * inheritedPx;
  return NaN;
}

function colorHasHiddenAlpha(colorRaw: string): boolean {
  const c = colorRaw.trim().toLowerCase();
  if (c === "transparent") return true;
  const rgbaMatch = /^(?:rgba|hsla)\([^,]+,[^,]+,[^,]+,\s*([0-9.]+%?)\s*\)$/.exec(c);
  if (rgbaMatch) {
    const alpha = parseOpacityValue(rgbaMatch[1]);
    return Number.isNaN(alpha) || (alpha !== null && alpha < 0.05);
  }
  const hex8 = /^#([0-9a-f]{8})$/.exec(c);
  if (hex8) {
    const alphaByte = Number.parseInt(hex8[1]!.slice(6, 8), 16);
    return alphaByte / 255 < 0.05;
  }
  const hex4 = /^#([0-9a-f]{4})$/.exec(c);
  if (hex4) {
    const alphaNibble = Number.parseInt(hex4[1]!.slice(3, 4), 16);
    return alphaNibble / 15 < 0.05;
  }
  return false;
}

function validateAttributeValue(tag: string, name: string, value: string): string | null {
  if (/^on/i.test(name)) {
    return `Event handler attribute "${name}" is forbidden.`;
  }
  if (!ALLOWED_ATTRIBUTES.has(name)) {
    return `Disallowed attribute "${name}" on <${tag}>.`;
  }

  if (name === "xmlns") {
    if (tag !== "svg" || value.trim() !== SVG_NS) {
      return `Only xmlns="${SVG_NS}" on root <svg> is allowed.`;
    }
    return null;
  }

  const trimmed = value.trim();
  if (DANGEROUS_URI_REGEX.test(trimmed)) {
    return `Disallowed URI scheme in attribute "${name}".`;
  }

  if (/\burl\s*\(/i.test(trimmed)) {
    if (!URL_LOCAL_REF_ATTRS.has(name) || !LOCAL_URL_REGEX.test(trimmed)) {
      return `Disallowed url(...) reference in attribute "${name}". Only local url(#id) is permitted on fill, stroke, or clip-path.`;
    }
  }

  if (/\bexpression\s*\(/i.test(trimmed)) {
    return `Disallowed expression() in attribute "${name}".`;
  }

  if (name === "id" && !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(trimmed)) {
    return `Invalid SVG id "${trimmed}".`;
  }

  if (name === "transform") {
    const scaleRegex = /\bscale\s*\(([^)]+)\)/gi;
    let match: RegExpExecArray | null;
    while ((match = scaleRegex.exec(trimmed)) !== null) {
      const nums = match[1]!
        .split(/[\s,]+/)
        .filter(Boolean)
        .map((n) => Number.parseFloat(n));
      if (nums.length === 0 || nums.some((n) => !Number.isFinite(n) || Math.abs(n) < 0.1)) {
        return `Suspicious near-zero scale transform "${trimmed}" rejected.`;
      }
    }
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
 * Rejects XXE/DOCTYPE/ENTITY, scripts, event handlers, external references, unknown elements/attributes,
 * and hidden low-opacity or tiny-font text vectors; strips XML comments and metadata tags cleanly.
 */
export function sanitizeSvg(rawInput: string): SvgSanitizeResult {
  const input = rawInput.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const notes: string[] = [];

  // Hard reject DOCTYPE, ENTITY, and CDATA immediately (blocks XXE & billion-laughs).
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
      const trailing = input.slice(pos).trim();
      if (trailing.length > 0) {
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
        const cleaned = sanitizeTextField(decoded.value, { multiline: true, maxLength: 65536 });
        if (cleaned.strippedInvisibleCount > 0) {
          notes.push(`Stripped ${cleaned.strippedInvisibleCount} invisible/BiDi character(s) from SVG text.`);
        }
        if (current.node.tag === "text" || current.node.tag === "tspan") {
          current.node.children.push(cleaned.value);
        } else if (cleaned.value.trim().length > 0) {
          return {
            ok: false,
            error: `Unexpected character data inside non-text element <${current.node.tag}>.`,
          };
        }
      }
    }

    pos = lt;

    // XML comments: strip completely and record note.
    if (input.startsWith("<!--", pos)) {
      const endComment = input.indexOf("-->", pos + 4);
      if (endComment === -1) {
        return { ok: false, error: "Unterminated XML comment." };
      }
      notes.push("Stripped XML comment from SVG.");
      pos = endComment + 3;
      continue;
    }

    // XML processing instructions (e.g. <?xml version="1.0"?>): strip safely.
    if (input.startsWith("<?", pos)) {
      const endPi = input.indexOf("?>", pos + 2);
      if (endPi === -1) {
        return { ok: false, error: "Unterminated XML processing instruction." };
      }
      notes.push("Stripped XML processing instruction from SVG.");
      pos = endPi + 2;
      continue;
    }

    // Any remaining <! declaration is rejected.
    if (input.startsWith("<!", pos)) {
      return { ok: false, error: "Disallowed XML declaration in SVG." };
    }

    // Closing tag </tag>
    if (input.startsWith("</", pos)) {
      pos += 2;
      const closeEnd = input.indexOf(">", pos);
      if (closeEnd === -1) {
        return { ok: false, error: "Unterminated closing tag in SVG." };
      }
      const closeTagName = input.slice(pos, closeEnd).trim();
      pos = closeEnd + 1;

      const top = stack.pop();
      if (!top || top.tagName !== closeTagName) {
        return {
          ok: false,
          error: `Mismatched closing tag </${closeTagName}>.`,
        };
      }
      continue;
    }

    // Opening or self-closing tag
    pos += 1; // skip '<'
    const nameMatch = /^([A-Za-z][A-Za-z0-9:_-]*)/.exec(input.slice(pos));
    if (!nameMatch) {
      return { ok: false, error: "Malformed XML tag name in SVG." };
    }
    const tagName = nameMatch[1]!;
    pos += tagName.length;

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (pos < len) {
      skipWhitespace();
      if (pos >= len) {
        return { ok: false, error: `Unterminated tag <${tagName}>.` };
      }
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
      if (!attrNameMatch) {
        return { ok: false, error: `Malformed attribute syntax inside <${tagName}>.` };
      }
      const attrName = attrNameMatch[1]!;
      pos += attrName.length;
      skipWhitespace();
      if (input[pos] !== "=") {
        return { ok: false, error: `Expected '=' after attribute "${attrName}" on <${tagName}>.` };
      }
      pos += 1;
      skipWhitespace();

      const quote = input[pos];
      if (quote !== '"' && quote !== "'") {
        return { ok: false, error: `Attribute "${attrName}" on <${tagName}> must be quoted.` };
      }
      pos += 1;
      const valEnd = input.indexOf(quote, pos);
      if (valEnd === -1) {
        return { ok: false, error: `Unterminated value for attribute "${attrName}" on <${tagName}>.` };
      }
      const rawAttrVal = input.slice(pos, valEnd);
      pos = valEnd + 1;

      const decodedAttr = decodeXmlEntities(rawAttrVal);
      if (!decodedAttr.ok) {
        return { ok: false, error: decodedAttr.error };
      }
      const cleanedAttr = sanitizeTextField(decodedAttr.value, { multiline: false, maxLength: 8192 });
      if (cleanedAttr.strippedInvisibleCount > 0) {
        notes.push(`Stripped invisible/BiDi characters from attribute "${attrName}".`);
      }

      if (attrs.has(attrName)) {
        return { ok: false, error: `Duplicate attribute "${attrName}" on <${tagName}>.` };
      }
      attrs.set(attrName, cleanedAttr.value);
    }

    const parentEntry = stack[stack.length - 1];
    const insideStripped = parentEntry?.stripped ?? false;

    if (insideStripped || STRIPPED_METADATA_ELEMENTS.has(tagName.toLowerCase())) {
      if (!insideStripped) {
        notes.push(`Stripped metadata element <${tagName}> from SVG.`);
      }
      if (!selfClosing) {
        if (stack.length >= MAX_DEPTH) {
          return { ok: false, error: "SVG nesting depth exceeds limit." };
        }
        stack.push({ node: null, tagName, stripped: true });
      }
      continue;
    }

    if (!ALLOWED_ELEMENTS.has(tagName)) {
      return { ok: false, error: `Disallowed SVG element <${tagName}>.` };
    }

    elementCount += 1;
    if (elementCount > MAX_ELEMENTS) {
      return { ok: false, error: `SVG exceeds maximum element count (${MAX_ELEMENTS}).` };
    }
    if (stack.length >= MAX_DEPTH) {
      return { ok: false, error: `SVG nesting depth exceeds limit (${MAX_DEPTH}).` };
    }

    for (const [k, v] of attrs.entries()) {
      const attrErr = validateAttributeValue(tagName, k, v);
      if (attrErr) {
        return { ok: false, error: attrErr };
      }
    }

    if (stack.length === 0) {
      if (root !== null) {
        return { ok: false, error: "SVG must contain exactly one root <svg> element." };
      }
      if (tagName !== "svg") {
        return { ok: false, error: `SVG root element must be <svg>, got <${tagName}>.` };
      }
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

  if (stack.length > 0) {
    return { ok: false, error: `Unclosed SVG element <${stack[stack.length - 1]!.tagName}>.` };
  }
  if (!root) {
    return { ok: false, error: "Empty SVG document: root <svg> element is required." };
  }

  // Pass 2: verify no hidden / invisible <text> or <tspan> vectors and extract logical
  // visible text in document order per <text> element (preventing <tspan> fragmentation bypass).
  const visibleText: string[] = [];

  function inspectTextVisibility(
    node: SvgElementNode,
    inherited: EffectiveStyle,
    activeTextBuffer: string[] | null,
  ): string | null {
    const rawOpacity = parseOpacityValue(node.attrs.get("opacity"));
    if (rawOpacity !== null && Number.isNaN(rawOpacity)) {
      return `Invalid opacity attribute on <${node.tag}>.`;
    }
    const rawFillOpacity = parseOpacityValue(node.attrs.get("fill-opacity"));
    if (rawFillOpacity !== null && Number.isNaN(rawFillOpacity)) {
      return `Invalid fill-opacity attribute on <${node.tag}>.`;
    }
    const rawFontSize = parseFontSizePx(node.attrs.get("font-size"), inherited.fontSize);
    if (rawFontSize !== null && Number.isNaN(rawFontSize)) {
      return `Invalid font-size attribute on <${node.tag}>.`;
    }

    const current: EffectiveStyle = {
      opacity: inherited.opacity * (rawOpacity ?? 1),
      fillOpacity: rawFillOpacity ?? inherited.fillOpacity,
      fontSize: rawFontSize ?? inherited.fontSize,
      fill: node.attrs.get("fill") ?? inherited.fill,
      stroke: node.attrs.get("stroke") ?? inherited.stroke,
    };

    const isTextRoot = node.tag === "text" && activeTextBuffer === null;
    const textBuffer = isTextRoot ? [] : activeTextBuffer;

    for (const child of node.children) {
      if (typeof child === "string") {
        if ((node.tag === "text" || node.tag === "tspan") && child.trim().length > 0) {
          if (current.opacity < 0.05) {
            return `Hidden SVG text rejected: effective opacity (${current.opacity.toFixed(3)}) < 0.05.`;
          }
          if (current.fillOpacity < 0.05) {
            return `Hidden SVG text rejected: fill-opacity (${current.fillOpacity.toFixed(3)}) < 0.05.`;
          }
          if (current.fontSize < 4) {
            return `Hidden SVG text rejected: font-size (${current.fontSize}) < 4.`;
          }
          const fillInvisible =
            current.fill.trim().toLowerCase() === "none" || colorHasHiddenAlpha(current.fill);
          const strokeInvisible =
            current.stroke.trim().toLowerCase() === "none" || colorHasHiddenAlpha(current.stroke);
          if (fillInvisible && strokeInvisible) {
            return "Hidden SVG text rejected: text has transparent/none fill and stroke.";
          }
        }
        if (textBuffer !== null) {
          textBuffer.push(child);
        }
      } else {
        const err = inspectTextVisibility(child, current, textBuffer);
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
      fontSize: 16,
      fill: "#000000",
      stroke: "none",
    },
    null,
  );
  if (visibilityError) {
    return { ok: false, error: visibilityError };
  }

  return {
    ok: true,
    svg: `${serializeNode(root)}\n`,
    visibleText,
    notes,
  };
}
