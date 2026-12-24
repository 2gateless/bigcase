// 제미나이 및 노트북LM에서 판례 사건번호를 자동으로 하이퍼링크로 변환해
// 클릭 한 번으로 빅케이스(bigcase.ai) 검색 결과를 새 탭으로 여는 콘텐츠 스크립트

(() => {
  "use strict";

  // 빅케이스 판례 검색 URL 기본 주소
  const BIGCASE_SEARCH_URL = "https://bigcase.ai/search/case?q=";
  const AUTO_LINK_CLASS = "bigcase-auto-link";

  // 한국 법원 판례 사건번호 정규식
  // 앞뒤에 언더바(_), 한글, 공백 없이 붙어 있는 경우(예: 대전지법_2023구단202855_판결)도 매칭
  // 숫자(2~4자리) + 선택적 공백 + 사건부호(한글 1~4자) + 선택적 공백 + 일련번호(1~7자리)
  const CASE_NUMBER_PATTERN = /(?<!\d)(\d{2,4})\s*([가-힣]{1,4})\s*(\d{1,7})(?!\d)/;
  const CASE_NUMBER_GLOBAL_PATTERN = /(?<!\d)(\d{2,4})\s*([가-힣]{1,4})\s*(\d{1,7})(?!\d)/g;

  // 자동 링크 변환을 건너뛸 태그 목록
  const SKIP_TAGS = new Set([
    "A",
    "CODE",
    "INPUT",
    "NOSCRIPT",
    "OPTION",
    "PRE",
    "SCRIPT",
    "SELECT",
    "STYLE",
    "SVG",
    "TEXTAREA"
  ]);

  // 짧은 시간 내 중복 오픈/차단 방지용
  let lastOpenedKey = "";
  let lastOpenedAt = 0;
  let lastInterceptedAt = 0;

  // MutationObserver 재진입 방지 및 배치 처리용
  let isLinkifying = false;
  const pendingRoots = new Set();
  const observedRoots = new WeakSet();
  let scanTimerId = null;

  console.info("[빅케이스] 확장프로그램 스크립트 로드됨:", window.location.hostname);

  /**
   * 문자열에서 첫 번째 판례 사건번호를 추출하고 내부 공백을 제거합니다.
   * @param {string|null|undefined} text
   * @returns {string|null}
   */
  function extractCaseNumber(text) {
    if (!text) return null;
    const match = text.match(CASE_NUMBER_PATTERN);
    if (!match) return null;
    return `${match[1]}${match[2]}${match[3]}`;
  }

  /**
   * URL이 casenote.kr 도메인(서브도메인 포함)인지 확인합니다.
   * @param {string} href
   * @returns {boolean}
   */
  function isCasenoteUrl(href) {
    try {
      const parsed = new URL(href, window.location.href);
      const hostname = parsed.hostname.toLowerCase();
      return hostname === "casenote.kr" || hostname.endsWith(".casenote.kr");
    } catch {
      return false;
    }
  }

  /**
   * casenote.kr 링크에서 사건번호를 추출합니다.
   * @param {HTMLAnchorElement} anchor
   * @returns {string|null}
   */
  function extractCaseNumberFromAnchor(anchor) {
    const candidates = [
      (anchor.textContent || "").trim(),
      anchor.getAttribute("title") || "",
      anchor.getAttribute("aria-label") || ""
    ];

    for (const candidate of candidates) {
      const found = extractCaseNumber(candidate);
      if (found) return found;
    }

    try {
      const fromHref = extractCaseNumber(decodeURIComponent(anchor.href));
      if (fromHref) return fromHref;
    } catch {
      const fromRawHref = extractCaseNumber(anchor.href);
      if (fromRawHref) return fromRawHref;
    }

    return (anchor.textContent || "").trim() || null;
  }

  /**
   * 요소가 자동 링크 변환에서 제외되어야 하는지 판별합니다.
   * @param {Node|null} node
   * @returns {boolean}
   */
  function shouldSkipElement(node) {
    let current = node;

    while (current) {
      if (current === document.body || current === document.documentElement) {
        return false;
      }
      if (current.nodeType === Node.DOCUMENT_FRAGMENT_NODE) {
        // ShadowRoot 경계
        return false;
      }
      if (current.nodeType === Node.ELEMENT_NODE) {
        const el = /** @type {Element} */ (current);
        if (SKIP_TAGS.has(el.tagName)) return true;
        if (/** @type {HTMLElement} */ (el).isContentEditable) return true;
        if (el.classList && el.classList.contains(AUTO_LINK_CLASS)) {
          return true;
        }
      }
      current = current.parentNode;
    }

    return false;
  }

  /**
   * Shadow DOM 내부에서도 파란 밑줄이 확실히 보이도록 핵심 인라인 스타일을 직접 부여합니다.
   * (CSP style-src 차단에도 영향받지 않음)
   * @param {HTMLAnchorElement} link
   */
  function applyInlineLinkStyle(link) {
    const isDark =
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches;
    link.style.setProperty("color", isDark ? "#8ab4f8" : "#1a73e8", "important");
    link.style.setProperty("text-decoration", "underline", "important");
    link.style.setProperty("text-underline-offset", "2px", "important");
    link.style.setProperty("cursor", "pointer", "important");
  }

  /**
   * 텍스트 노드 내부의 판례 사건번호를 빅케이스 하이퍼링크(<a>)로 치환합니다.
   * @param {Text} textNode
   * @returns {number} 변환된 링크 개수
   */
  function linkifyTextNode(textNode) {
    const text = textNode.nodeValue;
    if (!text || text.length < 5) return 0;

    const matches = Array.from(text.matchAll(CASE_NUMBER_GLOBAL_PATTERN));
    if (matches.length === 0) return 0;

    const parent = textNode.parentElement;
    if (!parent || shouldSkipElement(parent)) return 0;

    const fragment = document.createDocumentFragment();
    let lastIndex = 0;

    for (const match of matches) {
      const start = match.index;
      const raw = match[0];
      const normalized = `${match[1]}${match[2]}${match[3]}`;

      if (start > lastIndex) {
        fragment.appendChild(
          document.createTextNode(text.slice(lastIndex, start))
        );
      }

      const link = document.createElement("a");
      link.className = AUTO_LINK_CLASS;
      link.href = `${BIGCASE_SEARCH_URL}${encodeURIComponent(normalized)}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.dataset.caseNumber = normalized;
      link.title = `빅케이스에서 ${normalized} 검색`;
      link.textContent = raw;
      applyInlineLinkStyle(link);

      fragment.appendChild(link);
      lastIndex = start + raw.length;
    }

    if (lastIndex < text.length) {
      fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
    }

    textNode.replaceWith(fragment);
    return matches.length;
  }

  /**
   * 지정한 루트(Document/Element/ShadowRoot)에 MutationObserver를 연결합니다.
   * @param {Node} root
   */
  function observeRoot(root) {
    if (!root || observedRoots.has(root)) return;
    observedRoots.add(root);

    const observer = new MutationObserver((mutations) => {
      if (isLinkifying) return;

      for (const mutation of mutations) {
        if (mutation.type === "characterData") {
          pendingRoots.add(mutation.target);
        } else if (mutation.type === "childList") {
          for (const added of mutation.addedNodes) {
            if (
              added.nodeType === Node.ELEMENT_NODE &&
              added.classList &&
              added.classList.contains(AUTO_LINK_CLASS)
            ) {
              continue;
            }
            pendingRoots.add(added);
          }
        }
      }

      if (pendingRoots.size > 0) {
        scheduleScan();
      }
    });

    observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  /**
   * 지정한 루트 노드(및 내부 Shadow DOM)의 텍스트 노드를 스캔하여 사건번호를 링크로 바꿉니다.
   * @param {Node} root
   * @returns {number} 변환된 링크 개수
   */
  function scanNode(root) {
    if (!root || isLinkifying) return 0;

    let createdCount = 0;
    isLinkifying = true;
    try {
      if (root.nodeType === Node.TEXT_NODE) {
        return linkifyTextNode(/** @type {Text} */ (root));
      }

      if (
        root.nodeType !== Node.ELEMENT_NODE &&
        root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE
      ) {
        return 0;
      }

      if (root.nodeType === Node.ELEMENT_NODE && shouldSkipElement(root)) {
        return 0;
      }

      const textNodes = [];
      const shadowRoots = [];

      const walker = document.createTreeWalker(
        root,
        NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
        {
          acceptNode(node) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              const el = /** @type {Element} */ (node);
              if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
              if (el.classList && el.classList.contains(AUTO_LINK_CLASS)) {
                return NodeFilter.FILTER_REJECT;
              }
              if (el.shadowRoot) {
                shadowRoots.push(el.shadowRoot);
              }
              return NodeFilter.FILTER_SKIP;
            }

            const val = node.nodeValue;
            if (!val || val.length < 5) return NodeFilter.FILTER_SKIP;
            if (shouldSkipElement(node.parentNode)) {
              return NodeFilter.FILTER_SKIP;
            }
            if (!CASE_NUMBER_PATTERN.test(val)) return NodeFilter.FILTER_SKIP;
            return NodeFilter.FILTER_ACCEPT;
          }
        }
      );

      let current;
      while ((current = walker.nextNode())) {
        textNodes.push(/** @type {Text} */ (current));
      }

      for (const node of textNodes) {
        createdCount += linkifyTextNode(node);
      }

      // Shadow DOM 재귀 스캔 및 감시 등록
      for (const sr of shadowRoots) {
        observeRoot(sr);
        isLinkifying = false;
        createdCount += scanNode(sr);
        isLinkifying = true;
      }
    } finally {
      isLinkifying = false;
    }

    if (createdCount > 0) {
      console.info(`[빅케이스] 사건번호 링크 ${createdCount}개 생성`);
    }

    return createdCount;
  }

  /**
   * 보류된 DOM 변경 노드를 짧은 지연 후 한꺼번에 스캔합니다.
   */
  function scheduleScan() {
    if (scanTimerId !== null) return;
    scanTimerId = window.setTimeout(() => {
      scanTimerId = null;
      const roots = Array.from(pendingRoots);
      pendingRoots.clear();

      for (const root of roots) {
        if (root.isConnected) {
          scanNode(root);
        }
      }
    }, 150);
  }

  /**
   * DOM 변화를 감지해 새로 렌더링되는 답변/소스의 사건번호도 자동 링크화합니다.
   */
  function startObserver() {
    if (!document.body) return;

    observeRoot(document.body);
    scanNode(document.body);

    // SPA 초기 비동기 렌더링 지연 대비 재스캔
    for (const delay of [800, 2000, 4000, 7000]) {
      window.setTimeout(() => {
        if (document.body) scanNode(document.body);
      }, delay);
    }
  }

  /**
   * 단일 요소의 속성 또는 텍스트에서 사건번호를 추출합니다. (Alt+클릭 보조용)
   * @param {Element} element
   * @param {number} maxTextLength
   * @returns {string|null}
   */
  function extractCaseNumberFromElementAttributes(element, maxTextLength = 300) {
    const attrNames = ["title", "aria-label", "data-tooltip", "data-title"];
    for (const attr of attrNames) {
      const found = extractCaseNumber(element.getAttribute(attr));
      if (found) return found;
    }

    const text = (element.textContent || "").trim();
    if (text && text.length <= maxTextLength) {
      return extractCaseNumber(text);
    }

    return null;
  }

  /**
   * 클릭한 요소 및 가까운 조상 요소에서 사건번호를 찾습니다.
   * @param {Element|null} startElement
   * @returns {string|null}
   */
  function extractCaseNumberFromAncestors(startElement) {
    let current = startElement;
    let depth = 0;
    const maxDepth = 6;

    while (current && current !== document.body && depth < maxDepth) {
      const found = extractCaseNumberFromElementAttributes(
        current,
        depth === 0 ? 500 : 300
      );
      if (found) return found;

      if (
        current.matches(
          "button, a, [role='button'], [role='listitem'], [role='option'], mat-list-item, li"
        )
      ) {
        break;
      }

      current = current.parentElement;
      depth += 1;
    }

    return null;
  }

  /**
   * Alt 키와 함께 클릭/선택된 영역에서 사건번호를 추출합니다.
   * @param {MouseEvent|PointerEvent} event
   * @returns {string|null}
   */
  function resolveAltCaseNumber(event) {
    const selection = window.getSelection();
    const selectedText = selection ? selection.toString().trim() : "";
    if (selectedText) {
      const fromSelection = extractCaseNumber(selectedText);
      if (fromSelection) return fromSelection;
    }

    const target = event.target instanceof Element ? event.target : null;
    return extractCaseNumberFromAncestors(target);
  }

  /**
   * 추출된 사건번호로 빅케이스 검색 결과를 새 탭에서 엽니다.
   * @param {string} caseNumber
   */
  function openInBigCase(caseNumber) {
    if (!caseNumber) return;

    const now = Date.now();
    if (caseNumber === lastOpenedKey && now - lastOpenedAt < 700) {
      return;
    }
    lastOpenedKey = caseNumber;
    lastOpenedAt = now;

    const targetUrl = `${BIGCASE_SEARCH_URL}${encodeURIComponent(caseNumber)}`;

    if (
      typeof chrome !== "undefined" &&
      chrome.runtime &&
      chrome.runtime.sendMessage
    ) {
      try {
        chrome.runtime.sendMessage(
          { action: "openBigCase", query: caseNumber },
          () => {
            if (chrome.runtime.lastError) {
              window.open(targetUrl, "_blank", "noopener,noreferrer");
            }
          }
        );
        return;
      } catch {
        // 메시지 전송 실패 시 아래 폴백 실행
      }
    }

    window.open(targetUrl, "_blank", "noopener,noreferrer");
  }

  /**
   * 이벤트의 기본 동작 및 전파를 완전히 차단합니다.
   * @param {Event} event
   */
  function blockEvent(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  /**
   * composedPath()에서 가장 가까운 특정 셀렉터 요소를 찾습니다. (Shadow DOM 대응)
   * @param {Event} event
   * @param {string} selector
   * @returns {Element|null}
   */
  function findInEventPath(event, selector) {
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    for (const item of path) {
      if (item instanceof Element && item.matches(selector)) {
        return item;
      }
    }
    if (event.target instanceof Element) {
      return event.target.closest(selector);
    }
    return null;
  }

  /**
   * pointerdown / mousedown 단계에서 자동 링크 또는 Alt+클릭을 최우선으로 가로챕니다.
   * @param {PointerEvent|MouseEvent} event
   */
  function handlePress(event) {
    if (event.button !== 0) return;

    // 1. 자동 생성된 사건번호 링크는 Alt 없이 일반 좌클릭만으로 바로 실행
    const autoLink = /** @type {HTMLElement|null} */ (
      findInEventPath(event, `.${AUTO_LINK_CLASS}`)
    );
    if (autoLink) {
      const caseNumber =
        autoLink.dataset.caseNumber || extractCaseNumber(autoLink.textContent);
      if (caseNumber) {
        lastInterceptedAt = Date.now();
        blockEvent(event);
        openInBigCase(caseNumber);
        return;
      }
    }

    // 2. 보조 기능: 말줄임표 등으로 링크가 걸리지 않은 항목은 Alt+좌클릭으로 실행
    if (event.altKey) {
      const caseNumber = resolveAltCaseNumber(event);
      if (caseNumber) {
        lastInterceptedAt = Date.now();
        blockEvent(event);
        openInBigCase(caseNumber);
      }
    }
  }

  /**
   * click 이벤트 처리기 (캡처 단계)
   * @param {MouseEvent} event
   */
  function handleClick(event) {
    if (event.button !== 0) return;

    if (Date.now() - lastInterceptedAt < 700) {
      blockEvent(event);
      return;
    }

    const autoLink = /** @type {HTMLElement|null} */ (
      findInEventPath(event, `.${AUTO_LINK_CLASS}`)
    );
    if (autoLink) {
      const caseNumber =
        autoLink.dataset.caseNumber || extractCaseNumber(autoLink.textContent);
      if (caseNumber) {
        blockEvent(event);
        openInBigCase(caseNumber);
        return;
      }
    }

    const anchor = /** @type {HTMLAnchorElement|null} */ (
      findInEventPath(event, "a[href]")
    );
    if (anchor && isCasenoteUrl(anchor.href)) {
      const caseNumber = extractCaseNumberFromAnchor(anchor);
      if (caseNumber) {
        blockEvent(event);
        openInBigCase(caseNumber);
        return;
      }
    }

    if (event.altKey) {
      const caseNumber = resolveAltCaseNumber(event);
      if (caseNumber) {
        blockEvent(event);
        openInBigCase(caseNumber);
      }
    }
  }

  /**
   * Alt + 드래그 후 마우스를 떼었을 때 바로 열리도록 보조 지원
   * @param {MouseEvent} event
   */
  function handleMouseUp(event) {
    if (event.button !== 0 || !event.altKey) return;

    const selection = window.getSelection();
    const selectedText = selection ? selection.toString().trim() : "";
    if (!selectedText) return;

    const caseNumber = extractCaseNumber(selectedText);
    if (caseNumber) {
      lastInterceptedAt = Date.now();
      blockEvent(event);
      openInBigCase(caseNumber);
    }
  }

  document.addEventListener("pointerdown", handlePress, { capture: true });
  document.addEventListener("mousedown", handlePress, { capture: true });
  document.addEventListener("click", handleClick, { capture: true });
  document.addEventListener("mouseup", handleMouseUp, { capture: true });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", startObserver, { once: true });
  } else {
    startObserver();
  }
})();
