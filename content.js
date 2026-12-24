// 크롬 모든 웹사이트에서 판례 사건번호를 Alt+좌클릭(또는 Alt+드래그)하거나
// 케이스노트(casenote.kr) 링크를 클릭했을 때 빅케이스(bigcase.ai) 검색 결과를 새 탭으로 여는 콘텐츠 스크립트

(() => {
  "use strict";

  // 빅케이스 판례 검색 URL 기본 주소
  const BIGCASE_SEARCH_URL = "https://bigcase.ai/search/case?q=";

  // 한국 법원 판례 사건번호 정규식
  // 앞뒤에 언더바(_), 한글, 공백 없이 붙어 있는 경우(예: 대전지법_2023구단202855_판결)도 매칭
  // 숫자(2~4자리) + 선택적 공백 + 사건부호(한글 1~4자) + 선택적 공백 + 일련번호(1~7자리)
  const CASE_NUMBER_PATTERN = /(?<!\d)(\d{2,4})\s*([가-힣]{1,4})\s*(\d{1,7})(?!\d)/;
  const CASE_NUMBER_GLOBAL_PATTERN = /(?<!\d)(\d{2,4})\s*([가-힣]{1,4})\s*(\d{1,7})(?!\d)/g;

  // 짧은 시간 내 중복 오픈/차단 방지용
  let lastOpenedKey = "";
  let lastOpenedAt = 0;
  let lastInterceptedAt = 0;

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
   * 단일 요소의 속성 또는 텍스트에서 사건번호를 추출합니다.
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
   * 클릭한 요소 및 가까운 조상 요소(말줄임표로 잘린 항목 등)에서 사건번호를 찾습니다.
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
   * 특정 텍스트 노드 기준으로 클릭 오프셋 주변의 사건번호를 찾습니다.
   * 한 문단에 여러 사건번호가 있거나 <span> 등으로 쪼개져 있어도 정확히 추출합니다.
   * @param {Node} node
   * @param {number} offset
   * @returns {string|null}
   */
  function findCaseNumberInContainer(node, offset) {
    const text = node.textContent || "";
    if (node.nodeType === Node.TEXT_NODE) {
      for (const match of text.matchAll(CASE_NUMBER_GLOBAL_PATTERN)) {
        const start = match.index;
        const end = start + match[0].length;
        if (offset >= start - 2 && offset <= end + 2) {
          return `${match[1]}${match[2]}${match[3]}`;
        }
      }
    }

    const baseElement =
      node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    if (!baseElement) return null;

    const container =
      baseElement.closest(
        "a, button, span, strong, b, em, mark, code, li, td, th, p, div"
      ) || baseElement;
    const fullText = container.textContent || "";
    if (!fullText || fullText.length > 500) {
      return extractCaseNumber(text);
    }

    let globalOffset = offset;
    if (node.nodeType === Node.TEXT_NODE) {
      try {
        const prefixRange = document.createRange();
        prefixRange.setStart(container, 0);
        prefixRange.setEnd(node, offset);
        globalOffset = prefixRange.toString().length;
      } catch {
        globalOffset = -1;
      }
    }

    const matches = Array.from(fullText.matchAll(CASE_NUMBER_GLOBAL_PATTERN));
    if (matches.length === 0) return null;

    if (globalOffset >= 0) {
      for (const match of matches) {
        const start = match.index;
        const end = start + match[0].length;
        if (globalOffset >= start - 2 && globalOffset <= end + 2) {
          return `${match[1]}${match[2]}${match[3]}`;
        }
      }
    }

    if (matches.length === 1) {
      return `${matches[0][1]}${matches[0][2]}${matches[0][3]}`;
    }

    return null;
  }

  /**
   * 마우스 클릭 좌표(x, y)에 위치한 텍스트 또는 요소 속성에서 사건번호를 추출합니다.
   * @param {number} x
   * @param {number} y
   * @param {Element|null} fallbackElement
   * @returns {string|null}
   */
  function extractCaseNumberAtPoint(x, y, fallbackElement) {
    if (typeof document.caretRangeFromPoint === "function") {
      const range = document.caretRangeFromPoint(x, y);
      if (range && range.startContainer) {
        const found = findCaseNumberInContainer(
          range.startContainer,
          range.startOffset
        );
        if (found) return found;
      }
    } else if (typeof document.caretPositionFromPoint === "function") {
      const pos = document.caretPositionFromPoint(x, y);
      if (pos && pos.offsetNode) {
        const found = findCaseNumberInContainer(pos.offsetNode, pos.offset);
        if (found) return found;
      }
    }

    return extractCaseNumberFromAncestors(fallbackElement);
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

    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    const target =
      path.find((item) => item instanceof Element) ||
      (event.target instanceof Element ? event.target : null);

    return extractCaseNumberAtPoint(event.clientX, event.clientY, target);
  }

  /**
   * 추출된 사건번호로 빅케이스 검색 결과를 새 탭에서 엽니다.
   * 팝업 차단을 피하기 위해 background.js의 chrome.tabs.create를 우선 사용합니다.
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
   * pointerdown / mousedown 단계에서 Alt+좌클릭을 최우선으로 가로챕니다.
   * @param {PointerEvent|MouseEvent} event
   */
  function handlePress(event) {
    if (event.button !== 0 || !event.altKey) return;

    const caseNumber = resolveAltCaseNumber(event);
    if (!caseNumber) return;

    lastInterceptedAt = Date.now();
    blockEvent(event);
    openInBigCase(caseNumber);
  }

  /**
   * click 이벤트 처리기 (캡처 단계)
   * @param {MouseEvent} event
   */
  function handleClick(event) {
    if (event.button !== 0) return;

    // 1. 기존 케이스노트(casenote.kr) 하이퍼링크는 Alt 없이 그냥 좌클릭만으로 빅케이스 연결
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

    // 2. 방금 pointerdown/mousedown에서 가로챈 클릭의 잔여 이벤트 차단
    if (Date.now() - lastInterceptedAt < 700) {
      blockEvent(event);
      return;
    }

    // 3. 모든 웹페이지에서 Alt+좌클릭으로 사건번호 검색
    if (event.altKey) {
      const caseNumber = resolveAltCaseNumber(event);
      if (caseNumber) {
        blockEvent(event);
        openInBigCase(caseNumber);
      }
    }
  }

  /**
   * Alt + 드래그 후 마우스를 떼었을 때 바로 열리도록 지원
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

  // 모든 리스너를 캡처 단계({ capture: true })에 등록해 사이트 자체 클릭 이벤트보다 먼저 실행
  document.addEventListener("pointerdown", handlePress, { capture: true });
  document.addEventListener("mousedown", handlePress, { capture: true });
  document.addEventListener("click", handleClick, { capture: true });
  document.addEventListener("mouseup", handleMouseUp, { capture: true });
})();
