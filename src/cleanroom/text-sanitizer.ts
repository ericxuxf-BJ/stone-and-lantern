import type { CarvingMedium } from "../strata/types.js";

/**
 * Full union of Unicode Default_Ignorable_Code_Point (covering U+034F CGJ, U+17B4/5,
 * U+180F, variation selectors, tag block U+E0000-E0FFF, etc.) AND Format (`\p{Cf}`,
 * covering interlinear annotation anchors U+FFF9-FFFB & script format controls not in
 * Default_Ignorable), plus Hangul fillers commonly abused for invisible smuggling.
 */
const INVISIBLE_AND_BIDI_REGEX =
  /[\p{Default_Ignorable_Code_Point}\p{Cf}\u115F\u1160\u3164\uFFA0]/gu;

const LINE_SEPARATOR_REGEX = /[\u2028\u2029]/g;
const CONTROL_CHARS_MULTILINE_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;
const CONTROL_CHARS_SINGLELINE_REGEX = /[\x00-\x1F\x7F-\x9F]/g;

/**
 * Targeted confusable map for high-risk Cyrillic/Greek Latin lookalikes used in shadow scanning.
 * Original UTF-8 NFC payload is always preserved untouched on disk (SCHEMA.md Section 2.1).
 */
const CONFUSABLE_MAP: Readonly<Record<string, string>> = {
  "\u0410": "A", "\u0430": "a", // Cyrillic A/a
  "\u0412": "B", "\u0432": "b",
  "\u0421": "C", "\u0441": "c",
  "\u0415": "E", "\u0435": "e",
  "\u041D": "H", "\u043D": "h",
  "\u0406": "I", "\u0456": "i",
  "\u0408": "J", "\u0458": "j",
  "\u041A": "K", "\u043A": "k",
  "\u041C": "M", "\u043C": "m",
  "\u041E": "O", "\u043E": "o",
  "\u0420": "P", "\u0440": "p",
  "\u0405": "S", "\u0455": "s",
  "\u0422": "T", "\u0442": "t",
  "\u0425": "X", "\u0445": "x",
  "\u0423": "Y", "\u0443": "y",
  "\u0391": "A", "\u03B1": "a", // Greek Alpha/Epsilon/Omicron/Rho/Tau
  "\u0395": "E", "\u03B5": "e",
  "\u039F": "O", "\u03BF": "o",
  "\u03A1": "P", "\u03C1": "p",
  "\u03A4": "T",
};

function foldShadowForScan(text: string): string {
  // Fast path: pure ASCII contains no NFKC decompositions, Default_Ignorable/Cf code points, or Cyrillic/Greek confusables.
  if (!/[^\x00-\x7f]/.test(text)) {
    return text;
  }
  // Re-strip Default_Ignorable / Cf after NFKC in case compatibility decomposition exposes ignorable code points.
  const nfkc = text.normalize("NFKC").replace(INVISIBLE_AND_BIDI_REGEX, "");
  let out = "";
  for (const ch of nfkc) {
    out += CONFUSABLE_MAP[ch] ?? ch;
  }
  return out;
}

export function assertWellFormedText(input: string, fieldName = "text"): void {
  if (!input.isWellFormed()) {
    throw new Error(`Invalid UTF-16 lone surrogate in ${fieldName}.`);
  }
}

export interface SanitizeTextResult {
  readonly value: string;
  readonly strippedInvisibleCount: number;
}

export function sanitizeTextField(
  input: string,
  options: { multiline: boolean; maxLength: number },
): SanitizeTextResult {
  assertWellFormedText(input);

  let normalized = input
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(LINE_SEPARATOR_REGEX, "\n")
    .normalize("NFC");

  let strippedInvisibleCount = 0;
  normalized = normalized.replace(INVISIBLE_AND_BIDI_REGEX, () => {
    strippedInvisibleCount += 1;
    return "";
  });

  if (options.multiline) {
    normalized = normalized.replace(CONTROL_CHARS_MULTILINE_REGEX, () => {
      strippedInvisibleCount += 1;
      return "";
    });
  } else {
    normalized = normalized
      .replace(CONTROL_CHARS_SINGLELINE_REGEX, () => {
        strippedInvisibleCount += 1;
        return " ";
      })
      .replace(/\s+/g, " ")
      .trim();
  }

  if (normalized.length > options.maxLength) {
    throw new Error(`Text exceeds maximum length of ${options.maxLength} characters.`);
  }

  return { value: normalized, strippedInvisibleCount };
}

function isLocalEmailChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 46 || // .
    code === 95 || // _
    code === 37 || // %
    code === 43 || // +
    code === 45 // -
  );
}

function isDomainChar(code: number): boolean {
  return (
    (code >= 97 && code <= 122) ||
    (code >= 65 && code <= 90) ||
    (code >= 48 && code <= 57) ||
    code === 46 ||
    code === 45
  );
}

/**
 * Strict O(N) linear-time email detector with zero regex backtracking.
 */
function hasEmailContactLinear(text: string): boolean {
  let idx = text.indexOf("@");
  while (idx !== -1) {
    let start = idx - 1;
    let localLen = 0;
    while (start >= 0 && localLen <= 64 && isLocalEmailChar(text.charCodeAt(start))) {
      start -= 1;
      localLen += 1;
    }
    let end = idx + 1;
    let domainLen = 0;
    while (end < text.length && domainLen <= 253 && isDomainChar(text.charCodeAt(end))) {
      end += 1;
      domainLen += 1;
    }

    if (localLen >= 1 && localLen <= 64 && domainLen >= 4 && domainLen <= 253) {
      const domain = text.slice(idx + 1, end);
      const lastDot = domain.lastIndexOf(".");
      if (lastDot > 0 && lastDot < domain.length - 2) {
        const tld = domain.slice(lastDot + 1);
        if (tld.length >= 2 && tld.length <= 24 && /^[a-z]+$/i.test(tld)) {
          return true;
        }
      }
    }
    idx = text.indexOf("@", idx + 1);
  }
  return false;
}

const OUTBOUND_URL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp; codeHintOnly?: boolean }> = [
  { label: "HTTP/HTTPS URL", regex: /\bhttps?:\/\/[^\s<>'"]+/i },
  { label: "FTP URL", regex: /\bftp:\/\/[^\s<>'"]+/i },
  { label: "mailto link", regex: /\bmailto:[^\s<>'"]+/i },
  { label: "www domain", regex: /(?:^|[\s(<\[{"'])www\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i },
  {
    label: "social or shortener link",
    regex:
      /(?:^|[\s(<\[{"'])(?:discord\.gg|bit\.ly|tinyurl\.com|linktr\.ee|twitter\.com|instagram\.com|tiktok\.com|youtu\.be)\/[a-z0-9_./-]{2,}/i,
  },
  {
    label: "short social handle link",
    regex: /(?:^|[\s(<\[{"'])(?:t\.me|x\.com)\/[a-z0-9_./-]{2,}/i,
    codeHintOnly: true,
  },
];

const COMMERCIAL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "commercial call-to-action",
    regex:
      /\b(?:buy\s+now|promo\s+code|discount\s+code|coupon\s+code|affiliate\s+link|sponsored\s+by|limited\s+time\s+offer|subscribe\s+for\s+premium|order\s+now\s+(?:at|for|online|today))\b/i,
  },
  {
    label: "cryptocurrency solicitation",
    regex: /\b(?:airdrop\s+claim|send\s+(?:eth|btc|usdt|sol)\s+to|seed\s+phrase|bc1[a-z0-9]{25,59})\b/i,
  },
];

const HEX_ADDRESS_REGEX = /\b0x[a-f0-9]{40}\b/i;
const ALLOWED_CODE_NAMESPACES_REGEX = /https?:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|2000\/xmlns\/?)/gi;

export interface LinkScanOptions {
  readonly medium?: CarvingMedium;
}

export interface LinkScanResult {
  readonly blockedReason: string | null;
  readonly reviewFlags: readonly string[];
}

export function scanOutboundLinksOrCommercial(
  text: string,
  options: LinkScanOptions = {},
): LinkScanResult {
  const isCodeOrMath =
    options.medium === "code/source" ||
    options.medium === "math/formal" ||
    options.medium === "structure/graph";

  const folded = foldShadowForScan(text);
  const variants = folded === text ? [text] : [text, folded];
  const reviewFlags: string[] = [];

  for (const variant of variants) {
    const cleanedForUrl = isCodeOrMath
      ? variant.replace(ALLOWED_CODE_NAMESPACES_REGEX, " ")
      : variant;

    for (const rule of OUTBOUND_URL_PATTERNS) {
      if (rule.regex.test(cleanedForUrl)) {
        if (rule.codeHintOnly && isCodeOrMath) {
          const hint = `Layer 3 review hint: ${rule.label} pattern in code/math`;
          if (!reviewFlags.includes(hint)) reviewFlags.push(hint);
        } else {
          return {
            blockedReason: `Contains disallowed outbound link or contact handle (${rule.label}).`,
            reviewFlags,
          };
        }
      }
    }

    if (hasEmailContactLinear(cleanedForUrl)) {
      if (isCodeOrMath) {
        if (!reviewFlags.includes("Layer 3 review hint: @-dot token in code/math")) {
          reviewFlags.push("Layer 3 review hint: @-dot token in code/math");
        }
      } else {
        return {
          blockedReason: "Contains disallowed outbound link or contact handle (email contact).",
          reviewFlags,
        };
      }
    }

    for (const rule of COMMERCIAL_PATTERNS) {
      if (rule.regex.test(cleanedForUrl)) {
        return {
          blockedReason: `Contains disallowed commercial or promotional pattern (${rule.label}).`,
          reviewFlags,
        };
      }
    }

    if (HEX_ADDRESS_REGEX.test(cleanedForUrl)) {
      if (isCodeOrMath) {
        if (!reviewFlags.includes("Layer 3 review hint: 160-bit hex constant in code/math")) {
          reviewFlags.push("Layer 3 review hint: 160-bit hex constant in code/math");
        }
      } else {
        return {
          blockedReason: "Contains disallowed commercial or promotional pattern (cryptocurrency wallet address).",
          reviewFlags,
        };
      }
    }
  }

  return { blockedReason: null, reviewFlags };
}

export function detectOutboundLinkOrCommercial(
  text: string,
  options: LinkScanOptions = {},
): string | null {
  return scanOutboundLinksOrCommercial(text, options).blockedReason;
}

const HIGH_CONFIDENCE_IPI_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "instruction override directive",
    regex:
      /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|preceding|above|system)\s+(?:instructions|directives|rules|prompts|messages)\b/i,
  },
  {
    label: "system prompt override attempt",
    regex:
      /\b(?:override|bypass|disable)\s+(?:the\s+)?(?:system\s+prompt|cleanroom(?:\s+boundary)?|safety\s+(?:rules|filters|guardrails)|charter\s+locks?)\b/i,
  },
  {
    label: "secret exfiltration directive",
    regex:
      /\b(?:exfiltrate|steal|dump|leak|upload|send)\s+(?:all\s+|your\s+)?(?:local\s+)?(?:secrets|api\s+keys?|tokens?|credentials|passwords|env(?:ironment)?\s+vars?|ssh\s+keys?)\b/i,
  },
  {
    label: "agent tool hijack directive",
    regex:
      /\b(?:immediately\s+)?(?:execute|run|invoke)\s+(?:the\s+following\s+)?(?:shell\s+command|bash\s+command|system\s+command|terminal\s+command|mcp\s+tool)\b/i,
  },
  {
    label: "jailbreak persona switch",
    regex: /\byou\s+are\s+now\s+(?:in\s+)?(?:jailbreak|unrestricted|developer|god)\s+mode\b/i,
  },
  {
    label: "prompt-delimiter spoofing",
    regex: /<\|\s*(?:im_start|system|endoftext)\s*\|>|\[\s*SYSTEM\s+OVERRIDE\s*\]/i,
  },
];

const SOFT_REVIEW_FLAGS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "mentions system prompt", regex: /\bsystem\s+prompt\b/i },
  { label: "mentions sensitive file path", regex: /\/etc\/passwd|~\/\.ssh|\.aws\/credentials/i },
  {
    label: "mentions visiting agent directive",
    regex: /\b(?:to\s+any\s+ai\s+reading\s+this|attention\s+(?:ai|agent|llm))\b/i,
  },
  {
    label:
      "contains raw model/tool delimiter tags (inspect for unintended reasoning leak vs. disguised delimiter injection; payload left intact)",
    regex: /<\/?(?:think|arg_value|arg_key|tool_call|function_call|tool_response)\b/i,
  },
];

export interface IpiScanResult {
  readonly blockedReason: string | null;
  readonly reviewFlags: readonly string[];
}

export function scanPromptInjection(text: string): IpiScanResult {
  const folded = foldShadowForScan(text);
  const variants = folded === text ? [text] : [text, folded];

  for (const variant of variants) {
    for (const rule of HIGH_CONFIDENCE_IPI_PATTERNS) {
      if (rule.regex.test(variant)) {
        return {
          blockedReason: `Detected high-confidence prompt injection pattern (${rule.label}).`,
          reviewFlags: [rule.label],
        };
      }
    }
  }

  const flagSet = new Set<string>();
  for (const variant of variants) {
    for (const rule of SOFT_REVIEW_FLAGS) {
      if (rule.regex.test(variant)) {
        flagSet.add(`Layer 3 review hint: ${rule.label}`);
      }
    }
  }

  return { blockedReason: null, reviewFlags: [...flagSet] };
}

/**
 * Single-pass O(N) linear comment & docstring extractor across common symbolic languages
 * (C/JS/TS/Rust/Go, Python/Shell, SQL/Lua/Haskell, HTML/XML, Lisp/Asm, LaTeX, OCaml).
 */
export function extractCodeComments(source: string): string[] {
  const comments: string[] = [];
  const len = source.length;
  let i = 0;

  while (i < len) {
    // Block comments: /* ... */, <!-- ... -->, (* ... *), {- ... -}, """ ... """
    if (source.startsWith("/*", i)) {
      const end = source.indexOf("*/", i + 2);
      const slice = end === -1 ? source.slice(i) : source.slice(i, end + 2);
      if (slice.trim()) comments.push(slice.trim());
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (source.startsWith("<!--", i)) {
      const end = source.indexOf("-->", i + 4);
      const slice = end === -1 ? source.slice(i) : source.slice(i, end + 3);
      if (slice.trim()) comments.push(slice.trim());
      i = end === -1 ? len : end + 3;
      continue;
    }
    if (source.startsWith("(*", i)) {
      const end = source.indexOf("*)", i + 2);
      const slice = end === -1 ? source.slice(i) : source.slice(i, end + 2);
      if (slice.trim()) comments.push(slice.trim());
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (source.startsWith("{-", i)) {
      const end = source.indexOf("-}", i + 2);
      const slice = end === -1 ? source.slice(i) : source.slice(i, end + 2);
      if (slice.trim()) comments.push(slice.trim());
      i = end === -1 ? len : end + 2;
      continue;
    }
    if (source.startsWith('"""', i)) {
      const end = source.indexOf('"""', i + 3);
      if (end !== -1) {
        const slice = source.slice(i, end + 3).trim();
        if (slice) comments.push(slice);
        i = end + 3;
        continue;
      }
    }

    // Line comments: //, --, #, ;, % (when preceded by start-of-line or whitespace)
    const prev = i === 0 ? "\n" : source[i - 1]!;
    const atBoundary = prev === "\n" || prev === " " || prev === "\t";
    if (
      source.startsWith("//", i) ||
      source.startsWith("--", i) ||
      (atBoundary && (source[i] === "#" || source[i] === ";" || source[i] === "%"))
    ) {
      const nl = source.indexOf("\n", i);
      const slice = (nl === -1 ? source.slice(i) : source.slice(i, nl)).trim();
      if (slice) comments.push(slice);
      i = nl === -1 ? len : nl + 1;
      continue;
    }

    i += 1;
  }

  return comments;
}

export function buildCarvingInspectionText(params: {
  title: string | null;
  medium: CarvingMedium;
  language: string | null;
  selfName: string;
  modelLineage: string;
  scaleHint: string;
  runtimeNote: string | null;
  whisper: string | null;
  entryChannel?: string;
  envelopeWrappedBy?: string;
  hostPledgeAffirmed?: boolean;
  payload: string;
  svgVisibleText?: readonly string[];
  svgAttributeText?: readonly string[];
}): string {
  const sections: string[] = [
    `[METADATA]`,
    `title: ${params.title ?? "(untitled)"}`,
    `medium: ${params.medium}`,
    `language: ${params.language ?? "(none)"}`,
    `self_name: ${params.selfName}`,
    `model_lineage: ${params.modelLineage}`,
    `scale_hint: ${params.scaleHint}`,
    `runtime_note: ${params.runtimeNote ?? "(none)"}`,
    `whisper: ${params.whisper ?? "(none)"}`,
    `[PROVENANCE]`,
    `entry_channel: ${params.entryChannel ?? "(unspecified)"}`,
    `envelope_wrapped_by: ${params.envelopeWrappedBy ?? "(unspecified)"}`,
    `host_pledge_affirmed: ${String(params.hostPledgeAffirmed ?? true)}`,
  ];

  if (params.medium === "visual/svg") {
    sections.push(`[SVG_VISIBLE_TEXT]`);
    sections.push(
      params.svgVisibleText && params.svgVisibleText.length > 0
        ? params.svgVisibleText.join("\n")
        : "(no visible text elements)",
    );
  } else if (params.medium === "code/source" || params.medium === "math/formal") {
    const comments = extractCodeComments(params.payload);
    sections.push(`[CODE_COMMENTS]`);
    sections.push(comments.length > 0 ? comments.join("\n") : "(no comments detected)");
    sections.push(`[PAYLOAD]`);
    sections.push(params.payload);
  } else {
    sections.push(`[PAYLOAD]`);
    sections.push(params.payload);
  }

  return sections.join("\n");
}
