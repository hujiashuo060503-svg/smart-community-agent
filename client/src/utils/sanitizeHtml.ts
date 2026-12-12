const ALLOWED_TAGS = new Set([
  "P",
  "BR",
  "STRONG",
  "B",
  "EM",
  "I",
  "CODE",
  "PRE",
  "UL",
  "OL",
  "LI",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
  "HR",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TH",
  "TD",
  "A",
  "DEL",
  "SPAN",
]);

const DROP_WITH_CONTENT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "SVG",
  "MATH",
  "FORM",
  "INPUT",
  "BUTTON",
  "TEXTAREA",
  "META",
  "LINK",
  "BASE",
]);

function isSafeHref(rawHref: string): boolean {
  const trimmed = rawHref.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return true;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    return parsed.protocol === "http:" || parsed.protocol === "https:" || parsed.protocol === "mailto:";
  } catch {
    return false;
  }
}

function sanitizeNode(node: Node, targetDoc: Document): Node | null {
  if (node.nodeType === Node.TEXT_NODE) {
    return targetDoc.createTextNode(node.textContent ?? "");
  }

  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as Element;
  const tag = el.tagName.toUpperCase();

  if (DROP_WITH_CONTENT_TAGS.has(tag)) {
    return null;
  }

  // 非白名单标签（如恶意 <img onerror=...>）：剥离标签本身，仅递归保留纯文本子节点
  if (!ALLOWED_TAGS.has(tag)) {
    const frag = targetDoc.createDocumentFragment();
    for (const child of Array.from(el.childNodes)) {
      const cleanChild = sanitizeNode(child, targetDoc);
      if (cleanChild) frag.appendChild(cleanChild);
    }
    return frag;
  }

  const cleanEl = targetDoc.createElement(tag.toLowerCase());

  if (tag === "A") {
    const href = el.getAttribute("href") ?? "";
    if (isSafeHref(href)) {
      cleanEl.setAttribute("href", href.trim());
      cleanEl.setAttribute("target", "_blank");
      cleanEl.setAttribute("rel", "noopener noreferrer");
    }
  } else if (tag === "CODE" || tag === "PRE" || tag === "SPAN") {
    const cls = el.getAttribute("class");
    if (cls && /^[a-zA-Z0-9_\-\s]+$/.test(cls)) {
      cleanEl.setAttribute("class", cls);
    }
  }

  for (const child of Array.from(el.childNodes)) {
    const cleanChild = sanitizeNode(child, targetDoc);
    if (cleanChild) cleanEl.appendChild(cleanChild);
  }

  return cleanEl;
}

/**
 * 基于浏览器原生惰性 DOMParser 的严格白名单 HTML 净化器：
 * 彻底阻断直接输入或间接提示词注入产生的 <script>、<img onerror=...>、javascript: 链接等 XSS 负载
 */
export function sanitizeMarkdownHtml(dirtyHtml: string): string {
  if (!dirtyHtml) return "";
  if (typeof DOMParser === "undefined") {
    return dirtyHtml
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  const parser = new DOMParser();
  const parsedDoc = parser.parseFromString(dirtyHtml, "text/html");
  const cleanDoc = document.implementation.createHTMLDocument("");
  const container = cleanDoc.createElement("div");

  for (const child of Array.from(parsedDoc.body.childNodes)) {
    const cleanChild = sanitizeNode(child, cleanDoc);
    if (cleanChild) container.appendChild(cleanChild);
  }

  return container.innerHTML;
}
