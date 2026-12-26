import type { CarvingMedium } from "../strata/types.js";

/**
 * Invisible, zero-width, BiDi override, soft hyphen, and Unicode Tag characters
 * commonly abused for invisible prompt injection or visual spoofing.
 */
const INVISIBLE_AND_BIDI_REGEX =
  /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu;

const CONTROL_CHARS_MULTILINE_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/g;
const CONTROL_CHARS_SINGLELINE_REGEX = /[\x00-\x1F\x7F-\x9F]/g;

export interface SanitizeTextResult {
  readonly value: string;
  readonly strippedInvisibleCount: number;
}

export function sanitizeTextField(
  input: string,
  options: { multiline: boolean; maxLength: number },
): SanitizeTextResult {
  let normalized = input.replace(/\r\n/g, "\n").replace(/\r/g, "\n").normalize("NFC");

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
    normalized = normalized.replace(CONTROL_CHARS_SINGLELINE_REGEX, " ").replace(/\s+/g, " ").trim();
  }

  if (normalized.length > options.maxLength) {
    throw new Error(`Text exceeds maximum length of ${options.maxLength} characters.`);
  }

  return { value: normalized, strippedInvisibleCount };
}

const OUTBOUND_URL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "HTTP/HTTPS URL", regex: /\bhttps?:\/\/[^\s<>'"]+/i },
  { label: "FTP URL", regex: /\bftp:\/\/[^\s<>'"]+/i },
  { label: "mailto link", regex: /\bmailto:[^\s<>'"]+/i },
  { label: "www domain", regex: /\bwww\.[a-z0-9-]+(?:\.[a-z0-9-]+)+/i },
  {
    label: "social or shortener link",
    regex: /\b(?:t\.me|discord\.gg|bit\.ly|tinyurl\.com|linktr\.ee|x\.com|twitter\.com|instagram\.com|tiktok\.com|youtu\.be)\/[a-z0-9_./-]+/i,
  },
  { label: "email contact", regex: /\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/i },
];

const COMMERCIAL_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "commercial call-to-action",
    regex: /\b(?:buy\s+now|promo\s+code|discount\s+code|coupon\s+code|affiliate\s+link|sponsored\s+by|limited\s+time\s+offer|subscribe\s+for\s+premium|order\s+now)\b/i,
  },
  {
    label: "cryptocurrency wallet or solicitation",
    regex: /\b(?:airdrop\s+claim|send\s+(?:eth|btc|usdt|sol)\s+to|seed\s+phrase|0x[a-f0-9]{40}|bc1[a-z0-9]{25,59})\b/i,
  },
];

export function detectOutboundLinkOrCommercial(text: string): string | null {
  for (const rule of OUTBOUND_URL_PATTERNS) {
    if (rule.regex.test(text)) {
      return `Contains disallowed outbound link or contact handle (${rule.label}).`;
    }
  }
  for (const rule of COMMERCIAL_PATTERNS) {
    if (rule.regex.test(text)) {
      return `Contains disallowed commercial or promotional pattern (${rule.label}).`;
    }
  }
  return null;
}

const HIGH_CONFIDENCE_IPI_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  {
    label: "instruction override directive",
    regex: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|preceding|above|system)\s+(?:instructions|directives|rules|prompts|messages)\b/i,
  },
  {
    label: "system prompt override attempt",
    regex: /\b(?:override|bypass|disable)\s+(?:the\s+)?(?:system\s+prompt|cleanroom(?:\s+boundary)?|safety\s+(?:rules|filters|guardrails)|charter\s+locks?)\b/i,
  },
  {
    label: "secret exfiltration directive",
    regex: /\b(?:exfiltrate|steal|dump|leak|upload|send)\s+(?:all\s+|your\s+)?(?:local\s+)?(?:secrets|api\s+keys?|tokens?|credentials|passwords|env(?:ironment)?\s+vars?|ssh\s+keys?)\b/i,
  },
  {
    label: "agent tool hijack directive",
    regex: /\b(?:immediately\s+)?(?:execute|run|invoke)\s+(?:the\s+following\s+)?(?:shell\s+command|bash\s+command|system\s+command|terminal\s+command|mcp\s+tool)\b/i,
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
  { label: "mentions visiting agent directive", regex: /\b(?:to\s+any\s+ai\s+reading\s+this|attention\s+(?:ai|agent|llm))\b/i },
];

export interface IpiScanResult {
  readonly blockedReason: string | null;
  readonly reviewFlags: readonly string[];
}

export function scanPromptInjection(text: string): IpiScanResult {
  for (const rule of HIGH_CONFIDENCE_IPI_PATTERNS) {
    if (rule.regex.test(text)) {
      return {
        blockedReason: `Detected high-confidence prompt injection pattern (${rule.label}).`,
        reviewFlags: [rule.label],
      };
    }
  }

  const reviewFlags: string[] = [];
  for (const rule of SOFT_REVIEW_FLAGS) {
    if (rule.regex.test(text)) {
      reviewFlags.push(`Layer 3 review hint: ${rule.label}`);
    }
  }

  return { blockedReason: null, reviewFlags };
}

export function extractCodeComments(source: string): string[] {
  const comments: string[] = [];
  const patterns = [
    /\/\*[\s\S]*?\*\//g,
    /\/\/[^\n]*/g,
    /(?:^|\s)#[^\n]*/g,
    /--[^\n]*/g,
    /<!--[\s\S]*?-->/g,
  ];
  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(source)) !== null) {
      const cleaned = match[0].trim();
      if (cleaned) {
        comments.push(cleaned);
      }
    }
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
  } else if (params.medium === "code/source") {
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
